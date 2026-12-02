#!/usr/bin/env node
import { resolveAuthFile } from './auth-utils.mjs';
export const GROW_API_ORIGIN = 'https://grow-dataset.developer.huaweicloud.com/api/v1/hdgrowservice';
export const GROW_PATHS = {missionDef:'/servlet/tasks',missionMine:'/user/tasks',bonusBeans:'/user/info',bonusFlow:'/user/points/detail',sign:'/user/sign-in'};
export const POINTS_SYSTEM = 'grow-v2';
export function shanghaiDate(d=new Date()) { return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(d).replace(/-/g,'/'); }
export function utcToShanghaiDate(value) {
  if (typeof value === 'number') return shanghaiDate(new Date(value)).replaceAll('/','-');
  const s=String(value||'');
  // 新 API 无偏移的当地时间按上海解释；带 Z/offset 的时间按实际偏移转换。
  if (!/(Z|[+-]\d\d:\d\d)$/.test(s)) return s.slice(0,10);
  const d=new Date(s); return Number.isNaN(+d)?'':shanghaiDate(d).replaceAll('/','-');
}
export function isTodayShanghai(value,d=new Date()){return utcToShanghaiDate(value)===shanghaiDate(d).replaceAll('/','-');}
export function records(data){return Array.isArray(data)?data:(data?.records||[]);}
export function normalizeMission(m){return {id:m.id,title:m.title,type:m.task_tag,url:m.url,isFinish:m.is_finish===true||m.is_finish===1,completedTimes:m.completed_times??null,bonus:Number(m.points??0),period:`${m.cycle_type}×${m.task_limit??1}`,cycleType:m.cycle_type,enabled:m.enable!==false};}
export class GrowApi {
  constructor(context,{page=null}={}){this.ctx=context;this.page=page;this._ownsPage=!page;this.lastError=null;}
  async close(){if(this._ownsPage&&this.page&&!this.page.isClosed())await this.page.close().catch(()=>{});this.page=null;}
  async request(method,path,body){
    try{
    const p=this.page&&!this.page.isClosed()?this.page:await this.ctx.newPage();
    if(p!==this.page){this.page=p;const {gotoWithRetry}=await import('./auth-utils.mjs');await gotoWithRetry(p,'https://grow.developer.huaweicloud.com/');}
    // dataset 域名偶发 401 10001：会话其实在，只是该域票据没落地/被消费。
    // 回成长中心重载一次再试（实测能恢复 200），仍失败才算 not-login。
    let raw=await p.evaluate(async ({url,method,body})=>{
      const c=new AbortController();const timer=setTimeout(()=>c.abort(),30000);
      try{const token=localStorage.getItem('token');const r=await fetch(url,{method,credentials:'include',signal:c.signal,headers:{accept:'application/json',...(token?{Authorization:`Bearer ${token}`} : {}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body!==undefined?JSON.stringify(body):undefined});return {status:r.status,text:await r.text()};}
      // 把异常名带出来：status:0 里既有超时也有 ERR_NETWORK_CHANGED/ERR_FAILED，
      // 全都糊成 "api-error:0" 时根本没法判断是网络问题还是会话问题（2026-12-02 踩到）。
      catch(e){return {status:0,text:'',err:String(e?.name||'')+':'+String(e?.message||e).slice(0,100)};}finally{clearTimeout(timer);}
    },{url:GROW_API_ORIGIN+path,method,body});

    // status 0 = 请求没发出去（断网/代理抖动/tun 切换）。这类失败重载页面再来一次，
    // 仍失败则交给调用方按「网络问题」处理，不能当掉线也不该直接判任务失败。
    for(let attempt=0; raw.status===0 && attempt<2; attempt++){
      await p.waitForTimeout(4000);
      try{await p.goto('https://grow.developer.huaweicloud.com/',{waitUntil:'domcontentloaded',timeout:60000});await p.waitForTimeout(3000);}catch{}
      raw=await p.evaluate(async ({url,method,body})=>{
        const c=new AbortController();const timer=setTimeout(()=>c.abort(),30000);
        try{const token=localStorage.getItem('token');const r=await fetch(url,{method,credentials:'include',signal:c.signal,headers:{accept:'application/json',...(token?{Authorization:`Bearer ${token}`} : {}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body!==undefined?JSON.stringify(body):undefined});return {status:r.status,text:await r.text()};}
        catch(e){return {status:0,text:'',err:String(e?.name||'')+':'+String(e?.message||e).slice(0,100)};}finally{clearTimeout(timer);}
      },{url:GROW_API_ORIGIN+path,method,body});
    }
    let json;try{json=JSON.parse(raw.text);}catch{}
    if((raw.status===401||json?.code===10001)){
      try{await p.goto('https://grow.developer.huaweicloud.com/',{waitUntil:'domcontentloaded',timeout:60000});await p.waitForTimeout(4000);}catch{}
      raw=await p.evaluate(async ({url,method,body})=>{
        const c=new AbortController();const timer=setTimeout(()=>c.abort(),30000);
        try{const token=localStorage.getItem('token');const r=await fetch(url,{method,credentials:'include',signal:c.signal,headers:{accept:'application/json',...(token?{Authorization:`Bearer ${token}`} : {}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body!==undefined?JSON.stringify(body):undefined});return {status:r.status,text:await r.text()};}
        catch{return {status:0,text:''};}finally{clearTimeout(timer);}
      },{url:GROW_API_ORIGIN+path,method,body});
      try{json=JSON.parse(raw.text);}catch{}
    }
    const ok=raw.status>=200&&raw.status<300&&json?.code===0;
    // status 0 归到 network-flap：守护/快照据此「保留上次数据、不下结论」，
    // 而不是把一次代理抖动当成账号掉线去拉扫码（2026-11-28 曾连环误判）。
    this.lastError=ok?null:raw.status===0?`network-flap:${raw.err||'request-not-sent'}`:raw.status===401?'not-login':raw.status===403||[20020,20021,20023,20024].includes(json?.code)?'restricted':`api-error:${json?.code??raw.status}`;
    return {ok,status:raw.status,json,error:this.lastError};
    }catch(e){
      // 网络抖动 / goto 失败不算掉线：调用方（守护/快照）按「会话未知」处理。
      this.lastError='network-flap:'+String(e?.message||e).split('\n')[0].slice(0,90);
      return {ok:false,status:0,json:null,error:this.lastError};
    }
  }
  async missionDefs(){const r=await this.request('GET',GROW_PATHS.missionDef);return r.ok?records(r.json.data):null;}
  async myMissions(){const r=await this.request('POST',GROW_PATHS.missionMine,{});return r.ok?{missions:records(r.json.data).map(normalizeMission),pointsSystem:POINTS_SYSTEM}:{error:r.error};}
  async bonusBeans(){const r=await this.request('GET',GROW_PATHS.bonusBeans);const d=r.json?.data;const n=d?.points??d?.total_points??d?.available_points;return r.ok&&Number.isFinite(Number(n))?Number(n):null;}
  async bonusFlow(pageSize=20){
    const out=[];let page=1;
    do{const r=await this.request('GET',`${GROW_PATHS.bonusFlow}?page_no=${page}&page_size=${Math.min(pageSize,100)}`);if(!r.ok)return null;const d=r.json.data;
      out.push(...records(d).map(x=>({time:x.completed_at??x.created_at??'',points:Number(x.points??0),source:x.description??x.detail??x.source??'',balance:x.remained_points,type:x.type,pointsSystem:POINTS_SYSTEM})));
      if(page>=(d?.pages??1)||!records(d).length)break;
    }while(++page<=100);return out;
  }
  // 仅实现；迁移测试不调用此方法。
  async signIn(){return this.request('POST',GROW_PATHS.sign,{});}
}
export async function hasBonusToday(api,keyword,points,date){const f=await api.bonusFlow(50);if(!f)return null;const want=date?String(date).replaceAll('/','-'):shanghaiDate().replaceAll('/','-');return f.some(x=>x.source.includes(keyword)&&x.points===Number(points)&&utcToShanghaiDate(x.time)===want);}
export async function hasBonusThisMonth(api,keyword,points,month){const f=await api.bonusFlow(50);if(!f)return null;const want=month||shanghaiDate().replaceAll('/','-').slice(0,7);return f.some(x=>x.source.includes(keyword)&&x.points===Number(points)&&utcToShanghaiDate(x.time).startsWith(want));}
export {resolveAuthFile};
