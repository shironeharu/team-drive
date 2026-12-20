import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n');
const worker = read('worker/worker.mjs');
const assetCall = 'await env.ASSETS.fetch(req)';
if (worker.split(assetCall).length !== 2) {
  throw new Error('Worker의 정적 파일 처리 코드를 확인하세요. 단일 파일을 생성하지 않았습니다.');
}

// Only embed the public files listed here. Never scan the Worker directory for assets.
const pages = {
  '/': ['text/html', read('worker/public/index.html')],
  '/app.js': ['text/javascript', read('worker/public/app.js')],
  '/style.css': ['text/css', read('worker/public/style.css')],
};
const bundle = `${worker.replace(assetCall, 'getStaticPage(req)')}
const pages = ${JSON.stringify(pages)};
function getStaticPage(req){const path=new URL(req.url).pathname;const entry=pages[path==="/index.html"?"/":path]; if(!entry)return new Response("Not found",{status:404});return new Response(req.method==="HEAD"?null:entry[1],{headers:{"Content-Type":entry[0]+"; charset=utf-8"}})}
`;

mkdirSync(new URL('dist/', root), { recursive: true });
writeFileSync(new URL('dist/TeamDriveDashboard.mjs', root), bundle, 'utf8');
console.log('dist/TeamDriveDashboard.mjs');
