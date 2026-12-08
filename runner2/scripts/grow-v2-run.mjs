#!/usr/bin/env node
import {chromium} from 'playwright';
import {GrowApi} from './grow-api.mjs';
import {resolveAuthFile} from './auth-utils.mjs';
import {probeAgentStarAvailability} from './gitcode-tasks.mjs';
import {spawn} from 'node:child_process';
const HWCLOUD_ACCOUNT = process.env.HWCLOUD_ACCOUNT || 'main';
async function runAction(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: 'inherit', env: process.env });
    const timer = setTimeout(() => child.kill('SIGTERM'), 900000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve(code); });
  });
}
const period=process.argv[2]||'daily';
const actions={checkin:null,devspace:['node','scripts/devspace-py-style.mjs'],'harmony-view':['node','harmony-daily.mjs','--view-only'],'harmony-star':['node','harmony-daily.mjs'],'agent-star':['node','scripts/agent-run.mjs','--headless','--task=T_AI_OFFICE_STAR'],'agent-issue':['node','scripts/agent-run.mjs','--headless','--task=T_AI_OFFICE_ISSUE'],'cloudnative-daily':['node','scripts/cloudnative-daily.mjs'],'cloudnative-issue':['node','scripts/cloudnative-issue.mjs'],'harmony-practice':['node','scripts/harmony-cloud-practice.mjs'],gallery:['bash','scripts/gallery-daily.sh']};
const tags={checkin:'daily_login',devspace:'ai_devspace_try','harmony-view':'hm_daily_case_view','harmony-star':'hm_star_case_repo','agent-star':'star_practice_repo','agent-issue':'issue_feedback_practice_repo','cloudnative-daily':'ai_native_daily_case','cloudnative-issue':'ai_native_weekly_issue','harmony-practice':'hm_weekly_case_experience',gallery:'publish_work_gallery'};
const groups={daily:['checkin','devspace','harmony-view','harmony-star','cloudnative-daily'],weekly:['agent-star','agent-issue','cloudnative-issue','harmony-practice'],monthly:['gallery']};
// 每个任务对应的积分流水关键词与分值：官方任务状态常延迟几分钟才置 isFinish，
// 只看 isFinish 会把「实际已入账」判成失败（历史上几乎每天都显示失败(2)）。
// 所以状态未更新时，再用流水做一次终审。
const bonusOf={checkin:{kw:'签到',pts:10},devspace:{kw:'DevSpace',pts:30},'harmony-view':{kw:'浏览',pts:10},'harmony-star':{kw:'Star一个鸿蒙',pts:30},'agent-star':{kw:'Star一个Agent',pts:50},'agent-issue':{kw:'Agent',pts:60},'cloudnative-daily':{kw:'云原生',pts:30},'cloudnative-issue':{kw:'云原生',pts:60},'harmony-practice':{kw:'鸿蒙',pts:100},gallery:{kw:'展览馆',pts:200}};
const keys=groups[period]||[period];
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
let ctx, api;
async function freshApi() {
  if (api) await api.close();
  if (ctx) await ctx.close();
  ctx = await browser.newContext({ storageState: resolveAuthFile() });
  api = new GrowApi(ctx);
}
// 单个任务的所有异常都在这里兜住：一个任务崩了不能影响其余任务（2026-12-02 签到抛错
// 导致 devspace/鸿蒙 Star 全部没跑，当天 0 分）。
// 用积分流水做终审：官方 isFinish 有延迟，而流水才是真正到账凭证。
// 周任务按本周窗口算，日任务/月任务按各自周期算。
async function paidByFlow(key){
  const spec=bonusOf[key]; if(!spec) return false;
  const flows=await api.bonusFlow(100).catch(()=>null);
  if(!flows) return false;
  const now=new Date();
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(now);
  // 周起点必须按上海日历日期算，不能用 now.getUTCDay()：
  // 那个是「周四 UTC」的星期，而上海已经可能是周五/周一，窗口会错一天。
  // 构造纯 UTC 日期再取星期，避开时区换算（2026-12-07 与 gitcode-tasks 同批修）。
  const [wy,wm,wd]=day.split('-').map(Number);
  const uwd=new Date(Date.UTC(wy,wm-1,wd)).getUTCDay();
  const ws=new Date(Date.UTC(wy,wm-1,wd-((uwd+6)%7))).toISOString().slice(0,10);
  const month=day.slice(0,7);
  const weeklyKeys=new Set(['agent-star','agent-issue','cloudnative-issue','harmony-practice']);
  const inWindow=(d)=>weeklyKeys.has(key)?d>=ws:(key==='gallery'?d.startsWith(month):d===day);
  return flows.some(f=>{
    const d=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date(f.time));
    return inWindow(d)&&String(f.source||'').includes(spec.kw)&&Number(f.points)===spec.pts;
  });
}

async function runKey(key){
  await freshApi();
  let state=null;
  for(let i=0;i<3;i++){state=await api.myMissions().catch(e=>({error:String(e).slice(0,80)}));if(!state.error)break;await new Promise(r=>setTimeout(r,8000));}
  if(!state||state.error){console.log(`${key}: 查任务连续失败（${state?.error}），跳过本轮，下一周期重试`);process.exitCode=2;return;}
  const m=state.missions.find(x=>x.type===tags[key]);if(!m||!m.enabled){console.log(`${key}: 不可用/资格受限，跳过`);return;}
  if(m.isFinish){console.log(`${key}: 本周期已完成，跳过`);return;}

  if(key==='checkin'){
    let result=null;
    for(let i=0;i<3;i++){result=await api.signIn();if(result?.ok)break;await new Promise(r=>setTimeout(r,8000));await freshApi();}
    if(!result?.ok){console.log(`${key}: 签到未确认（${result?.error||'unknown'}），记为失败并继续其他任务`);process.exitCode=2;return;}
  }else{
    // Agent Star +50：执行前先判断「上游还有没有可点的仓库」再决定做不做。
    // 官方只认 agent-best-practices 组织下仓库的新 Star 动作，GitCode 又不能取消 Star，
    // 点完就真的做不了了，只能等官方上新仓。先探测可以省掉无效拉起浏览器，耗尽时直接正常收手。
    if (key === 'agent-star') {
      const avail = await probeAgentStarAvailability(HWCLOUD_ACCOUNT).catch(() => null);
      if (avail?.state === 'exhausted') {
        console.log(`${key}: 上游 ${avail.targets} 个仓库已全部 Star，本周无可点仓库，收手（等官方上新仓自动恢复）`);
        return;
      }
      if (avail?.state === 'available') {
        console.log(`${key}: 上游还有 ${avail.unstarred.length}/${avail.targets} 个未 Star 仓库，继续执行`);
      }
    }
    const [bin,...args]=actions[key];
    const code=await runAction(bin,args);
    if(code!==0){
      if (key === 'cloudnative-issue' && code === 3) {
        console.log(`${key}: AI 云原生站尚未绑定 GitCode 账号，需先在 https://aidevbp.developer.huaweicloud.com/#tasks 完成一次授权绑定`);
      } else {
        console.log(`${key}: 执行失败，保留失败结果并继续其他独立任务`);
      }
      process.exitCode=2;
      return;
    }

    // 动作成功后留少量结算窗口（最多复查 3 轮，每轮间隔 6 秒），避免刚完成还没写进流水/isFinish 被误判失败
    let settled = false;
    let lastErr = null;
    for (let tries = 0; tries < 3; tries++) {
      if (tries > 0) await new Promise(r => setTimeout(r, 6000));
      await freshApi();
      const after = await api.myMissions().catch(e => ({ missions: [], error: String(e).slice(0, 80) }));
      if (after.error) { lastErr = after.error; continue; }
      lastErr = null;
      if ((after.missions || []).find(x => x.type === tags[key])?.isFinish) {
        settled = true;
        break;
      }
      if (await paidByFlow(key)) {
        console.log(`${key}: 官方状态尚未更新，但积分流水已入账，按完成处理`);
        return;
      }
    }
    if (!settled) {
      if (lastErr) console.log(`${key}: 动作后查询异常 ${lastErr}`);
      else console.log(`${key}: 动作后官方未确认完成，流水也未见入账`);
      process.exitCode = 2;
      return;
    }
  }

  await freshApi();
  const verified=await api.myMissions().catch(e=>({missions:[],error:String(e).slice(0,80)}));
  const completed=verified.missions?.find(x=>x.type===tags[key])?.isFinish;
  if(completed){console.log(`${key}: 新版官方任务已完成（积分入账以流水为准）`);return;}
  // 官方状态有延迟：流水里已经能看到该任务的入账，就不该报失败
  const paid=await paidByFlow(key);
  if(paid){console.log(`${key}: 官方状态未更新，但今日积分流水已有该任务入账，按完成处理`);return;}
  console.log(`${key}: 动作已执行，但官方任务与积分流水均未确认，不报告到账`);
  process.exitCode=2;
}

try{
 for(const key of keys){
  try{ await runKey(key); }
  catch(e){ console.log(`${key}: 任务异常 ${String(e).slice(0,120)}，继续后续任务`); process.exitCode=2; }
 }
 await api.close();
}finally{await browser.close();}
