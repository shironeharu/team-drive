import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import worker from '../worker/worker.mjs';
const env={PUBLIC_ORIGIN:'https://worker.test',ROOT_FOLDER_ID:'root1',TEAM_PASSWORD:'test-password-at-least-16',SESSION_SECRET:'test-session-secret-longer-than-thirty-two-letters',GOOGLE_REFRESH_TOKEN:'refresh',GOOGLE_CLIENT_ID:'client',GOOGLE_CLIENT_SECRET:'secret'};
const folder='application/vnd.google-apps.folder';
const rows={
 root1:{id:'root1',name:'TEAM_STORAGE',mimeType:folder,parents:['private1']},
 sub1:{id:'sub1',name:'Work',mimeType:folder,parents:['root1']},
 file1:{id:'file1',name:'테스트.bin',mimeType:'application/octet-stream',parents:['sub1'],size:'4'},
 private1:{id:'private1',name:'Private',mimeType:folder,parents:[]},
 shortcut1:{id:'shortcut1',name:'Shortcut',mimeType:'application/vnd.google-apps.shortcut',parents:['root1']},
 trashed1:{id:'trashed1',name:'Trashed',mimeType:folder,parents:['root1'],trashed:true}
};
const resp=(j,status=200,h={})=>new Response(JSON.stringify(j),{status,headers:{'Content-Type':'application/json',...h}});
let sent=0;
globalThis.fetch=async (url,opts={})=>{
 const u=new URL(url),m=opts.method||'GET';
 if(u.hostname==='oauth2.googleapis.com')return resp({access_token:'access',expires_in:3600});
 assert.equal(new Headers(opts.headers).get('Authorization'),'Bearer access');
 if(u.pathname==='/drive/v3/about')return resp({storageQuota:{usage:'50',limit:'200'}});
 if(u.pathname==='/drive/v3/files'&&m==='GET')return resp({files:[rows.file1]});
 if(u.pathname==='/drive/v3/files'&&m==='POST')return resp({id:'new1',...JSON.parse(opts.body)});
 if(u.pathname==='/upload/drive/v3/files'&&m==='POST'){sent=0;return resp({},200,{Location:'https://www.googleapis.com/upload/drive/v3/files?upload_id=123'});}
 if(u.pathname==='/upload/drive/v3/files'&&m==='PUT'){
   const range=new Headers(opts.headers).get('Content-Range');
   if(range.startsWith('bytes */'))return new Response(null,{status:308,headers:sent?{Range:'bytes=0-'+(sent-1)}:{}});
   sent+=opts.body.byteLength;return resp({id:'uploaded'},200);
 }
 const id=u.pathname.split('/').at(-1);
 if(u.searchParams.get('alt')==='media')return new Response('DATA',{headers:{'Content-Length':'4'}});
 if(m==='PATCH')return resp({id,trashed:true});
 return rows[id]?resp(rows[id]):resp({},404);
};
let token;
test('PIN mode limits failed logins, closes if protection is unavailable and expires sessions on rotation',async t=>{
 const entries=new Map(),pinEnv={...env,TEAM_PASSWORD:'0184'};
 const login=(password,ip='192.0.2.1')=>worker.fetch(new Request(env.PUBLIC_ORIGIN+'/api/login',{
   method:'POST',headers:{Origin:env.PUBLIC_ORIGIN,'CF-Connecting-IP':ip},body:JSON.stringify({password})
 }),pinEnv);
 const ready=value=>worker.fetch(new Request(env.PUBLIC_ORIGIN+'/api/ready'),{...env,TEAM_PASSWORD:value});
 for(const value of ['123','abcd','12 3','12345','0199\n',1234])assert.equal((await ready(value)).status,503);
 assert.equal((await ready(pinEnv.TEAM_PASSWORD)).status,200);
 const original=globalThis.caches;
 t.after(()=>{if(original===undefined)delete globalThis.caches;else globalThis.caches=original});
 globalThis.caches=undefined;
 assert.equal((await login(pinEnv.TEAM_PASSWORD)).status,503);
 globalThis.caches={default:{
   async match(key){return entries.get(key.url)?.clone()},
   async put(key,r){entries.set(key.url,r)}
 }};
 const ok=await login(pinEnv.TEAM_PASSWORD);
 assert.equal(ok.status,200);
 const session=(await ok.json()).token;
 const list=password=>worker.fetch(new Request(env.PUBLIC_ORIGIN+'/api/list',{headers:{Authorization:'Bearer '+session}}),{...pinEnv,TEAM_PASSWORD:password});
 assert.equal((await list(pinEnv.TEAM_PASSWORD)).status,200);
 assert.equal((await list('0934')).status,401);
 for(let i=0;i<3;i++)assert.equal((await login('9999')).status,401);
 const limited=await login(pinEnv.TEAM_PASSWORD);
 assert.equal(limited.status,429);
 assert.ok(Number(limited.headers.get('Retry-After'))>0);
 assert.equal((await login(pinEnv.TEAM_PASSWORD,'192.0.2.2')).status,200);
 for(let i=0;i<9;i++)assert.equal((await login('9999','192.0.2.'+(i+3))).status,401);
 assert.equal((await login(pinEnv.TEAM_PASSWORD,'192.0.2.90')).status,429);
 for(const [key,r] of entries){
   assert.ok(!key.includes('192.0.2.'));
   assert.deepEqual(Object.keys(await r.clone().json()).sort(),['count','until']);
   entries.set(key,new Response(JSON.stringify({count:14,until:0})));
 }
 assert.equal((await login(pinEnv.TEAM_PASSWORD)).status,200);
});
test('GitHub Pages is a launch link only and ignores unsafe endpoints',()=>{
 const html=readFileSync(new URL('../docs/index.html',import.meta.url),'utf8');
 assert.doesNotMatch(html,/<(?:form|input)\b/i);
 const script=readFileSync(new URL('../docs/app.js',import.meta.url),'utf8');
 const target='https://team-drive.example.workers.dev';
 for(const site of ['', 'http://team-drive.example.workers.dev',target+'.other.test',target+'/?token=x','https://evil.test/',target]){
   const elements={launch:{hidden:true},title:{},setupMessage:{}};
   runInNewContext(script,{window:{TEAM_DRIVE_API:site},document:{getElementById:id=>elements[id]}});
   assert.equal(elements.launch.hidden,site!==target);
   if (site===target)assert.equal(elements.launch.href,target);
 }
});
test('Worker serves its login only on the production host and isolates the API',async()=>{
 const app='https://team-drive.example.workers.dev';
 const production={...env,PUBLIC_ORIGIN:undefined,ASSETS:{fetch:async req=>{
   assert.equal(new URL(req.url).pathname,'/');
   return new Response(readFileSync(new URL('../worker/public/index.html',import.meta.url),'utf8'));
 }}};
 const page=await worker.fetch(new Request(app+'/'),production);
 assert.equal(page.status,200);
 assert.match(page.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
 assert.match(await page.text(),/id="password"[^>]*disabled/);
 for(const host of ['https://preview-team-drive.example.workers.dev','https://example.github.io','http://team-drive.example.workers.dev']){
   assert.equal((await worker.fetch(new Request(host+'/'),production)).status,403);
 }
 const login=origin=>worker.fetch(new Request(app+'/api/login',{method:'POST',headers:{Origin:origin},body:JSON.stringify({password:env.TEAM_PASSWORD})}),production);
 assert.equal((await login('https://shironeharu.github.io')).status,403);
 assert.equal((await login('null')).status,403);
 const own=await login(app);
 assert.equal(own.status,200);
 assert.equal(own.headers.has('Access-Control-Allow-Origin'),false);
});
async function request(path,{method='GET',data,headers={},body,auth=true,origin=env.PUBLIC_ORIGIN}={}){
 const h=new Headers(headers);if(origin)h.set('Origin',origin);if(auth&&token)h.set('Authorization','Bearer '+token);
 if(data!==undefined){h.set('Content-Type','application/json');body=JSON.stringify(data)}
 return worker.fetch(new Request('https://worker.test/api/'+path,{method,headers:h,body}),env);
}
test('readiness requires server configuration and never includes secret values',async()=>{
 const check=new Request('https://worker.test/api/ready',{headers:{Origin:env.PUBLIC_ORIGIN}});
 for(const key of ['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GOOGLE_REFRESH_TOKEN','TEAM_PASSWORD','SESSION_SECRET','ROOT_FOLDER_ID']){
   const missing=await worker.fetch(check,{...env,[key]:''});
   assert.equal(missing.status,503);
 }
 const ready=await worker.fetch(check,env);
 assert.equal(ready.status,200);
 assert.deepEqual(await ready.json(),{ready:true});
 assert.equal((await request('ready',{auth:false,origin:'https://other.test'})).status,403);
});
test('login, isolation, management, quota, chunk and download',async()=>{
 assert.equal((await request('list',{auth:false})).status,401);
 assert.equal((await request('login',{method:'POST',data:{password:'wrong'},auth:false})).status,401);
 assert.equal((await request('login',{method:'POST',data:{password:env.TEAM_PASSWORD},origin:'https://evil.test',auth:false})).status,403);
 const login=await request('login',{method:'POST',data:{password:env.TEAM_PASSWORD},auth:false});
 assert.equal(login.status,200);token=(await login.json()).token;
 assert.equal((await request('list')).status,200);
 assert.equal((await request('list?folder=private1')).status,403);
 assert.equal((await request('list?folder=trashed1')).status,403);
 assert.equal((await request('list?folder=shortcut1')).status,403);
 assert.equal((await request('folder',{method:'POST',data:{parent:'private1',name:'bad'}})).status,403);
 assert.equal((await request('folder',{method:'POST',data:{parent:'root1',name:'good'}})).status,201);
 assert.equal((await request('trash',{method:'POST',data:{id:'root1'}})).status,403);
 assert.equal((await request('trash',{method:'POST',data:{id:'file1'}})).status,200);
 assert.equal((await request('ticket',{method:'POST',data:{id:'private1'}})).status,403);
 assert.equal((await request('quota')).status,200);
 let upload=await request('upload/start',{method:'POST',data:{parent:'sub1',name:'big.bin',size:4,type:'application/octet-stream'}});
 assert.equal(upload.status,200);const t=(await upload.json()).token;
 assert.ok(t&&!t.includes('upload_id'));
 let status=await request('upload/status',{method:'POST',headers:{'X-Upload-Token':t}});
 assert.deepEqual(await status.json(),{offset:0,done:false});
 let chunk=await request('upload/chunk',{method:'PUT',headers:{'X-Upload-Token':t,'X-Offset':'0','Content-Length':'4'},body:new Uint8Array([1,2,3,4])});
 assert.equal(chunk.status,200);assert.equal((await chunk.json()).done,true);
 let ticket=(await (await request('ticket',{method:'POST',data:{id:'file1'}})).json()).ticket;
 let download=await request('download?ticket='+encodeURIComponent(ticket),{auth:false,origin:null});
 assert.equal(download.status,200);assert.equal(await download.text(),'DATA');assert.ok(download.headers.get('Content-Disposition').startsWith('attachment'));
 assert.equal((await request('download?ticket=invalid',{auth:false,origin:null})).status,401);
});
