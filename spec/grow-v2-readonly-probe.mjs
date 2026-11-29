import { chromium } from '../runner/node_modules/playwright/index.mjs';
import { GrowApi } from '../runner/scripts/grow-api.mjs';
// 显式仅白名单读接口，不保存 storageState，不触发页面积分动作。
const b=await chromium.launch({headless:true,args:['--no-sandbox']});
try{for(const acc of ['main','acct2']){
const c=await b.newContext({storageState:`/root/hwcloud-grow/${acc==='main'?'runner':'runner2'}/storage/huaweicloud-auth.json`});
const p=await c.newPage();await p.goto('https://grow.developer.huaweicloud.com/',{waitUntil:'domcontentloaded',timeout:90000});
const api=new GrowApi(c,{page:p});
for(const [method,path,body] of [['GET','/user/info'],['POST','/user/tasks',{}],['GET','/user/points/detail?page_no=1&page_size=10']]){
const r=await api.request(method,path,body);const d=r.json?.data;
console.log(JSON.stringify({acc,path,status:r.status,code:r.json?.code,error:r.error,dataKeys:d&&typeof d==='object'?Object.keys(d):[],recordKeys:d?.records?.[0]?Object.keys(d.records[0]):[],sampleProtocol:d?.records?.[0]?Object.fromEntries(Object.entries(d.records[0]).filter(([k])=>['is_finish','completed_times','cycle_type','points','task_tag','create_time','time','type','flag'].includes(k))):null}));
}
await c.close();}}finally{await b.close();}
