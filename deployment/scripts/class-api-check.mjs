import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import worker from '../worker.mjs';
import {openDatabase} from './d1-shim.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const origin = 'https://ayang0097.github.io';
const admin = 'test-admin-key-0123456789';
const tracker = 'test-tracker-key-0123456789';
const code = 'term-secret';
const codeHash = createHash('sha256').update(code).digest('hex');
const failures = [];

function env(db) {
  return {
    DB:db,
    CABIN_SITE_ORIGIN:origin,
    CLASS_ADMIN_KEY:admin,
    CLASS_TRACKER_KEY:tracker,
    CLASS_CODE_HASH:codeHash,
    BOT_OWNER_KEY:'owner-key-should-stay-separate',
  };
}

async function call(db, method, path, {body, originHeader, cors = true} = {}) {
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (cors && originHeader !== false) headers.set('Origin', originHeader || origin);
  const response = await worker.fetch(new Request('https://worker.test' + path, {
    method,
    headers,
    body:body === undefined ? undefined : JSON.stringify(body),
  }), env(db));
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = {raw:text}; }
  return {status:response.status, json, headers:response.headers};
}

function check(name, ok) {
  if (!ok) failures.push(name);
  console.log((ok ? 'ok   ' : 'FAIL ') + name);
}

const scene = readFileSync(join(root, 'classroom', 'assets', 'scene.js'), 'utf8');
check('scene keeps the shared seat pitch', scene.includes('tableBanks = [-3.43, 0, 3.43]') && scene.includes('-3.78 + row * 1.48'));
check('live classroom is the default export path', scene.includes("options.mode !== 'decor'") && scene.includes('setOccupants'));

const db = openDatabase();
const students = [
  {studentNo:'01', displayName:'陈一', defaultSeat:1, botStyle:{shape:'round', body:'#c45c26'}},
  {studentNo:'02', displayName:'林二', defaultSeat:2, botStyle:{shape:'orb', body:'#438bff'}},
  {studentNo:'03', displayName:'路人不会绑定', defaultSeat:3},
];

let response = await call(db, 'GET', '/api/class/session/current', {cors:false});
check('no class yet', response.status === 200 && response.json.session === null && response.json.occupants.length === 0);
check('snapshot allows any origin', response.headers.get('Access-Control-Allow-Origin') === '*');

response = await call(db, 'GET', '/api/community/bots');
check('community list still works', response.status === 200 && Array.isArray(response.json.bots) && response.json.next === null);
response = await call(db, 'GET', '/api/community/bots/post-' + 'ab'.repeat(16));
check('community missing id keeps its 404', response.status === 404 && response.json.error === '小屋里没有这个请求。');
response = await call(db, 'POST', '/api/community/bots', {body:{publish:true}, originHeader:'https://evil.example'});
check('community still rejects a foreign origin', response.status === 403 && response.json.error === '请从小屋的上传页提交。');

response = await call(db, 'POST', '/api/class/bind', {body:{studentNo:'01', classCode:code}});
check('unknown student cannot bind before the roster', response.status === 404);

response = await call(db, 'POST', '/api/class/students', {body:{adminKey:admin, students}});
check('roster import', response.status === 200 && response.json.upserted === 3 && response.json.students.every(student => student.bound === false));
check('roster hides tokens', !JSON.stringify(response.json).includes('arrive') && !JSON.stringify(response.json).includes('hash'));

response = await call(db, 'POST', '/api/class/bind', {body:{studentNo:'99', classCode:code}});
check('student outside the roster cannot bind', response.status === 404 && response.json.error === '名册里没有这个学号。');
response = await call(db, 'POST', '/api/class/bind', {body:{studentNo:'01', classCode:'nope'}});
check('wrong term code cannot bind', response.status === 401);
response = await call(db, 'POST', '/api/class/bind', {body:{studentNo:'01', classCode:code}, originHeader:'https://evil.example'});
check('browser bind from another origin is refused', response.status === 403);

response = await call(db, 'POST', '/api/class/bind', {body:{studentNo:'01', classCode:code}});
const token = response.json.arriveToken;
check('first bind returns a token once', response.status === 201 && typeof token === 'string' && token.length === 64);
check('bind url is the shared arrive page', response.json.arriveUrl === origin + '/dabing-3d-cabin/classroom/arrive.html');
response = await call(db, 'POST', '/api/class/bind', {body:{studentNo:'01', classCode:code}});
check('second device cannot take the token', response.status === 409 && response.json.error === '这个学号已经绑定过。若是本人换设备，请让老师重置绑定。');

response = await call(db, 'POST', '/api/class/arrive', {body:{arriveToken:token}});
check('arrive before class says the class has not started', response.status === 409 && response.json.error === '本节课还没开始');

response = await call(db, 'POST', '/api/class/session/open', {body:{adminKey:admin, title:'11-28 下午'}});
const sessionId = response.json.session?.id;
check('open class', response.status === 201 && response.json.session.status === 'open' && sessionId);
response = await call(db, 'POST', '/api/class/session/open', {body:{adminKey:admin, title:'重复'}});
check('second open conflicts', response.status === 409);

response = await call(db, 'POST', '/api/class/arrive', {body:{arriveToken:token}});
check('check-in lands on the default seat', response.status === 200 && response.json.occupant.studentNo === '01' && response.json.occupant.state === 'seated' && response.json.occupant.seat === 1 && response.json.occupant.x === -4.03 && response.json.occupant.z === -3.07);

const second = await call(db, 'POST', '/api/class/bind', {body:{studentNo:'02', classCode:code}});
const tokenTwo = second.json.arriveToken;
await call(db, 'POST', '/api/class/arrive', {body:{arriveToken:tokenTwo}});
response = await call(db, 'GET', '/api/class/session/current');
const snapshotText = JSON.stringify(response.json);
check('present list is only the two arrivals', response.json.occupants.length === 2 && response.json.occupants.every(person => person.studentNo !== '03'));
check('public snapshot has no secrets or absent students', !/arriveToken|adminKey|trackerKey|classCode|token_hash|路人/.test(snapshotText));
check('snapshot is sorted and styled', response.json.occupants[0].studentNo === '01' && response.json.occupants[0].botStyle.body === '#c45c26');

response = await call(db, 'POST', '/api/class/students', {body:{adminKey:admin, students:[{studentNo:'01', displayName:'陈一', defaultSeat:1}]}});
response = await call(db, 'POST', '/api/class/arrive', {body:{arriveToken:token}});
check('reimport keeps the token', response.status === 200);

response = await call(db, 'POST', '/api/class/position', {
  body:{trackerKey:tracker, sessionId, updates:[{studentId:response.json.occupant.studentId, x:-1.7, z:0.4, state:'walking', source:'sim'}]},
  originHeader:false,
});
const studentId = (await call(db, 'GET', '/api/class/session/current')).json.occupants[0].studentId;
check('tracker can write without an Origin header', response.status === 200 && response.json.updated === 1 && response.json.rejected.length === 0);
response = await call(db, 'POST', '/api/class/arrive', {body:{arriveToken:token}});
check('repeat check-in does not reset a moved position', response.json.occupant.x === -1.7 && response.json.occupant.state === 'walking');

response = await call(db, 'POST', '/api/class/position', {
  body:{trackerKey:tracker, sessionId, updates:[
    {studentId:'missing-student', x:0, z:0, state:'walking', source:'sim'},
    {x:1, z:1, state:'walking', source:'sim'},
    {studentId, x:99, z:-9, state:'walking', source:'yolo'},
  ]},
  originHeader:false,
});
check('unregistered and anonymous points are rejected', response.json.updated === 1 && response.json.rejected.length === 2);
response = await call(db, 'GET', '/api/class/session/current');
check('out of range coordinates are clamped', response.json.occupants[0].x === 6.2 && response.json.occupants[0].z === -6.3);

response = await call(db, 'POST', '/api/class/position', {
  body:{trackerKey:'wrong-key-0123456789', sessionId, updates:[{studentId, x:0, z:0, state:'walking', source:'sim'}]},
  originHeader:false,
});
check('wrong tracker key is rejected', response.status === 401);

await call(db, 'POST', '/api/class/position', {
  body:{trackerKey:tracker, sessionId, updates:[{studentId, x:-1.2, z:0.2, state:'uncertain', source:'sim'}]},
  originHeader:false,
});
await call(db, 'POST', '/api/class/position', {
  body:{trackerKey:tracker, sessionId, updates:[{studentId, x:-1.2, z:0.2, state:'frozen', source:'sim'}]},
  originHeader:false,
});
response = await call(db, 'GET', '/api/class/session/current');
check('uncertain then frozen keeps the last uncertain point', response.json.occupants[0].state === 'frozen' && response.json.occupants[0].x === -1.2 && response.json.occupants[0].z === 0.2);
const before = response.json.occupants.map(person => person.studentNo + person.displayName).join();
response = await call(db, 'POST', '/api/class/position', {
  body:{trackerKey:tracker, sessionId, updates:[{studentId, x:0, z:0, state:'walking', source:'sim'}]},
  originHeader:false,
});
const after = (await call(db, 'GET', '/api/class/session/current')).json;
check('tracker cannot unfreeze onto someone else', response.json.rejected.length === 1 && after.occupants[0].state === 'frozen' && after.occupants[0].x === -1.2);
check('freeze does not rename or add a person', after.occupants.map(person => person.studentNo + person.displayName).join() === before && after.occupants.length === 2);

response = await call(db, 'POST', '/api/class/arrive', {body:{arriveToken:token}});
check('checking in again unfreezes in place', response.json.occupant.state !== 'frozen' && response.json.occupant.x === -1.2 && response.json.occupant.studentNo === '01');

response = await call(db, 'POST', '/api/class/position/manual', {
  body:{adminKey:admin, sessionId, studentId, x:-4.03, z:-3.07, state:'seated', force:true},
});
check('teacher can place a student back on a seat', response.status === 200 && response.json.occupant.seat === 1 && response.json.occupant.source === 'manual');

response = await call(db, 'POST', '/api/class/leave', {body:{arriveToken:token}});
response = await call(db, 'GET', '/api/class/session/current');
check('leaving removes only that student', response.json.occupants.length === 1 && response.json.occupants[0].studentNo === '02');

response = await call(db, 'POST', '/api/class/session/close', {body:{adminKey:admin, sessionId}});
check('close ends the session', response.status === 200 && response.json.session.status === 'closed');
response = await call(db, 'GET', '/api/class/session/current');
check('closed class has an empty canvas', response.json.session === null && response.json.occupants.length === 0);

response = await call(db, 'POST', '/api/class/session/open', {body:{adminKey:admin, title:'下一节'}});
const nextSession = response.json.session.id;
response = await call(db, 'POST', '/api/class/arrive', {body:{arriveToken:token}});
check('new class starts at the seat, not the previous trail', response.json.occupant.seat === 1 && response.json.occupant.x === -4.03 && response.json.occupant.source === 'checkin');
check('the old token still works', response.status === 200 && nextSession);

response = await call(db, 'POST', '/api/class/students/reset-bind', {body:{adminKey:admin, studentNo:'01'}});
response = await call(db, 'POST', '/api/class/arrive', {body:{arriveToken:token}});
check('reset binding invalidates the old token', response.status === 401);
response = await call(db, 'POST', '/api/class/bind', {body:{studentNo:'01', classCode:code}});
check('student can bind again after a teacher reset', response.status === 201 && response.json.arriveToken !== token);

if (failures.length) {
  console.error('\n' + failures.length + ' checks failed');
  process.exit(1);
}
console.log('\nclass API checks passed');
