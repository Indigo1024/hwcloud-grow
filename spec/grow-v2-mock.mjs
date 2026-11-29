import assert from 'node:assert/strict';
import {GrowApi,normalizeMission,utcToShanghaiDate} from '../runner/scripts/grow-api.mjs';
const calls=[];const responses=[{code:0,message:'success',data:{records:[{task_tag:'daily_login',is_finish:false,completed_times:0,cycle_type:'DAILY',points:10}]}},{code:0,message:'success',data:{points:80}},{code:0,message:'success',data:{records:[{points:10,source:'签到',completed_at:'2026-11-23T01:00:00',remained_points:80}],pages:1}}];
const page={isClosed:()=>false,evaluate:async (fn,arg)=>{calls.push(arg);return {status:200,text:JSON.stringify(responses.shift())};}};
const api=new GrowApi({}, {page});assert.equal((await api.myMissions()).missions[0].isFinish,false);assert.equal(await api.bonusBeans(),80);assert.equal((await api.bonusFlow())[0].points,10);
assert.deepEqual(calls.map(x=>x.method),['POST','GET','GET']);assert.ok(calls[2].url.includes('page_no=1&page_size=20'));assert.ok(!calls.some(x=>x.url.includes('sign-in')));
assert.equal(normalizeMission({is_finish:'0'}).isFinish,false);assert.equal(utcToShanghaiDate('2026-11-22T17:00:00Z'),'2026-11-23');assert.equal(utcToShanghaiDate('2026-11-23T01:00:00'),'2026-11-23');
console.log('grow-v2 mock: PASS（未调用签到、积分动作或真实登录态）');
