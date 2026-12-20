import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/worker.mjs';

const env = {
  PUBLIC_ORIGIN:'https://worker.test', ROOT_FOLDER_ID:'root',
  TEAM_PASSWORD:'team-drive-test-password', SESSION_SECRET:'media-test-secret-with-more-than-32-characters',
  GOOGLE_REFRESH_TOKEN:'mock-refresh', GOOGLE_CLIENT_ID:'mock-client', GOOGLE_CLIENT_SECRET:'mock-secret'
};
const formats = {
  jpg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp', avif:'image/avif',
  mp4:'video/mp4', webm:'video/webm', mov:'video/quicktime'
};
const thumbnail = 'https://lh3.googleusercontent.com/drive-storage/mock-private-thumbnail=s220';
const folder = 'application/vnd.google-apps.folder';

async function setup(t) {
  const files = {
    root:{id:'root',name:'TEAM_STORAGE',mimeType:folder,parents:[]},
    album:{id:'album',name:'Album',mimeType:folder,parents:['root']},
    outside:{id:'outside',name:'Other',mimeType:folder,parents:[]}
  };
  for (const [id,mimeType] of Object.entries({...formats,bin:'application/octet-stream',html:'text/html',svg:'image/svg+xml'})) {
    files[id] = {id,name:'테스트.'+id,mimeType,parents:['album'],size:'8',thumbnailLink:thumbnail,hasThumbnail:true};
  }
  const calls = [];
  const drive = {thumbType:'image/jpeg'};
  t.mock.method(globalThis,'fetch',async (url,options={})=>{
    const u = new URL(url), headers = new Headers(options.headers);
    if (u.hostname === 'oauth2.googleapis.com') return Response.json({access_token:'mock-access',expires_in:3600});
    const range = headers.get('Range');
    calls.push({url:u.href,auth:headers.get('Authorization'),redirect:options.redirect,range});
    if (u.hostname === 'lh3.googleusercontent.com') {
      if (drive.redirect) return Response.redirect(drive.redirect);
      return new Response('THUMB',{headers:{'Content-Type':drive.thumbType}});
    }
    if (u.hostname !== 'www.googleapis.com') return new Response(null,{status:403});
    const fields = u.searchParams.get('fields') || '';
    function metadata(file) {
      const row = {...file};
      if (!fields.includes('thumbnailLink')) delete row.thumbnailLink;
      return row;
    }
    if (u.pathname === '/drive/v3/files') return Response.json({files:[files.jpg,files.mp4,files.svg,files.bin].map(metadata)});
    const file = files[u.pathname.split('/').pop()];
    if (!file) return new Response(null,{status:404});
    if (u.searchParams.get('alt') !== 'media') return Response.json(metadata(file));
    const mediaHeaders = {'Content-Type':file.mimeType,'Accept-Ranges':'bytes'};
    if (range === 'bytes=2-5') return new Response('CDEF',{
      status:206,headers:{...mediaHeaders,'Content-Length':'4','Content-Range':'bytes 2-5/8'}
    });
    if (range) return new Response(null,{status:416,headers:{'Content-Range':'bytes */8'}});
    return new Response('ABCDEFGH',{headers:{...mediaHeaders,'Content-Length':'8'}});
  });
  const request = (path,options={})=>worker.fetch(new Request(env.PUBLIC_ORIGIN+'/api/'+path,options),env);
  const post = (data,headers={})=>({method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  const login = await request('login',post({password:env.TEAM_PASSWORD}));
  assert.equal(login.status,200);
  const headers = {Authorization:'Bearer '+(await login.json()).token};
  const issue = (id,purpose)=>request('ticket',post({id,purpose},headers));
  async function ticket(id,purpose) {
    const result = await issue(id,purpose);
    assert.equal(result.status,200,id);
    const {ticket} = await result.json();
    assert.ok(ticket);
    return '?ticket='+encodeURIComponent(ticket);
  }
  return {files,drive,calls,request,issue,ticket,get:path=>request(path,{headers})};
}

function assertPrivate(response) {
  assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  assert.match(response.headers.get('Cache-Control'),/no-store/);
  assert.match(response.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
  assert.equal(response.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(response.headers.get('Cross-Origin-Resource-Policy'),'same-origin');
}

test('preview returns inline media while the original download remains an attachment',async t=>{
  const {request,ticket} = await setup(t);
  for (const [id,mime] of Object.entries(formats)) {
    const response = await request('preview'+await ticket(id,'preview'));
    assert.equal(response.status,200,id);
    assert.equal(response.headers.get('Content-Type'),mime);
    assert.match(response.headers.get('Content-Disposition'),/^inline\b/);
    assertPrivate(response);
    assert.equal(await response.text(),'ABCDEFGH');
  }
  const download = await request('download'+await ticket('jpg'));
  assert.equal(download.status,200);
  assert.equal(download.headers.get('Content-Type'),'application/octet-stream');
  assert.match(download.headers.get('Content-Disposition'),/^attachment\b/);
  assert.equal(await download.text(),'ABCDEFGH');
});

test('video seeking preserves single byte ranges and rejects invalid ranges',async t=>{
  const {request,ticket,calls} = await setup(t);
  const path = 'preview'+await ticket('mp4','preview');
  const seek = range=>request(path,{headers:{Range:range}});
  const slice = await seek('bytes=2-5');
  assert.equal(slice.status,206);
  assert.equal(calls.at(-1).range,'bytes=2-5');
  assert.equal(slice.headers.get('Content-Length'),'4');
  assert.equal(slice.headers.get('Accept-Ranges'),'bytes');
  assert.equal(slice.headers.get('Content-Range'),'bytes 2-5/8');
  assert.equal(slice.headers.get('Content-Type'),'video/mp4');
  assert.equal(await slice.text(),'CDEF');
  const pastEnd = await seek('bytes=9-');
  assert.equal(pastEnd.status,416);
  assert.equal(pastEnd.headers.get('Content-Range'),'bytes */8');
  const reads = ()=>calls.filter(c=>c.url.includes('alt=media')).length;
  const before = reads();
  assert.equal((await seek('bytes=1-2,4-5')).status,416);
  assert.equal(reads(),before);
});

test('preview requires an authenticated, purpose-specific ticket for a supported file',async t=>{
  const {issue,ticket,request,calls} = await setup(t);
  const anonymous = await request('ticket',{method:'POST',body:JSON.stringify({id:'jpg',purpose:'preview'})});
  assert.equal(anonymous.status,401);
  for (const id of ['bin','svg','html','album']) {
    const result = await issue(id,'preview');
    assert.ok(result.status >= 400 && result.status < 500,id);
  }
  assert.equal((await request('preview?ticket=invalid')).status,401);
  assert.equal((await request('preview'+await ticket('png'))).status,401);
  assert.equal((await request('download'+await ticket('png','preview'))).status,401);
  assert.ok(!calls.some(c=>c.url.includes('alt=media')));
});

test('a moved or trashed album invalidates existing previews and blocks thumbnails',async t=>{
  const {files,request,issue,ticket,get,calls} = await setup(t);
  const path = 'preview'+await ticket('mp4','preview');
  for (const change of [{parents:['outside']},{parents:['root'],trashed:true}]) {
    Object.assign(files.album,change);
    assert.equal((await request(path,{headers:{Range:'bytes=2-5'}})).status,403);
    assert.equal((await issue('mp4','preview')).status,403);
    assert.equal((await get('thumbnail?id=mp4')).status,403);
  }
  assert.ok(!calls.some(c=>c.url.includes('alt=media') || c.url.includes('googleusercontent.com')));
});

test('list identifies media without exposing thumbnail URLs or overriding unsafe content types',async t=>{
  const {files,get} = await setup(t);
  files.svg.name = 'not-a-photo.jpg';
  files.mp4.name = 'Clip.MP4';
  files.mp4.mimeType = 'application/octet-stream';
  const list = await get('list?folder=album');
  assert.equal(list.status,200);
  const data = await list.text();
  assert.doesNotMatch(data,/thumbnailLink|googleusercontent|mock-access/);
  assert.deepEqual(JSON.parse(data).files.map(file=>file.previewType),['image/jpeg','video/mp4','','']);
});

test('thumbnail proxy serves only authenticated raster images',async t=>{
  const {request,get,calls,drive} = await setup(t);
  assert.equal((await request('thumbnail?id=jpg')).status,401);
  assert.equal(calls.length,0);
  const result = await get('thumbnail?id=mp4');
  assert.equal(result.status,200);
  assert.equal(result.headers.get('Content-Type'),'image/jpeg');
  assertPrivate(result);
  assert.equal(await result.text(),'THUMB');
  const last = calls.at(-1);
  assert.equal(new URL(last.url).hostname,'lh3.googleusercontent.com');
  assert.equal(last.auth,'Bearer mock-access');
  assert.ok(['manual','error'].includes(last.redirect));
  for (const mime of ['image/svg+xml','text/html']) {
    drive.thumbType = mime;
    const bad = await get('thumbnail?id=mp4');
    assert.ok(!bad.ok);
    assert.doesNotMatch(await bad.text(),/THUMB|mock-access|googleusercontent/);
  }
});

test('thumbnail credentials are never sent to an untrusted host or insecure URL',async t=>{
  const {get,files,calls,drive} = await setup(t);
  for (const link of ['https://other.test/abc','http://lh3.googleusercontent.com/abc','https://lh3.googleusercontent.com.other.test/abc']) {
    files.mp4.thumbnailLink = link;
    const response = await get('thumbnail?id=mp4');
    assert.ok(!response.ok);
    assert.doesNotMatch(await response.text(),/mock-access|other\.test|googleusercontent/);
  }
  assert.ok(calls.every(c=>new URL(c.url).origin==='https://www.googleapis.com'));
  drive.redirect = 'https://other.test/abc';
  assert.equal((await get('thumbnail?id=jpg')).ok,false);
  assert.equal(calls.at(-1).url,thumbnail);
  assert.ok(!calls.some(c=>c.url.includes('other.test')));
});

test('missing Drive thumbnails only fall back to small images, never large images or videos',async t=>{
  const {get,files,calls} = await setup(t);
  for (const file of [files.jpg,files.mp4,files.png]) delete file.thumbnailLink;
  files.png.size = String(1024*1024+1);
  for (const id of ['mp4','png']) assert.equal((await get('thumbnail?id='+id)).ok,false);
  assert.ok(!calls.some(c=>c.url.includes('alt=media')));
  const image = await get('thumbnail?id=jpg');
  assert.equal(image.status,200);
  assert.equal(image.headers.get('Content-Type'),'image/jpeg');
  assert.equal(await image.text(),'ABCDEFGH');
  assertPrivate(image);
});
