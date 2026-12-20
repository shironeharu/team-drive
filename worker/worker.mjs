const DRIVE = 'https://www.googleapis.com/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const CHUNK = 8 * 1024 * 1024;
const MAX = 5 * 1024 ** 4;
const enc = new TextEncoder(), dec = new TextDecoder();
const fileFields = 'id,name,mimeType,size,modifiedTime,parents,trashed';
let cached = null;
class Fail extends Error { constructor(status,message){super(message);this.status=status;} }
const fail = (s,m)=>{throw new Fail(s,m)};
const json = (data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8'}});
const b64 = a=>btoa(String.fromCharCode(...a)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64 = s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
// Rotate all tickets with either secret. The high-entropy session secret is always required.
async function key(env){return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify([env.SESSION_SECRET,env.TEAM_PASSWORD]))),'AES-GCM',false,['encrypt','decrypt'])}
async function seal(env,obj){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(env),enc.encode(JSON.stringify(obj)));
  return b64(iv)+'.'+b64(new Uint8Array(data));
}
async function open(env,t,kind){
  try {
    if(typeof t!=='string'||t.length>8192) throw Error();
    const [i,d,...extra]=t.split('.');
    if(extra.length) throw Error();
    const obj=JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(i)},await key(env),unb64(d))));
    if(obj.kind!==kind||obj.exp<Date.now()||obj.root!==env.ROOT_FOLDER_ID) throw Error();
    return obj;
  }catch{fail(401,'인증 또는 전송 세션이 만료되었습니다.')}
}
async function eq(a,b){
  const x=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(a)));
  const y=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(b)));
  let diff=0; for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0;
}
const isPin = value => typeof value === 'string' && /^[0-9]{4}$/.test(value);
const guardWindow = 600;
let checkingPin = false;
function waitForLogin(seconds) {
  const r = json({error:`접속 시도가 많아요. ${seconds}초 후 다시 시도하세요.`},429);
  r.headers.set('Retry-After', String(seconds));
  return r;
}
// Only failed PIN attempts go into the local Cloudflare cache. Never cache a credential or raw IP.
// Counters are approximate across isolates and do not span Cloudflare locations.
async function checkPin(req,env,password) {
  if (checkingPin) return waitForLogin(2);
  const ip = req.headers.get('CF-Connecting-IP');
  const cache = Reflect.get(globalThis,'caches')?.default;
  if (!ip || !cache) fail(503,'로그인 보호 기능을 사용할 수 없습니다.');
  checkingPin = true;
  try {
    const now = Math.floor(Date.now()/1000);
    const groups = await Promise.all([[ip,3],['all',12]].map(async ([name,limit])=>{
      const hash = await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify([env.SESSION_SECRET,'login',name])));
      const k = new Request(new URL('/.login-guard/'+b64(new Uint8Array(hash)),req.url));
      const saved = await cache.match(k);
      const prev = saved ? await saved.json() : null;
      const record = prev?.until > now ? prev : {count:0,until:now+guardWindow};
      return {k,limit,record};
    }));
    const wait = Math.max(0,...groups.map(({limit,record})=>record.count>=limit ? record.until-now : 0));
    if (wait) return waitForLogin(wait);
    if (isPin(password) && await eq(password,env.TEAM_PASSWORD)) return null;
    await Promise.all(groups.map(({k,record})=>{
      record.count++;
      return cache.put(k,new Response(JSON.stringify(record),{headers:{'Cache-Control':'public, max-age='+(record.until-now)}}));
    }));
    return json({error:'비밀번호가 올바르지 않습니다.'},401);
  } catch {
    return json({error:'로그인 보호 기능을 확인할 수 없습니다. 잠시 후 다시 시도하세요.'},503);
  } finally {
    checkingPin = false;
  }
}
function id(v){if(typeof v!=='string'||!/^[a-zA-Z0-9_-]{1,200}$/.test(v))fail(400,'잘못된 파일 ID');return v}
function name(v){if(typeof v!=='string'||!v.trim()||v.length>255||/[\x00-\x1f\x7f]/.test(v))fail(400,'잘못된 파일 이름');return v}
async function body(req){
  if(Number(req.headers.get('Content-Length')||0)>16384||!req.body)fail(400,'잘못된 요청 본문');
  const reader=req.body.getReader();let length=0, parts=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>16384){await reader.cancel();fail(413,'요청이 너무 큽니다.')}parts.push(value)}
    const bytes=new Uint8Array(length);let i=0;for(const p of parts){bytes.set(p,i);i+=p.byteLength}return JSON.parse(dec.decode(bytes));
  }catch(e){if(e instanceof Fail)throw e;fail(400,'잘못된 JSON 요청')}
}
async function access(env){
  if(cached && cached.refresh===env.GOOGLE_REFRESH_TOKEN && cached.until>Date.now())return cached.token;
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,refresh_token:env.GOOGLE_REFRESH_TOKEN,grant_type:'refresh_token'})});
  if(!r.ok)fail(503,'Google 인증 갱신 실패. 관리자에게 문의하세요.');
  const j=await r.json(); if(!j.access_token)fail(503,'Google 인증 실패');
  cached={refresh:env.GOOGLE_REFRESH_TOKEN,token:j.access_token,until:Date.now()+Math.max(0,(j.expires_in||3600)-120)*1000};return cached.token;
}
async function google(env,url,opts={}){
  const headers=new Headers(opts.headers);headers.set('Authorization','Bearer '+await access(env));
  return fetch(url,{...opts,headers,redirect:'manual'});
}
async function checked(r){
  if(r.ok)return r;
  const s=r.status;
  if(s===404)fail(404,'파일 또는 폴더를 찾을 수 없습니다.');
  if(s===429||s===403)fail(s,'Google Drive 접근 권한, 저장 공간 또는 요청 한도를 확인하세요.');
  if(s>=500)fail(503,'Google Drive 일시 오류. 다시 시도하세요.');
  fail(502,'Google Drive 요청 실패 ('+s+')');
}
async function api(env,path,opts){return (await checked(await google(env,DRIVE+path,opts))).json()}
async function meta(env,v,thumbnail=false){return api(env,'/files/'+id(v)+'?fields='+fileFields+(thumbnail?',thumbnailLink':''))}
// Fail closed: no shortcuts, trashed ancestors, cycles or outside-root access.
async function inside(env,v,folder=false,thumbnail=false){
  let current=id(v), first=null;const seen=new Set();
  for(let depth=0;depth<20;depth++){
    if(seen.has(current))break;seen.add(current);
    const m=await meta(env,current,thumbnail&&depth===0);
    if(m.trashed||m.mimeType==='application/vnd.google-apps.shortcut')fail(403,'팀 폴더 외부 또는 바로가기는 접근할 수 없습니다.');
    if(!first){first=m;if(folder&&m.mimeType!==FOLDER)fail(400,'폴더가 아닙니다.')}
    if(current===env.ROOT_FOLDER_ID){if(m.mimeType!==FOLDER)fail(503,'팀 루트 설정 오류');return first;}
    if(!m.parents||m.parents.length!==1)break;
    current=id(m.parents[0]);
  }
  fail(403,'팀 폴더 외부 또는 너무 깊은 폴더입니다.');
}
function uploadURL(s){
  const u=new URL(s);
  if(u.protocol!=='https:'||!['www.googleapis.com','upload.googleapis.com'].includes(u.hostname)||u.port||u.username||u.password||u.pathname!=='/upload/drive/v3/files'||!u.searchParams.has('upload_id'))fail(502,'Google 업로드 세션 주소 오류');
  return u.href;
}
function offset(r,total){
  if(r.status===308){const m=/^bytes=0-(\d+)$/.exec(r.headers.get('Range')||'');const n=m?Number(m[1])+1:0;if(n<0||n>total)fail(502,'업로드 범위 오류');return n;}
  return total;
}
async function uploadResult(r,total){
  if(r.status===308)return json({offset:offset(r,total),done:false});
  if(r.status===404||r.status===410)fail(410,'업로드 세션이 만료되었습니다. 처음부터 다시 업로드하세요.');
  await checked(r);return json({offset:total,done:true,file:await r.json()});
}
const postJSON=(method,b)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
function native(m){return m.mimeType?.startsWith('application/vnd.google-apps.')}
// Only these fixed media types may be rendered on the application origin.
const mediaTypes=new Map(Object.entries({
  jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',
  webp:'image/webp',avif:'image/avif',bmp:'image/bmp',apng:'image/apng',
  mp4:'video/mp4',m4v:'video/mp4',webm:'video/webm',mov:'video/quicktime',ogv:'video/ogg'
}));
const safeTypes=new Set(mediaTypes.values());
function previewType(m){
  const type=(m.mimeType||'').split(';')[0].trim().toLowerCase();
  if(safeTypes.has(type))return type;
  if(type==='video/x-m4v')return 'video/mp4';
  if(type==='image/jpg')return 'image/jpeg';
  if(type&&type!=='application/octet-stream')return '';
  return mediaTypes.get(/\.([a-z0-9]+)$/i.exec(m.name)?.[1].toLowerCase())||'';
}
function inlineHeaders(type){
  return new Headers({'Content-Type':type,'Content-Disposition':'inline','Cross-Origin-Resource-Policy':'same-origin'});
}
// Never forward a Google credential to a client-supplied URL or follow arbitrary redirects.
function trustedThumbnail(link){
  try{
    const u=new URL(link);
    if(u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&
       /^(?:lh\d+\.googleusercontent\.com|drive\.google\.com|drive\.usercontent\.google\.com)$/.test(u.hostname))return u.href;
  }catch{}
  return '';
}
async function thumbnail(env,m){
  const type=previewType(m);
  if(!type)fail(415,'미리보기를 지원하지 않는 형식입니다.');
  let link=trustedThumbnail(m.thumbnailLink);
  if(m.thumbnailLink&&!link)fail(404,'썸네일 주소를 확인할 수 없습니다.');
  for(let hop=0;link&&hop<3;hop++){
    const r=await google(env,link);
    const mime=(r.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
    if(r.ok&&safeTypes.has(mime)&&mime.startsWith('image/'))return new Response(r.body,{headers:inlineHeaders(mime)});
    await r.body?.cancel();
    link=[301,302,303,307,308].includes(r.status)?trustedThumbnail(r.headers.get('Location')):'';
  }
  // Drive generates thumbnails asynchronously. Only fall back to a small original image.
  if(!m.thumbnailLink&&type.startsWith('image/')&&Number(m.size)>0&&Number(m.size)<=1024*1024){
    const r=await checked(await google(env,DRIVE+'/files/'+id(m.id)+'?alt=media'));
    return new Response(r.body,{headers:inlineHeaders(type)});
  }
  fail(404,'아직 썸네일이 없습니다.');
}
async function route(req,env){
  const u=new URL(req.url), p=u.pathname.replace(/\/$/,'')||'/', method=req.method;
  if(!env.SESSION_SECRET||env.SESSION_SECRET.length<32||typeof env.TEAM_PASSWORD!=='string'||(!isPin(env.TEAM_PASSWORD)&&env.TEAM_PASSWORD.length<16)||
     !env.ROOT_FOLDER_ID||!env.GOOGLE_CLIENT_ID||!env.GOOGLE_CLIENT_SECRET||!env.GOOGLE_REFRESH_TOKEN)
    fail(503,'서버 설정이 완료되지 않았습니다.');
  // Public readiness check. Never return credentials or call Drive anonymously.
  if(p==='/api/ready'&&method==='GET')return json({ready:true});
  if(p==='/api/login'&&method==='POST'){
    const b=await body(req);
    if(isPin(env.TEAM_PASSWORD)){
      const denied=await checkPin(req,env,b?.password);
      if(denied)return denied;
    } else if(typeof b?.password!=='string'||b.password.length>1024||!await eq(b.password,env.TEAM_PASSWORD))fail(401,'비밀번호가 올바르지 않습니다.');
    const exp=Date.now()+12*3600000;
    return json({token:await seal(env,{kind:'session',root:env.ROOT_FOLDER_ID,exp}),expiresAt:exp});
  }
  if((p==='/api/download'||p==='/api/preview')&&method==='GET'){
    const preview=p==='/api/preview';
    const t=await open(env,u.searchParams.get('ticket'),preview?'preview':'download'),m=await inside(env,t.id);
    if(native(m))fail(400,'Google 문서 형식은 다운로드를 지원하지 않습니다.');
    const type=previewType(m);
    if(preview&&!type)fail(415,'미리보기를 지원하지 않는 형식입니다.');
    const hdr=new Headers();const range=req.headers.get('Range');
    if(range){if(!/^bytes=(\d+-\d*|-\d+)$/.test(range))fail(416,'지원되지 않는 범위');hdr.set('Range',range)}
    const r=await google(env,DRIVE+'/files/'+id(m.id)+'?alt=media',{headers:hdr});
    if(r.status!==416)await checked(r);
    const h=preview?inlineHeaders(type):new Headers({'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(m.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))});
    h.set('Accept-Ranges','bytes');
    for(const k of ['Content-Length','Content-Range','Accept-Ranges'])if(r.headers.has(k))h.set(k,r.headers.get(k));
    if(r.status===416){await r.body?.cancel();h.delete('Content-Length');return new Response(null,{status:416,headers:h})}
    return new Response(r.body,{status:r.status,headers:h});
  }
  await open(env,req.headers.get('Authorization')?.replace(/^Bearer /,''),'session');
  if(p==='/api/thumbnail'&&method==='GET'){
    const m=await inside(env,u.searchParams.get('id'),false,true);
    return thumbnail(env,m);
  }
  if(p==='/api/list'&&method==='GET'){
    const folder=u.searchParams.get('folder')||env.ROOT_FOLDER_ID;const m=await inside(env,folder,true);
    const q=new URLSearchParams({q:"'"+id(folder)+"' in parents and trashed = false and mimeType != 'application/vnd.google-apps.shortcut'",fields:'nextPageToken,files('+fileFields+')',pageSize:'100',orderBy:'folder,name_natural'});
    if(u.searchParams.has('page'))q.set('pageToken',u.searchParams.get('page'));
    const data=await api(env,'/files?'+q);
    const files=(data.files||[]).map(({thumbnailLink,...file})=>({...file,previewType:previewType(file)}));
    return json({files,nextPageToken:data.nextPageToken,folder:{id:m.id,name:m.name},root:env.ROOT_FOLDER_ID});
  }
  if(p==='/api/quota'&&method==='GET'){
    const a=await api(env,'/about?fields=storageQuota');return json(a.storageQuota||{});
  }
  if(p==='/api/folder'&&method==='POST'){
    const b=await body(req);await inside(env,b.parent,true);
    return json(await api(env,'/files?fields='+fileFields,postJSON('POST',{name:name(b.name),mimeType:FOLDER,parents:[id(b.parent)]})),201);
  }
  if(p==='/api/trash'&&method==='POST'){
    const b=await body(req);if(b.id===env.ROOT_FOLDER_ID)fail(403,'루트 폴더는 삭제할 수 없습니다.');
    await inside(env,b.id);
    await api(env,'/files/'+id(b.id)+'?fields=id,trashed',postJSON('PATCH',{trashed:true}));return json({ok:true});
  }
  if(p==='/api/ticket'&&method==='POST'){
    const b=await body(req),m=await inside(env,b.id);
    if(native(m))fail(400,'일반 파일만 다운로드할 수 있습니다.');
    const kind=b.purpose??'download';
    if(kind!=='preview'&&kind!=='download')fail(400,'지원하지 않는 요청입니다.');
    if(kind==='preview'&&!previewType(m))fail(415,'미리보기를 지원하지 않는 형식입니다.');
    return json({ticket:await seal(env,{kind,root:env.ROOT_FOLDER_ID,id:m.id,exp:Date.now()+3600000})});
  }
  if(p==='/api/upload/start'&&method==='POST'){
    const b=await body(req);await inside(env,b.parent,true);const n=name(b.name),total=b.size;
    if(!Number.isSafeInteger(total)||total<0||total>MAX)fail(400,'파일 크기가 허용 범위를 벗어납니다.');
    const mime=typeof b.type==='string'&&/^[\w.+-]+\/[\w.+-]+$/.test(b.type)&&!b.type.startsWith('application/vnd.google-apps.')?b.type:'application/octet-stream';
    const metadata={name:n,mimeType:mime,parents:[id(b.parent)]};
    if(total===0){const f=await api(env,'/files?fields='+fileFields,postJSON('POST',metadata));return json({done:true,offset:0,file:f})}
    const r=await google(env,'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields='+fileFields,{...postJSON('POST',metadata),headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(total)}});
    await checked(r);
    const url=uploadURL(r.headers.get('Location')||'');
    const token=await seal(env,{kind:'upload',root:env.ROOT_FOLDER_ID,parent:b.parent,url,total,exp:Date.now()+6*86400000});
    return json({token,offset:0,done:false,chunk:CHUNK});
  }
  if((p==='/api/upload/chunk'&&method==='PUT')||(p==='/api/upload/status'&&method==='POST')){
    const t=await open(env,req.headers.get('X-Upload-Token'),'upload');
    await inside(env,t.parent,true);const url=uploadURL(t.url);
    if(p.endsWith('/status')){
      const r=await google(env,url,{method:'PUT',headers:{'Content-Range':'bytes */'+t.total},body:new Uint8Array(0)});
      return uploadResult(r,t.total);
    }
    const start=Number(req.headers.get('X-Offset')), len=Number(req.headers.get('Content-Length'));
    if(!req.headers.has('X-Offset')||!Number.isSafeInteger(start)||start<0||start>=t.total||!Number.isSafeInteger(len)||len<=0||len>CHUNK||start+len>t.total||(start+len<t.total&&len%262144!==0))fail(400,'잘못된 청크 범위');
    // Buffer at most 8 MiB, never the whole file; known length for Google.
    const bytes=await req.arrayBuffer();if(bytes.byteLength!==len)fail(400,'청크 크기 불일치');
    const r=await google(env,url,{method:'PUT',headers:{'Content-Type':'application/octet-stream','Content-Range':'bytes '+start+'-'+(start+len-1)+'/'+t.total},body:bytes});
    return uploadResult(r,t.total);
  }
  fail(404,'존재하지 않는 요청입니다.');
}
function protectedResponse(res) {
  const headers = new Headers(res.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
  return new Response(res.body, {status:res.status, headers});
}

export default {async fetch(req,env){
  const url = new URL(req.url);
  const origin = req.headers.get('Origin');
  const validHost = env.PUBLIC_ORIGIN ? url.origin === env.PUBLIC_ORIGIN :
    /^https:\/\/team-drive\.[a-z0-9-]+\.workers\.dev$/.test(url.origin);
  if (!validHost || (origin !== null && origin !== url.origin)) {
    return protectedResponse(json({error:'허용되지 않은 사이트입니다.'},403));
  }
  try {
    if (!url.pathname.startsWith('/api/')) {
      if (!['GET','HEAD'].includes(req.method)) return protectedResponse(json({error:'지원하지 않는 요청입니다.'},405));
      return protectedResponse(await env.ASSETS.fetch(req));
    }
    return protectedResponse(await route(req,env));
  } catch(e) {
    return protectedResponse(json({error:e instanceof Fail ? e.message : '서버 오류 또는 네트워크 연결 실패'}, e instanceof Fail ? e.status : 502));
  }
}};
