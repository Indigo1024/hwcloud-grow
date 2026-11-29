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
try{
 for(const key of keys){
  await freshApi();
  // myMissions 网络抖动只跳过本任务，不再炸整轮（2026-11-29 实测：
  // harmony-view 刚完成后查一次超时，harmony-star 就被 throw 掐掉，主号当天 +30 没跑）。
  let state=null;
  for(let i=0;i<3;i++){state=await api.myMissions().catch(e=>({error:String(e).slice(0,80)}));if(!state.error)break;await new Promise(r=>setTimeout(r,8000));}
  if(!state||state.error){console.log(`${key}: 查任务连续失败（${state?.error}），跳过本轮，下一周期重试`);process.exitCode=2;continue;}
  const m=state.missions.find(x=>x.type===tags[key]);if(!m||!m.enabled){console.log(`${key}: 不可用/资格受限，跳过`);continue;}
 if(m.isFinish){console.log(`${key}: 本周期已完成，跳过`);continue;}
 if(key==='checkin'){const result=await api.signIn();if(!result.ok)throw Error(`签到未确认 ${result.error}`);}
 else{const [bin,...args]=actions[key];const result=await runAction(bin,args);if(result!==0){console.log(`${key}: 执行失败，保留失败结果并继续其他独立任务`);process.exitCode=2;continue;}
try{await freshApi();const after=await api.myMissions();if(after.error)throw Error(after.error);if(!(after.missions||[]).find(x=>x.type===tags[key])?.isFinish){console.log(`${key}: 动作后官方未确认完成`);process.exitCode=2;continue;}}catch(e){console.log(`${key}: 动作后查询异常 ${String(e).slice(0,90)}`);process.exitCode=2;continue;}}
   await freshApi();
   const verified = await api.myMissions().catch(e=>({missions:[],error:String(e).slice(0,80)}));
   const completed = verified.missions?.find(x => x.type === tags[key])?.isFinish;
   if (!completed) {
     console.log(`${key}: 动作已执行，但新版官方任务尚未确认完成，不报告到账`);
     process.exitCode = 2;
   } else {
     console.log(`${key}: 新版官方任务已完成（积分入账以流水为准）`);
   }
 }
 await api.close();
}finally{await browser.close();}
