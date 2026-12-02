#!/usr/bin/env node
import {chromium} from 'playwright';
import {GrowApi} from './grow-api.mjs';
import {resolveAuthFile} from './auth-utils.mjs';
import {spawn} from 'node:child_process';
async function runAction(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: 'inherit', env: process.env });
    const timer = setTimeout(() => child.kill('SIGTERM'), 900000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve(code); });
  });
}
const period=process.argv[2]||'daily';
const actions={checkin:null,devspace:['node','scripts/devspace-py-style.mjs'],'harmony-view':['node','harmony-daily.mjs','--view-only'],'harmony-star':['node','harmony-daily.mjs'],'agent-star':['node','scripts/agent-run.mjs','--headless','--task=T_AI_OFFICE_STAR'],'agent-issue':['node','scripts/agent-run.mjs','--headless','--task=T_AI_OFFICE_ISSUE'],gallery:['bash','scripts/gallery-daily.sh']};
const tags={checkin:'daily_login',devspace:'ai_devspace_try','harmony-view':'hm_daily_case_view','harmony-star':'hm_star_case_repo','agent-star':'star_practice_repo','agent-issue':'issue_feedback_practice_repo',gallery:'publish_work_gallery'};
const groups={daily:['checkin','devspace','harmony-view','harmony-star'],weekly:['agent-star','agent-issue'],monthly:['gallery']};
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
    const [bin,...args]=actions[key];
    const code=await runAction(bin,args);
    if(code!==0){console.log(`${key}: 执行失败，保留失败结果并继续其他独立任务`);process.exitCode=2;return;}
    await freshApi();
    const after=await api.myMissions().catch(e=>({missions:[],error:String(e).slice(0,80)}));
    if(after.error){console.log(`${key}: 动作后查询异常 ${after.error}`);process.exitCode=2;return;}
    if(!(after.missions||[]).find(x=>x.type===tags[key])?.isFinish){console.log(`${key}: 动作后官方未确认完成`);process.exitCode=2;return;}
  }

  await freshApi();
  const verified=await api.myMissions().catch(e=>({missions:[],error:String(e).slice(0,80)}));
  const completed=verified.missions?.find(x=>x.type===tags[key])?.isFinish;
  if(!completed){console.log(`${key}: 动作已执行，但新版官方任务尚未确认完成，不报告到账`);process.exitCode=2;}
  else console.log(`${key}: 新版官方任务已完成（积分入账以流水为准）`);
}

try{
 for(const key of keys){
  try{ await runKey(key); }
  catch(e){ console.log(`${key}: 任务异常 ${String(e).slice(0,120)}，继续后续任务`); process.exitCode=2; }
 }
 await api.close();
}finally{await browser.close();}
