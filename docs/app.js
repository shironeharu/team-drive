'use strict';
const $=id=>document.getElementById(id);
const API=String(window.TEAM_DRIVE_API||'').replace(/\/$/,'');
const configured=(()=>{try{
  const endpoint=new URL(API);
  return endpoint.protocol==='https:'&&endpoint.origin===API&&!API.includes('YOUR-');
}catch{return false}})();
const FOLDER='application/vnd.google-apps.folder';
const CHUNK=8*1024*1024;
const state={token:sessionStorage.getItem('team.session')||'',root:'',folder:'',crumbs:[],files:[],page:null,selected:new Set(),jobs:[],running:false,loadId:0};
let toastTimer;
try{for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k?.startsWith('td.upload.')){const v=JSON.parse(localStorage.getItem(k)||'null');if(!v||Date.now()-v.saved>=6*86400000)localStorage.removeItem(k)}}}catch{}
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,5500)}
function el(tag,cls,value){const e=document.createElement(tag);if(cls)e.className=cls;if(value!==undefined)e.textContent=value;return e}
function btn(label,fn,cls=''){const b=el('button',cls,label);b.type='button';b.onclick=fn;return b}
function fmt(n){if(n===undefined||n===null||n==='')return '—';n=Number(n);if(!Number.isFinite(n))return '—';let i=0;const units=['B','KB','MB','GB','TB','PB'];while(n>=1024&&i<units.length-1){i++;n/=1024}return n.toLocaleString('ko-KR',{maximumFractionDigits:i===0?0:1})+' '+units[i]}
function showLogin(message=''){state.token='';sessionStorage.removeItem('team.session');$('app').hidden=true;$('login').hidden=false;$('loginError').textContent=message}
class APIError extends Error{constructor(status,msg){super(msg);this.status=status}}
async function api(path,{method='GET',data,headers={},body,auth=true}={}){
  if(!configured)throw new Error('config.js에 Worker 주소를 설정하세요.');
  const h=new Headers(headers);if(auth)h.set('Authorization','Bearer '+state.token);
  if(data!==undefined){h.set('Content-Type','application/json');body=JSON.stringify(data)}
  const r=await fetch(API+'/api/'+path,{method,headers:h,body,cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:path==='ready'?AbortSignal.timeout(10000):undefined});
  let j;try{j=await r.json()}catch{throw new APIError(r.status,'서버 응답을 확인할 수 없습니다.')}
  if(!r.ok){if(auth&&r.status===401&&!(path.startsWith('upload/')))showLogin('로그인이 만료되었습니다. 다시 접속하세요.');throw new APIError(r.status,j.error||'요청 실패')}
  return j;
}
async function quota(){try{
  const q=await api('quota');const used=Number(q.usage),limit=Number(q.limit);
  $('quotaText').textContent=Number.isFinite(limit)&&limit>0?fmt(used)+' / '+fmt(limit):fmt(used)+' 사용';
  $('quotaBar').style.width=(limit>0?Math.min(100,used/limit*100):0)+'%';
  $('quotaFree').textContent=limit>0?fmt(Math.max(0,limit-used))+' 남음 · 개인 파일 포함':'계정 전체 용량';
}catch{$('quotaText').textContent='용량 확인 불가';$('quotaFree').textContent='Drive API 응답을 확인하세요.'}}
async function load(folder=state.folder,page=null,crumbs=null){
  const loadId=++state.loadId;
  $('refresh').disabled=true;$('more').disabled=true;
  try{
    const q=new URLSearchParams();if(folder)q.set('folder',folder);if(page)q.set('page',page);
    const j=await api('list?'+q);
    if(loadId!==state.loadId)return;
    state.root=j.root;state.folder=j.folder.id;
    if(!page){state.files=[];state.selected.clear();$('search').value='';state.crumbs=crumbs||[{id:j.root,name:'팀 드라이브'}]}
    const seen=new Set(state.files.map(f=>f.id));state.files.push(...(j.files||[]).filter(f=>!seen.has(f.id)));
    state.page=j.nextPageToken||null;render();
  }finally{if(loadId===state.loadId){$('refresh').disabled=false;$('more').disabled=false}}
}
function refresh(){return load(state.folder,null,state.crumbs).catch(e=>toast(e.message))}
function go(f){load(f.id,null,[...state.crumbs,{id:f.id,name:f.name}]).catch(e=>toast(e.message))}
function supported(f){return !f.mimeType?.startsWith('application/vnd.google-apps.')}
function render(){
  $('breadcrumbs').replaceChildren();
  state.crumbs.forEach((c,i)=>{if(i)$('breadcrumbs').append(el('span','muted','›'));$('breadcrumbs').append(btn(c.name,()=>load(c.id,null,state.crumbs.slice(0,i+1)).catch(e=>toast(e.message))))});
  const query=$('search').value.trim().toLocaleLowerCase();
  const files=state.files.filter(f=>f.name.toLocaleLowerCase().includes(query));
  $('rows').replaceChildren();$('count').textContent=files.length+'개'+(state.page?' 이상':'');
  for(const f of files){
    const tr=el('tr');const ck=el('td','check');const check=document.createElement('input');check.type='checkbox';check.checked=state.selected.has(f.id);check.setAttribute('aria-label',f.name+' 선택');check.onchange=()=>{if(check.checked)state.selected.add(f.id);else state.selected.delete(f.id);selection(files)};ck.append(check);tr.append(ck);
    const n=el('td');const isFolder=f.mimeType===FOLDER;const b=btn('',()=>isFolder?go(f):download([f]),'file-name');
    b.disabled=!isFolder&&!supported(f);const ext=(f.name.split('.').length>1?f.name.split('.').pop():'FILE').slice(0,4).toUpperCase();
    b.append(el('span','file-icon'+(isFolder?' folder-icon':''),isFolder?'▰':ext),el('span','',f.name));b.title=f.name;n.append(b);tr.append(n);
    tr.append(el('td','size',isFolder?'—':fmt(f.size)),el('td','date',f.modifiedTime?new Date(f.modifiedTime).toLocaleDateString('ko-KR'):'—'));
    const a=el('td','actions'),set=el('div','actionset');
    if(isFolder)set.append(btn('열기',()=>go(f)));else if(supported(f))set.append(btn('받기',()=>download([f])));
    set.append(btn('삭제',()=>trash([f]),'danger-text'));a.append(set);tr.append(a);$('rows').append(tr);
  }
  $('empty').hidden=files.length>0;$('empty').textContent=query?'검색 결과가 없습니다.':'아직 파일이 없습니다. 파일을 업로드해 보세요.';
  $('more').hidden=!state.page;selection(files);
}
function selection(files=state.files.filter(f=>f.name.toLocaleLowerCase().includes($('search').value.trim().toLocaleLowerCase()))){
  $('selection').hidden=!state.selected.size;$('selectedCount').textContent=state.selected.size+'개 선택';
  $('selectAll').checked=files.length>0&&files.every(f=>state.selected.has(f.id));
  $('selectAll').indeterminate=!$('selectAll').checked&&files.some(f=>state.selected.has(f.id));
  $('downloadSelected').disabled=!state.files.some(f=>state.selected.has(f.id)&&supported(f));
}
function selected(){return state.files.filter(f=>state.selected.has(f.id))}
async function trash(files){
  if(!files.length||!confirm(files.length+'개 항목을 휴지통으로 이동할까요? 폴더 안의 파일도 함께 영향을 받습니다.'))return;
  let ok=0;try{for(const f of files){await api('trash',{method:'POST',data:{id:f.id}});ok++}toast(ok+'개 항목을 휴지통으로 이동했습니다.')}
  catch(e){toast(ok+'개 이동 · '+e.message)}finally{await refresh();quota()}
}
async function download(files){
  const list=files.filter(supported);if(!list.length)return;
  if(list.length>1&&!confirm(list.length+'개 파일을 각각 다운로드합니다. 브라우저에서 다중 다운로드를 허용하세요.'))return;
  try{
    for(const f of list){
      const t=await api('ticket',{method:'POST',data:{id:f.id}});
      const a=document.createElement('a');a.href=API+'/api/download?ticket='+encodeURIComponent(t.ticket);a.download=f.name;a.referrerPolicy='no-referrer';a.rel='noreferrer';document.body.append(a);a.click();a.remove();
    }
    toast('다운로드 요청을 보냈습니다. 브라우저 다운로드 목록을 확인하세요.');
  }catch(e){toast(e.message)}
}
function renderJobs(){
  $('transfers').hidden=!state.jobs.length;$('jobs').replaceChildren();
  for(const j of state.jobs){
    const card=el('div','job'),top=el('div','jobtop');
    top.append(el('strong','',j.name));
    if(['queued','uploading','retrying'].includes(j.status))top.append(btn('일시정지',()=>{j.pause=true;if(j.status==='queued')j.status='paused';renderJobs()}));
    if(['paused','error'].includes(j.status))top.append(btn('재개',()=>{if(!state.token){toast('먼저 로그인하세요.');return}j.pause=false;j.status='queued';j.error='';renderJobs();runQueue()}));
    if(['paused','error','queued'].includes(j.status))top.append(btn('제거',()=>{state.jobs=state.jobs.filter(a=>a!==j);if(j.key)localStorage.removeItem(j.key);renderJobs()}));
    const bar=el('div','meter'),inner=el('div');const pct=j.file.size?Math.min(100,j.offset/j.file.size*100):j.status==='done'?100:0;inner.style.width=pct+'%';bar.append(inner);
    const labels={queued:'대기 중',uploading:'업로드 중',retrying:'재연결 중',paused:'일시정지',done:'완료',error:'오류'};
    const status=el('div','jobstatus');status.append(el('span','',j.error||labels[j.status]),el('span','',fmt(j.offset)+' / '+fmt(j.file.size)+' · '+pct.toFixed(1)+'%'));
    card.append(top,bar,status);$('jobs').append(card);
  }
}
async function fingerprint(f,parent){
  const ends=await Promise.all([f.slice(0,65536).arrayBuffer(),f.slice(Math.max(0,f.size-65536)).arrayBuffer()]);
  const h=new Uint8Array(await crypto.subtle.digest('SHA-256',await new Blob([JSON.stringify([API,parent,f.name,f.size,f.lastModified]),...ends]).arrayBuffer()));
  return 'td.upload.'+Array.from(h,x=>x.toString(16).padStart(2,'0')).join('');
}
function addFiles(files){
  if(!state.folder)return toast('폴더를 불러온 뒤 업로드하세요.');
  for(const f of files)state.jobs.push({file:f,name:f.name,parent:state.folder,status:'queued',offset:0,pause:false});
  renderJobs();runQueue();
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function checkpoint(j){try{localStorage.setItem(j.key,JSON.stringify({token:j.token,offset:j.offset,saved:Date.now()}))}catch{}}
function forget(j){try{localStorage.removeItem(j.key)}catch{}}
async function status(j){return api('upload/status',{method:'POST',headers:{'X-Upload-Token':j.token}})}
async function runJob(j){
  j.key=await fingerprint(j.file,j.parent);
  if(!j.token){try{const saved=JSON.parse(localStorage.getItem(j.key)||'null');if(saved&&Date.now()-saved.saved<6*86400000)j.token=saved.token}catch{}}
  let result;
  if(j.token){
    try{result=await status(j)}
    catch(e){if(e.status===410||e.status===401){forget(j);j.token=null;throw new Error('기존 업로드 세션 만료 · 파일 목록을 확인한 뒤 재개하면 새로 시작합니다.')}throw e}
  }else{
    result=await api('upload/start',{method:'POST',data:{parent:j.parent,name:j.name,size:j.file.size,type:j.file.type}});
    j.token=result.token;if(j.token)checkpoint(j);
  }
  j.offset=result.offset;
  while(!result.done){
    if(j.pause||!state.token){j.status='paused';checkpoint(j);return}
    const from=j.offset,to=Math.min(j.file.size,from+CHUNK);let last;
    for(let attempt=0;attempt<4;attempt++){
      try{
        if(attempt>0){
          j.status='retrying';renderJobs();await sleep(800*2**attempt);
          result=await status(j);j.offset=result.offset;if(result.done||j.offset!==from){last=null;break}
        }
        j.status='uploading';renderJobs();
        result=await api('upload/chunk',{method:'PUT',headers:{'X-Upload-Token':j.token,'X-Offset':String(from),'Content-Type':'application/octet-stream'},body:j.file.slice(from,to)});
        j.offset=result.offset;last=null;break;
      }catch(e){last=e;if(e.status&&![429,500,502,503,504].includes(e.status))break}
    }
    if(last){if(last.status===410||last.status===401){forget(j);j.token=null;}throw last}
    if(!result.done&&j.offset<=from)throw new Error('서버 전송 위치를 다시 확인해야 합니다. 재개 버튼을 눌러주세요.');
    checkpoint(j);renderJobs();
  }
  j.offset=j.file.size;j.status='done';forget(j);
}
async function runQueue(){
  if(state.running)return;state.running=true;
  try{while(state.token){
    const j=state.jobs.find(x=>x.status==='queued');if(!j)break;j.status='uploading';renderJobs();
    try{await runJob(j);if(j.status==='done'&&j.parent===state.folder)await refresh()}
    catch(e){j.status='error';j.error=e.message}
    renderJobs();
  }}finally{state.running=false;if(state.token)quota()}
}
async function enter(){
  await load('',null);$('login').hidden=true;$('app').hidden=false;quota();
}
$('loginForm').onsubmit=async e=>{e.preventDefault();$('loginBtn').disabled=true;$('loginError').textContent='';try{
  const j=await api('login',{method:'POST',auth:false,data:{password:$('password').value}});$('password').value='';state.token=j.token;sessionStorage.setItem('team.session',j.token);await enter();
}catch(err){showLogin(err.message)}finally{$('loginBtn').disabled=false}};
$('logout').onclick=()=>{for(const j of state.jobs)j.pause=true;showLogin();toast('로그아웃했습니다.')};
$('goHome').onclick=()=>load(state.root,null).catch(e=>toast(e.message));
$('refresh').onclick=()=>{refresh();quota()};
$('more').onclick=()=>load(state.folder,state.page).catch(e=>toast(e.message));
$('search').oninput=render;
$('selectAll').onchange=e=>{const query=$('search').value.trim().toLowerCase();for(const f of state.files.filter(x=>x.name.toLowerCase().includes(query)))e.target.checked?state.selected.add(f.id):state.selected.delete(f.id);render()};
$('downloadSelected').onclick=()=>download(selected());
$('deleteSelected').onclick=()=>trash(selected());
$('upload').onclick=()=>$('fileInput').click();
$('fileInput').onchange=e=>{addFiles([...e.target.files]);e.target.value=''};
$('dropzone').onclick=()=>$('fileInput').click();$('dropzone').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('fileInput').click()}};
for(const evt of ['dragenter','dragover'])$('dropzone').addEventListener(evt,e=>{e.preventDefault();$('dropzone').classList.add('drag')});
for(const evt of ['dragleave','drop'])$('dropzone').addEventListener(evt,e=>{e.preventDefault();$('dropzone').classList.remove('drag')});
$('dropzone').addEventListener('drop',e=>addFiles([...e.dataTransfer.files]));
$('newFolder').onclick=()=>{$('folderName').value='';$('folderDialog').showModal();$('folderName').focus()};
$('cancelFolder').onclick=()=>$('folderDialog').close();
$('folderForm').onsubmit=async e=>{e.preventDefault();const submit=e.target.querySelector('[type=submit]');submit.disabled=true;try{await api('folder',{method:'POST',data:{parent:state.folder,name:$('folderName').value}});$('folderDialog').close();await refresh()}catch(err){toast(err.message)}finally{submit.disabled=false}};
$('clearDone').onclick=()=>{state.jobs=state.jobs.filter(j=>j.status!=='done');renderJobs()};
async function start(){
  if(!configured)return;
  $('retrySetup').hidden=true;
  $('setupMessage').textContent='저장소 설정을 확인하고 있어요.';
  try{
    const status=await api('ready',{auth:false});
    if(status.ready!==true)throw new Error();
  }catch{
    $('setupMessage').textContent='저장소에 연결할 수 없어요. 잠시 후 다시 확인해 주세요.';
    $('retrySetup').hidden=false;
    return;
  }
  $('setup').hidden=true;
  $('loginForm').hidden=false;
  $('password').disabled=false;
  if(state.token)enter().catch(e=>showLogin(e.message));
}
$('retrySetup').onclick=start;
start();
