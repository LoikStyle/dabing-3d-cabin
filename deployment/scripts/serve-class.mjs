import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile, stat} from 'node:fs/promises';
import {extname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import worker from '../worker.mjs';
import {openDatabase} from './d1-shim.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const port = Number(process.env.PORT || 8787);
const origin = process.env.CABIN_SITE_ORIGIN || `http://127.0.0.1:${port}`;
const admin = process.env.CLASS_ADMIN_KEY || '';
const tracker = process.env.CLASS_TRACKER_KEY || '';
const code = process.env.CLASS_CODE || '';
const codeHash = process.env.CLASS_CODE_HASH || (code ? createHash('sha256').update(code.trim()).digest('hex') : '');

if (!admin || !tracker || !codeHash) {
  console.error('Set CLASS_ADMIN_KEY, CLASS_TRACKER_KEY, and CLASS_CODE (or CLASS_CODE_HASH) before starting.');
  process.exit(1);
}

const env = {
  DB:openDatabase(process.env.CLASS_DB || ':memory:'),
  CABIN_SITE_ORIGIN:origin,
  CLASS_ADMIN_KEY:admin,
  CLASS_TRACKER_KEY:tracker,
  CLASS_CODE_HASH:codeHash,
  BOT_OWNER_KEY:process.env.BOT_OWNER_KEY || '',
};

const types = {
  '.html':'text/html; charset=utf-8',
  '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8',
  '.json':'application/json; charset=utf-8',
  '.webp':'image/webp',
  '.png':'image/png',
  '.mp3':'audio/mpeg',
  '.vtt':'text/vtt; charset=utf-8',
  '.txt':'text/plain; charset=utf-8',
};

function siteConfig() {
  return 'window.CabinPublication = Object.freeze(' + JSON.stringify({
    botsEndpoint:origin + '/api/community/bots',
    classEndpoint:origin + '/api/class',
  }) + ');\n';
}

async function seed() {
  const students = [
    {studentNo:'01', displayName:'陈一', defaultSeat:1, botStyle:{shape:'round', body:'#c45c26'}},
    {studentNo:'02', displayName:'林二', defaultSeat:2, botStyle:{shape:'orb', body:'#438bff'}},
    {studentNo:'03', displayName:'未到学员', defaultSeat:3, botStyle:{shape:'pebble', body:'#15cbbb'}},
  ];
  const imported = await worker.fetch(new Request(origin + '/api/class/students', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({adminKey:admin, students}),
  }), env);
  const opened = await worker.fetch(new Request(origin + '/api/class/session/open', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({adminKey:admin, title:'本地验收课', forceCloseOpen:true}),
  }), env);
  if (!imported.ok || !opened.ok) {
    console.error('Could not seed the demo roster.');
    console.error(await imported.text());
    console.error(await opened.text());
    return;
  }
  const session = await opened.json();
  console.log('Seeded students 01 陈一, 02 林二, and 03 未到学员. Open session:', session.session?.title);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname === '/site-config.js') {
      response.writeHead(200, {'Content-Type':'text/javascript; charset=utf-8', 'Cache-Control':'no-store'});
      response.end(siteConfig());
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await readBody(request);
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value != null) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      const upstream = await worker.fetch(new Request(url, {method:request.method, headers, body}), env);
      const payload = Buffer.from(await upstream.arrayBuffer());
      const out = {'Cache-Control':'no-store'};
      upstream.headers.forEach((value, key) => { out[key] = value; });
      response.writeHead(upstream.status, out);
      response.end(payload);
      return;
    }
    const base = root.endsWith(sep) ? root : root + sep;
    let filePath = resolve(root, '.' + decodeURIComponent(url.pathname));
    if (filePath !== root && !filePath.startsWith(base)) {
      response.writeHead(403);
      response.end('Forbidden');
      return;
    }
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = resolve(filePath, 'index.html');
    const file = await readFile(filePath);
    response.writeHead(200, {'Content-Type':types[extname(filePath)] || 'application/octet-stream', 'Cache-Control':'no-cache'});
    response.end(file);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'EISDIR') {
      response.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'});
      response.end('Not found');
      return;
    }
    response.writeHead(500, {'Content-Type':'text/plain; charset=utf-8'});
    response.end('Local classroom server failed');
  }
});

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

server.listen(port, '127.0.0.1', async () => {
  console.log('Classroom demo: ' + origin + '/classroom/');
  console.log('Check-in page: ' + origin + '/classroom/arrive.html');
  console.log('Simulator: ' + origin + '/classroom/?sim=1');
  if (process.argv.includes('--seed')) await seed();
});
