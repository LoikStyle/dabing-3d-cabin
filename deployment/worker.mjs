import '../bot-outfit.js';

const botsPath = '/api/community/bots';
const keyPath = '/api/community/upload-key';
const verifyKeyPath = '/api/community/verify-upload-key';
const membersPath = '/api/community/members';
const minePath = '/api/community/mine';
const templateProfilePath = '/api/community/template-intro';
const identifier = /^[a-f0-9]{32}$/;
const botId = /^post-[a-f0-9]{32}$/;
const shapeOptions = new Set(['orb', 'tile', 'cloud', 'pebble', 'drop', 'badge', 'bloom', 'star']);
const pageSize = 12;
const maxBody = 18_000;
const maxName = 120;
const maxIntro = 1200;
const maxTemplateHtml = 256_000;
const emptyTemplateProfile = Object.freeze({name:'', introduction:''});
const encoder = new TextEncoder();

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJson(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json' || !request.body) {
    throw new RequestError(415, '请从小屋的上传页提交。');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBody) throw new RequestError(413, '投稿内容太长，请缩短后再提交。');
      text += decoder.decode(value, {stream:true});
    }
    const value = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, '无法读取投稿资料。');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function normalizeKey(value) {
  return typeof value === 'string' && value.length <= 256 ? value.trim() : '';
}

const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const keyDigest = async key => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(key))));

function sameDigest(first, second) {
  const left = encoder.encode(first);
  const right = encoder.encode(second);
  if (left.byteLength !== right.byteLength) return false;
  // Workers provide timingSafeEqual on subtle. The loop keeps local Node on the same check.
  if (typeof crypto.subtle.timingSafeEqual === 'function') return crypto.subtle.timingSafeEqual(left, right);
  let mismatch = 0;
  for (let index = 0; index < left.length; index++) mismatch |= left[index] ^ right[index];
  return mismatch === 0;
}

function readText(value, label, limit, {optional = false, multiline = false} = {}) {
  const text = typeof value === 'string' ? value.trim().replace(/\r\n/g, '\n') : '';
  if ((!text && !optional) || text.length > limit) {
    throw new RequestError(400, label + '需要在 1 到 ' + limit + ' 字之间。');
  }
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text) || (!multiline && /[\n\t]/.test(text))) {
    throw new RequestError(400, '请检查' + label + '里的换行和特殊字符。');
  }
  return text;
}

function readTemplate(value) {
  const text = readText(value, 'Grok 模板链接', 1000, {optional:true});
  if (!text) return '';
  try {
    const url = new URL(text);
    const match = /^\/bot\/([A-Za-z0-9_-]{16,120})\/?$/.exec(url.pathname);
    if (match && ['https://x.ai', 'https://www.x.ai'].includes(url.origin) && !url.username && !url.password) {
      return 'https://x.ai/bot/' + match[1];
    }
  } catch {}
  throw new RequestError(400, '请填写完整的 Grok Bot 分享模板链接。');
}

function plainTemplateText(html, limit, singleLine = false) {
  const entities = {amp:'&', apos:"'", quot:'"', lt:'<', gt:'>', nbsp:' ', hellip:'…'};
  const text = html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(#(?:x[0-9a-f]+|\d+)|amp|apos|quot|lt|gt|nbsp|hellip);/gi, (_, name) => {
      const key = name.toLowerCase();
      if (key[0] !== '#') return entities[key];
      const value = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      return value > 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff) ? String.fromCodePoint(value) : '';
    })
    .replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  return (singleLine ? text.replace(/\s+/g, ' ') : text)
    .trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
}

function readPublicTemplateProfile(html, url) {
  // Prefer the published card over the link preview, where the introduction may be shortened.
  const article = /<article\b[^>]*>([\s\S]*?)<\/article\s*>/i.exec(html)?.[1];
  const heading = article && /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(article)?.[1];
  const paragraph = heading && /<p\b[^>]*\bclass\s*=\s*(["'])[^"']*\bline-clamp-\d+\b[^"']*\1[^>]*>([\s\S]*?)<\/p\s*>/i.exec(article)?.[2];
  const hasTemplateLink = html.includes('grokbot://app/v1/bot-template?id=' + url.split('/').at(-1));
  if (!paragraph && !hasTemplateLink) return emptyTemplateProfile;
  let name = heading ? plainTemplateText(heading, maxName, true) : '';
  let introduction = paragraph ? plainTemplateText(paragraph, maxIntro) : '';
  if ((name && introduction) || !hasTemplateLink) return {name, introduction};

  for (const [tag] of html.matchAll(/<meta\s+(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const property = /\bproperty\s*=\s*(["'])og:(title|description)\1/i.exec(tag)?.[2]?.toLowerCase();
    if (!property) continue;
    const content = /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag)?.[2];
    if (!content) continue;
    if (!name && property === 'title') name = plainTemplateText(content, maxName, true);
    if (!introduction && property === 'description') introduction = plainTemplateText(content, maxIntro);
    if (name && introduction) break;
  }
  return {name, introduction};
}

async function lookupTemplateProfile(value) {
  const url = readTemplate(value);
  if (!url) return emptyTemplateProfile;
  try {
    const response = await fetch(url, {
      headers:{Accept:'text/html'}, redirect:'manual', signal:AbortSignal.timeout(6000),
    });
    if (!response.ok || !response.body || !response.headers.get('Content-Type')?.includes('text/html')) {
      return emptyTemplateProfile;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let remaining = maxTemplateHtml, html = '';
    try {
      while (remaining > 0) {
        const {done, value:chunk} = await reader.read();
        if (done) break;
        const part = chunk.subarray(0, remaining);
        html += decoder.decode(part, {stream:true});
        remaining -= part.length;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return readPublicTemplateProfile(html + decoder.decode(), url);
  } catch {
    return emptyTemplateProfile;
  }
}

function profileData(packet, saved) {
  const templateUrl = readTemplate(packet.templateUrl);
  const outfit = globalThis.CabinOutfit.active(packet.outfit === undefined ? saved?.outfit : packet.outfit);
  const introduction = packet.introduction === undefined ? saved?.introduction
    : readText(packet.introduction, 'BOT 使用介绍', maxIntro, {optional:true, multiline:true});
  const profile = {
    v:1,
    name:readText(packet.name, 'Bot 名称', maxName, {optional:!saved && Boolean(templateUrl)}) || 'Grok BOT',
    job:readText(packet.job, '岗位', 20),
    instructions:readText(saved ? saved.instructions : packet.instructions, '工作指令', 2400,
      {optional:Boolean(templateUrl), multiline:true}),
    shape:shapeOptions.has(packet.shape) ? packet.shape : 'orb',
    color:typeof packet.color === 'string' && /^#[a-f0-9]{6}$/i.test(packet.color) ? packet.color.toLowerCase() : '#27d875',
    ...(templateUrl ? {templateUrl} : {}),
    ...(introduction !== undefined ? {introduction} : {}),
    ...(Object.keys(outfit).length ? {outfit} : {}),
  };
  return JSON.stringify(profile);
}

function record(row) {
  return {...JSON.parse(row.data), id:row.id, createdAt:row.created_at, revision:row.revision};
}

async function listBots(db, before, memberId) {
  if (before && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before)))) {
    throw new RequestError(400, '投稿名册页码无效。');
  }
  const conditions = [], values = [];
  if (memberId === null) conditions.push('member_id IS NULL');
  else if (memberId) {
    conditions.push('member_id = ?');
    values.push(memberId);
  }
  if (before) {
    conditions.push('seq < ?');
    values.push(Number(before));
  }
  const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
  const rows = await db.prepare('SELECT * FROM community_bots' + where + ' ORDER BY seq DESC LIMIT ?')
    .bind(...values, pageSize + 1).all();
  return {
    bots:rows.results.slice(0, pageSize).map(record),
    next:rows.results.length > pageSize ? rows.results[pageSize - 1].seq : null,
  };
}

async function requireOwner(env, key) {
  const owner = normalizeKey(env.BOT_OWNER_KEY);
  const supplied = normalizeKey(key);
  if (!owner) throw new RequestError(503, '屋主密钥设置暂未启用。');
  const digest = await keyDigest(owner);
  if (!supplied || !sameDigest(await keyDigest(supplied), digest)) {
    throw new RequestError(403, '屋主密钥不正确。');
  }
  return digest;
}

async function updateUploadKey(env, payload) {
  const ownerDigest = await requireOwner(env, payload.ownerKey);
  const newKey = normalizeKey(payload.uploadKey);
  if (newKey.length < 16) throw new RequestError(400, '上传密钥需填写 16 到 256 个字符。');
  const digest = await keyDigest(newKey);
  if (sameDigest(digest, ownerDigest)) {
    throw new RequestError(400, '请为上传使用单独的密钥。');
  }
  if (await env.DB.prepare('SELECT id FROM cabin_members WHERE digest = ?').bind(digest).first('id')) {
    throw new RequestError(400, '请给共用投稿单独设置一把密钥。');
  }
  await env.DB.prepare(
    'INSERT INTO cabin_upload_key (id, digest) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET digest=excluded.digest'
  ).bind(digest).run();
}

async function requireUploadKey(db, key, personalOnly = false) {
  const supplied = normalizeKey(key);
  if (!supplied) throw new RequestError(403, '请填写屋主提供的上传密钥。');
  const digest = await keyDigest(supplied);
  const memberId = await db.prepare('SELECT id FROM cabin_members WHERE digest = ?').bind(digest).first('id');
  if (memberId) return {memberId, digest};
  const authorized = await db.prepare('SELECT digest FROM cabin_upload_key WHERE id = 1').first('digest');
  if (!authorized || !sameDigest(digest, authorized)) {
    throw new RequestError(403, '上传密钥不正确或已更换。');
  }
  if (personalOnly) throw new RequestError(403, '请用屋主发给你的个人密钥。共用密钥的投稿归属由屋主确认。');
  return {memberId:null, digest};
}

function uploadKeyCondition({memberId, digest}) {
  return memberId
    ? {sql:'EXISTS (SELECT 1 FROM cabin_members WHERE id = ? AND digest = ?)', values:[memberId, digest]}
    : {sql:'EXISTS (SELECT 1 FROM cabin_upload_key WHERE id = 1 AND digest = ?)', values:[digest]};
}

async function publishBot(env, payload) {
  const authorized = await requireUploadKey(env.DB, payload.uploadKey);
  const packet = payload.packet;
  if (payload.publish !== true || packet?.v !== 1 || typeof packet.requestId !== 'string' || !identifier.test(packet.requestId)) {
    throw new RequestError(400, '请确认 Bot 资料并提交公开投稿。');
  }
  const id = 'post-' + packet.requestId;
  const data = profileData(packet);
  const gate = uploadKeyCondition(authorized);
  // Recheck within the write so a rotated key cannot authorize a late upload.
  const insert = env.DB.prepare(
    'INSERT INTO community_bots (id, created_at, data, member_id) SELECT ?, ?, ?, ? ' +
    'WHERE ' + gate.sql + ' ON CONFLICT(id) DO NOTHING'
  ).bind(id, Date.now(), data, authorized.memberId, ...gate.values);
  const select = env.DB.prepare('SELECT * FROM community_bots WHERE id = ? AND ' + gate.sql).bind(id, ...gate.values);
  const [written, read] = await env.DB.batch([insert, select]);
  const row = read.results[0];
  if (!row) throw new RequestError(403, '上传密钥已更换，请向屋主核对。');
  if (row.member_id !== authorized.memberId || row.data !== data) {
    throw new RequestError(409, '这个投稿编号已经用过，请重新打开上传页。');
  }
  return {bot:record(row), created:written.meta.changes === 1};
}

async function editBot(db, id, payload) {
  const authorized = await requireUploadKey(db, payload.uploadKey, true);
  const {memberId} = authorized;
  const {packet, revision} = payload;
  if (packet?.v !== 1 || !Number.isSafeInteger(revision) || revision < 0) {
    throw new RequestError(400, '请重新打开要编辑的 BOT。');
  }
  const row = await db.prepare('SELECT * FROM community_bots WHERE id = ? AND member_id = ?').bind(id, memberId).first();
  if (!row) throw new RequestError(404, '请从「我的 BOT」选择要编辑的投稿。');
  const saved = JSON.parse(row.data);
  const data = profileData(packet, saved);
  const gate = uploadKeyCondition(authorized);
  const update = db.prepare('UPDATE community_bots SET data = ?, revision = revision + 1 ' +
    'WHERE id = ? AND member_id = ? AND revision = ? AND ' + gate.sql)
    .bind(data, id, memberId, revision, ...gate.values);
  const select = db.prepare('SELECT * FROM community_bots WHERE id = ? AND member_id = ? AND ' + gate.sql)
    .bind(id, memberId, ...gate.values);
  const [changed, refreshed] = await db.batch([update, select]);
  if (!refreshed.results[0]) throw new RequestError(403, '上传密钥已更换，请向屋主核对。');
  if (changed.meta.changes !== 1) throw new RequestError(409, '这位 BOT 已在其他页面更新。请重新载入后再编辑。');
  return {bot:record(refreshed.results[0])};
}

async function manageMembers(env, payload) {
  await requireOwner(env, payload.ownerKey);
  const db = env.DB;
  if (payload.action === 'list') {
    const {results:members} = await db.prepare('SELECT id, label FROM cabin_members ORDER BY label COLLATE NOCASE, id').all();
    const unassigned = await listBots(db, payload.before, null);
    return {members, ...unassigned};
  }
  if (payload.action === 'issue') {
    const label = readText(payload.label, '成员姓名或备注', 40);
    const id = crypto.randomUUID().replace(/-/g, '');
    const uploadKey = 'cabin_' + hex(crypto.getRandomValues(new Uint8Array(24)));
    const issued = await db.prepare('INSERT INTO cabin_members (id, label, digest) VALUES (?, ?, ?) ON CONFLICT(label) DO NOTHING')
      .bind(id, label, await keyDigest(uploadKey)).run();
    if (issued.meta.changes !== 1) throw new RequestError(409, '这个成员已有个人密钥，可选择重发。');
    return {member:{id, label}, uploadKey};
  }
  const memberId = payload.memberId;
  if (typeof memberId !== 'string' || !identifier.test(memberId)) throw new RequestError(400, '请选择成员。');
  if (payload.action === 'rotate') {
    const uploadKey = 'cabin_' + hex(crypto.getRandomValues(new Uint8Array(24)));
    const updated = await db.prepare('UPDATE cabin_members SET digest = ? WHERE id = ?')
      .bind(await keyDigest(uploadKey), memberId).run();
    if (updated.meta.changes !== 1) throw new RequestError(404, '请刷新页面后再选成员。');
    return {uploadKey};
  }
  if (payload.action === 'assign') {
    if (typeof payload.botId !== 'string' || !botId.test(payload.botId)) throw new RequestError(400, '请选择待绑定的 BOT。');
    const updated = await db.prepare('UPDATE community_bots SET member_id = ? WHERE id = ? AND member_id IS NULL ' +
      'AND EXISTS (SELECT 1 FROM cabin_members WHERE id = ?)').bind(memberId, payload.botId, memberId).run();
    if (updated.meta.changes !== 1) throw new RequestError(409, '请刷新列表，再选择待绑定的 BOT 和对应成员。');
    return {assigned:true};
  }
  throw new RequestError(400, '请从设置页选择密钥操作。');
}

// Classroom presence. Seat centers match classroom/assets/scene.js; do not invent a second floor plan.
const classPrefix = '/api/class';
const tableBanks = [-3.43, 0, 3.43];
const seatPlan = (() => {
  const seats = [];
  for (let row = 0; row < 7; row++) {
    const banks = row === 6 ? [tableBanks[0], tableBanks[2], tableBanks[1]] : tableBanks;
    const zDesk = -3.78 + row * 1.48;
    for (const bankX of banks) {
      for (const offset of [-0.60, 0.60]) seats.push({x: bankX + offset, z: zDesk + 0.71});
    }
  }
  return seats;
})();
const positionStates = new Set(['seated', 'walking', 'uncertain', 'frozen']);
const positionSources = new Set(['sim', 'yolo', 'manual']);
const waitingPoint = {x: 0, z: -5.4};

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function seatCenter(seat) {
  return seat >= 1 && seat <= seatPlan.length ? seatPlan[seat - 1] : null;
}

function nearestSeat(x, z) {
  let best = null;
  let bestDistance = 0.45;
  seatPlan.forEach((seat, index) => {
    const distance = Math.hypot(x - seat.x, z - seat.z);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = index + 1;
    }
  });
  return best;
}

function clampCoordinate(value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return round4(Math.min(max, Math.max(min, value)));
}

async function readClassJson(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json' || !request.body) {
    throw new RequestError(415, '请提交 JSON。');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 80_000) throw new RequestError(413, '教室资料太长。');
      text += decoder.decode(value, {stream:true});
    }
    const value = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, '无法读取教室资料。');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function matchSecret(supplied, expected) {
  const given = normalizeKey(supplied);
  const secret = normalizeKey(expected);
  if (!given || !secret) return false;
  const [left, right] = await Promise.all([keyDigest(given), keyDigest(secret)]);
  return sameDigest(left, right);
}

async function requireAdmin(env, key) {
  if (!normalizeKey(env.CLASS_ADMIN_KEY)) throw new RequestError(503, '教室管理密钥暂未启用。');
  if (!await matchSecret(key, env.CLASS_ADMIN_KEY)) throw new RequestError(401, '教室管理密钥不正确。');
}

async function requireTracker(env, key) {
  if (!normalizeKey(env.CLASS_TRACKER_KEY)) throw new RequestError(503, '跟踪密钥暂未启用。');
  if (!await matchSecret(key, env.CLASS_TRACKER_KEY)) throw new RequestError(401, '跟踪密钥不正确。');
}

async function requireClassCode(env, classCode) {
  const expected = normalizeKey(env.CLASS_CODE_HASH).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new RequestError(503, '学期口令暂未设置。');
  const supplied = typeof classCode === 'string' ? classCode.trim() : '';
  if (!supplied || supplied.length > 200) throw new RequestError(401, '学期口令不正确。');
  if (!sameDigest(await keyDigest(supplied), expected)) throw new RequestError(401, '学期口令不正确。');
}

function readStudentNo(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^[\w\u4e00-\u9fff-]{1,32}$/.test(text)) throw new RequestError(400, '学号需要 1 到 32 个字符。');
  return text;
}

function readDefaultSeat(value) {
  if (value == null || value === '') return null;
  if (!Number.isInteger(value) || value < 1 || value > 42) throw new RequestError(400, '默认座位需要是 1 到 42。');
  return value;
}

function readBotStyle(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new RequestError(400, 'Bot 外观格式不正确。');
  const style = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,24}$/.test(key)) throw new RequestError(400, 'Bot 外观格式不正确。');
    if (item == null || typeof item === 'number' || typeof item === 'boolean') style[key] = item;
    else if (typeof item === 'string' && item.length <= 80 && !/[\x00-\x1f]/.test(item)) style[key] = item;
    else throw new RequestError(400, 'Bot 外观格式不正确。');
  }
  if (Object.keys(style).length > 12) throw new RequestError(400, 'Bot 外观格式不正确。');
  return JSON.stringify(style);
}

function parseBotStyle(value) {
  if (!value) return null;
  try {
    const style = JSON.parse(value);
    return style && typeof style === 'object' && !Array.isArray(style) ? style : null;
  } catch {
    return null;
  }
}

function readCommunityBotId(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !botId.test(value)) throw new RequestError(400, '社区 Bot 编号不正确。');
  return value;
}

function studentPublic(row) {
  return {
    id: row.id,
    studentNo: row.student_no,
    displayName: row.display_name,
    defaultSeat: row.default_seat ?? null,
    bound: row.bound_at != null,
  };
}

function sessionPublic(row, brief = false) {
  if (!row) return null;
  const session = {id: row.id, title: row.title, status: row.status};
  if (!brief) {
    session.startsAt = row.starts_at;
    session.endsAt = row.ends_at ?? null;
  }
  return session;
}

function occupantPublic(row, withStyle = false) {
  const occupant = {
    studentId: row.student_id,
    studentNo: row.student_no,
    displayName: row.display_name,
    seat: row.seat ?? null,
    x: row.x,
    z: row.z,
    state: row.state,
    source: row.source,
    updatedAt: row.updated_at,
  };
  if (withStyle) {
    occupant.botStyle = parseBotStyle(row.bot_style);
    occupant.communityBotId = row.community_bot_id ?? null;
  }
  return occupant;
}

function arrivePageUrl(env) {
  const origin = String(env.CABIN_SITE_ORIGIN || 'https://ayang0097.github.io').replace(/\/$/, '');
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
  return origin + (local ? '' : '/dabing-3d-cabin') + '/classroom/arrive.html';
}

function initialPose(student) {
  const seat = seatCenter(student.default_seat);
  if (seat) return {x: round4(seat.x), z: round4(seat.z), seat: student.default_seat, state: 'seated', source: 'checkin'};
  return {x: waitingPoint.x, z: waitingPoint.z, seat: nearestSeat(waitingPoint.x, waitingPoint.z), state: 'waiting', source: 'checkin'};
}

function isConstraint(error) {
  const message = String(error?.message || error);
  return message.includes('UNIQUE') || message.includes('constraint') || message.includes('CONSTRAINT');
}

async function openSessionRow(db) {
  return db.prepare('SELECT id, title, status, starts_at, ends_at FROM class_sessions WHERE status = ?').bind('open').first();
}

function closeStatements(db, sessionId, now) {
  return [
    db.prepare("UPDATE class_checkins SET status = 'left', left_at = ? WHERE session_id = ? AND status = 'present'").bind(now, sessionId),
    db.prepare("UPDATE class_positions SET state = 'left', track_id = NULL, updated_at = ? WHERE session_id = ? AND state != 'left'").bind(now, sessionId),
    db.prepare("UPDATE class_sessions SET status = 'closed', ends_at = ? WHERE id = ? AND status = 'open'").bind(now, sessionId),
  ];
}

async function importStudents(env, payload) {
  await requireAdmin(env, payload.adminKey);
  if (!Array.isArray(payload.students) || payload.students.length > 80) throw new RequestError(400, '请提供学员名册。');
  const seen = new Set();
  const rows = payload.students.map(student => {
    const studentNo = readStudentNo(student?.studentNo);
    if (seen.has(studentNo)) throw new RequestError(400, '名册里有重复学号。');
    seen.add(studentNo);
    return {
      studentNo,
      displayName: readText(student?.displayName, '显示名', 40),
      defaultSeat: readDefaultSeat(student?.defaultSeat),
      botStyle: readBotStyle(student?.botStyle),
      communityBotId: readCommunityBotId(student?.communityBotId),
    };
  });
  const rotate = payload.rotateTokens === true;
  const now = Date.now();
  for (const student of rows) {
    await env.DB.prepare(
      'INSERT INTO class_students (id, student_no, display_name, default_seat, bot_style, community_bot_id, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(student_no) DO UPDATE SET ' +
      'display_name = excluded.display_name, default_seat = excluded.default_seat, ' +
      'bot_style = excluded.bot_style, community_bot_id = excluded.community_bot_id'
    ).bind(crypto.randomUUID(), student.studentNo, student.displayName, student.defaultSeat, student.botStyle, student.communityBotId, now).run();
    if (rotate) {
      await env.DB.prepare('UPDATE class_students SET arrive_token_hash = NULL, bound_at = NULL WHERE student_no = ?')
        .bind(student.studentNo).run();
    }
  }
  const listed = await listStudentRows(env.DB);
  const wanted = new Set(rows.map(student => student.studentNo));
  return {upserted: rows.length, students: listed.filter(student => wanted.has(student.student_no)).map(studentPublic)};
}

async function listStudentRows(db) {
  const {results} = await db.prepare(
    'SELECT id, student_no, display_name, default_seat, bound_at FROM class_students ORDER BY student_no'
  ).all();
  return results;
}

async function listStudents(env, payload) {
  await requireAdmin(env, payload.adminKey);
  return {students: (await listStudentRows(env.DB)).map(studentPublic)};
}

async function resetBind(env, payload) {
  await requireAdmin(env, payload.adminKey);
  const studentNo = readStudentNo(payload.studentNo);
  const row = await env.DB.prepare('SELECT id FROM class_students WHERE student_no = ?').bind(studentNo).first();
  if (!row) throw new RequestError(404, '名册里没有这个学号。');
  await env.DB.prepare('UPDATE class_students SET arrive_token_hash = NULL, bound_at = NULL WHERE student_no = ?')
    .bind(studentNo).run();
  return {reset: true, studentNo};
}

async function openClassSession(env, payload) {
  await requireAdmin(env, payload.adminKey);
  const title = readText(payload.title, '课程名称', 80, {optional:true}) || '本节课';
  const existing = await openSessionRow(env.DB);
  if (existing && payload.forceCloseOpen !== true) throw new RequestError(409, '已经有一节课在进行。');
  const now = Date.now();
  const id = crypto.randomUUID();
  const statements = existing ? closeStatements(env.DB, existing.id, now) : [];
  statements.push(env.DB.prepare(
    "INSERT INTO class_sessions (id, title, status, starts_at, ends_at, created_at) VALUES (?, ?, 'open', ?, NULL, ?)"
  ).bind(id, title, now, now));
  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (isConstraint(error)) throw new RequestError(409, '已经有一节课在进行。');
    throw error;
  }
  const session = await env.DB.prepare('SELECT id, title, status, starts_at, ends_at FROM class_sessions WHERE id = ?').bind(id).first();
  return {session: sessionPublic(session), statusCode: 201};
}

async function closeClassSession(env, payload) {
  await requireAdmin(env, payload.adminKey);
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
  if (!sessionId) throw new RequestError(400, '请指定要结束的课。');
  const existing = await env.DB.prepare('SELECT id, title, status, starts_at, ends_at FROM class_sessions WHERE id = ?').bind(sessionId).first();
  if (!existing) throw new RequestError(404, '没有这场课。');
  if (existing.status !== 'open') throw new RequestError(409, '这场课已经结束。');
  const now = Date.now();
  await env.DB.batch(closeStatements(env.DB, sessionId, now));
  const session = await env.DB.prepare('SELECT id, title, status, starts_at, ends_at FROM class_sessions WHERE id = ?').bind(sessionId).first();
  return {session: sessionPublic(session)};
}

async function bindStudent(env, payload) {
  await requireClassCode(env, payload.classCode);
  const studentNo = readStudentNo(payload.studentNo);
  const row = await env.DB.prepare(
    'SELECT id, student_no, display_name, default_seat, bound_at FROM class_students WHERE student_no = ?'
  ).bind(studentNo).first();
  if (!row) throw new RequestError(404, '名册里没有这个学号。');
  if (row.bound_at != null) throw new RequestError(409, '这个学号已经绑定过。若是本人换设备，请让老师重置绑定。');
  const arriveToken = hex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  const updated = await env.DB.prepare(
    'UPDATE class_students SET arrive_token_hash = ?, bound_at = ? WHERE id = ? AND arrive_token_hash IS NULL'
  ).bind(await keyDigest(arriveToken), now, row.id).run();
  if (updated.meta.changes !== 1) throw new RequestError(409, '这个学号已经绑定过。若是本人换设备，请让老师重置绑定。');
  return {
    student: studentPublic({...row, bound_at: now}),
    arriveToken,
    arriveUrl: arrivePageUrl(env),
    statusCode: 201,
  };
}

async function studentByToken(db, arriveToken) {
  if (typeof arriveToken !== 'string' || arriveToken.length < 32 || arriveToken.length > 200) return null;
  return db.prepare(
    'SELECT id, student_no, display_name, default_seat, bot_style, community_bot_id FROM class_students WHERE arrive_token_hash = ?'
  ).bind(await keyDigest(arriveToken)).first();
}

async function readPresentOccupant(db, sessionId, studentId) {
  return db.prepare(
    'SELECT s.id AS student_id, s.student_no, s.display_name, s.bot_style, s.community_bot_id, ' +
    'p.x, p.z, p.seat, p.state, p.source, p.updated_at ' +
    'FROM class_students s JOIN class_positions p ON p.student_id = s.id ' +
    'WHERE p.session_id = ? AND s.id = ?'
  ).bind(sessionId, studentId).first();
}

function poseStatement(db, sessionId, studentId, pose, now) {
  return db.prepare(
    'INSERT INTO class_positions (session_id, student_id, x, z, seat, state, source, track_id, quality, updated_at) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?) ON CONFLICT(session_id, student_id) DO UPDATE SET " +
    'x = excluded.x, z = excluded.z, seat = excluded.seat, state = excluded.state, source = excluded.source, ' +
    'track_id = NULL, quality = NULL, updated_at = excluded.updated_at'
  ).bind(sessionId, studentId, pose.x, pose.z, pose.seat, pose.state, pose.source, now);
}

async function arrive(env, payload) {
  const student = await studentByToken(env.DB, payload.arriveToken);
  if (!student) throw new RequestError(401, '报到凭证无效。请重新绑定，或让老师重置绑定。');
  const session = await openSessionRow(env.DB);
  if (!session) throw new RequestError(409, '本节课还没开始');
  const now = Date.now();
  const checkin = await env.DB.prepare(
    'SELECT id, status FROM class_checkins WHERE session_id = ? AND student_id = ?'
  ).bind(session.id, student.id).first();
  const position = await env.DB.prepare(
    'SELECT x, z, seat, state, source FROM class_positions WHERE session_id = ? AND student_id = ?'
  ).bind(session.id, student.id).first();
  const statements = [];
  if (!checkin) {
    statements.push(env.DB.prepare(
      "INSERT INTO class_checkins (id, session_id, student_id, arrived_at, status, left_at) VALUES (?, ?, ?, ?, 'present', NULL)"
    ).bind(crypto.randomUUID(), session.id, student.id, now));
  } else {
    statements.push(env.DB.prepare(
      "UPDATE class_checkins SET status = 'present', arrived_at = ?, left_at = NULL WHERE id = ?"
    ).bind(now, checkin.id));
  }
  const returned = !position || checkin?.status === 'left' || position.state === 'left';
  if (returned) {
    statements.push(poseStatement(env.DB, session.id, student.id, initialPose(student), now));
  } else if (position.state === 'frozen') {
    const seat = nearestSeat(position.x, position.z);
    statements.push(poseStatement(env.DB, session.id, student.id, {
      x: position.x, z: position.z, seat, state: seat ? 'seated' : 'waiting', source: position.source,
    }, now));
  }
  if (statements.length) await env.DB.batch(statements);
  const occupant = await readPresentOccupant(env.DB, session.id, student.id);
  return {session: sessionPublic(session, true), occupant: occupantPublic(occupant)};
}

async function leave(env, payload) {
  const student = await studentByToken(env.DB, payload.arriveToken);
  if (!student) throw new RequestError(401, '报到凭证无效。请重新绑定，或让老师重置绑定。');
  const session = await openSessionRow(env.DB);
  if (!session) throw new RequestError(409, '本节课还没开始');
  const checkin = await env.DB.prepare(
    'SELECT status FROM class_checkins WHERE session_id = ? AND student_id = ?'
  ).bind(session.id, student.id).first();
  if (!checkin) throw new RequestError(404, '你还没有报到。');
  if (checkin.status === 'present') {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("UPDATE class_checkins SET status = 'left', left_at = ? WHERE session_id = ? AND student_id = ?")
        .bind(now, session.id, student.id),
      env.DB.prepare("UPDATE class_positions SET state = 'left', track_id = NULL, updated_at = ? WHERE session_id = ? AND student_id = ?")
        .bind(now, session.id, student.id),
    ]);
  }
  return {left: true, studentNo: student.student_no};
}

async function currentClassSession(env) {
  const session = await openSessionRow(env.DB);
  if (!session) return {session: null, occupants: []};
  const {results} = await env.DB.prepare(
    'SELECT s.id AS student_id, s.student_no, s.display_name, s.bot_style, s.community_bot_id, ' +
    'p.x, p.z, p.seat, p.state, p.source, p.updated_at ' +
    'FROM class_checkins c JOIN class_students s ON s.id = c.student_id ' +
    'JOIN class_positions p ON p.session_id = c.session_id AND p.student_id = c.student_id ' +
    "WHERE c.session_id = ? AND c.status = 'present' ORDER BY s.student_no"
  ).bind(session.id).all();
  return {session: sessionPublic(session), occupants: results.map(row => occupantPublic(row, true))};
}

function readTrack(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 80 || /[\x00-\x1f]/.test(value)) return false;
  return value;
}

function decidePosition(current, update) {
  const source = update.source;
  const trackId = readTrack(update.trackId);
  if (trackId === false) return {reject: '跟踪编号无效'};
  let quality = null;
  if (update.quality != null) {
    if (typeof update.quality !== 'number' || !Number.isFinite(update.quality) || update.quality < 0 || update.quality > 1) {
      return {reject: '质量需要在 0 到 1 之间'};
    }
    quality = update.quality;
  }
  if (current?.state === 'frozen' && !(update.force === true && source === 'manual')) {
    if (update.state !== 'frozen') return {reject: '该学员已冻结，不能自动改认或解冻'};
    return {row: {x: current.x, z: current.z, seat: current.seat ?? null, state: 'frozen', source, trackId, quality}};
  }
  const x = clampCoordinate(update.x, -6.2, 6.2);
  const z = clampCoordinate(update.z, -6.3, 7.3);
  if (x == null || z == null) return {reject: '坐标需要是数字'};
  return {row: {x, z, seat: nearestSeat(x, z), state: update.state, source, trackId, quality}};
}

async function applyPositionUpdates(db, session, updates) {
  if (!Array.isArray(updates) || !updates.length || updates.length > 80) throw new RequestError(400, '请提供位置更新。');
  const rejected = [];
  const accepted = [];
  const now = Date.now();
  for (const update of updates) {
    const studentId = typeof update?.studentId === 'string' ? update.studentId : '';
    if (!studentId) {
      rejected.push({studentId: null, error: '不能写入匿名位置'});
      continue;
    }
    if (!/^[\w-]{8,64}$/.test(studentId) || !positionStates.has(update?.state) || !positionSources.has(update?.source)) {
      rejected.push({studentId, error: '位置资料不正确'});
      continue;
    }
    const present = await db.prepare(
      "SELECT student_id FROM class_checkins WHERE session_id = ? AND student_id = ? AND status = 'present'"
    ).bind(session.id, studentId).first();
    if (!present) {
      rejected.push({studentId, error: '该学员尚未报到'});
      continue;
    }
    const current = await db.prepare(
      'SELECT x, z, seat, state, source FROM class_positions WHERE session_id = ? AND student_id = ?'
    ).bind(session.id, studentId).first();
    const decision = decidePosition(current, update);
    if (decision.reject) {
      rejected.push({studentId, error: decision.reject});
      continue;
    }
    accepted.push({studentId, ...decision.row});
  }
  if (accepted.length) {
    await db.batch(accepted.map(row => db.prepare(
      'INSERT INTO class_positions (session_id, student_id, x, z, seat, state, source, track_id, quality, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, student_id) DO UPDATE SET ' +
      'x = excluded.x, z = excluded.z, seat = excluded.seat, state = excluded.state, source = excluded.source, ' +
      'track_id = excluded.track_id, quality = excluded.quality, updated_at = excluded.updated_at'
    ).bind(session.id, row.studentId, row.x, row.z, row.seat, row.state, row.source, row.trackId, row.quality, now)));
  }
  return {updated: accepted.length, rejected};
}

async function requireMatchingOpen(db, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) throw new RequestError(400, '请指定本节课。');
  const session = await openSessionRow(db);
  if (!session) throw new RequestError(409, '本节课还没开始');
  if (session.id !== sessionId) throw new RequestError(409, '这不是正在进行的课。');
  return session;
}

async function writePositions(env, payload) {
  await requireTracker(env, payload.trackerKey);
  const session = await requireMatchingOpen(env.DB, payload.sessionId);
  return applyPositionUpdates(env.DB, session, payload.updates);
}

async function manualPosition(env, payload) {
  await requireAdmin(env, payload.adminKey);
  const session = await requireMatchingOpen(env.DB, payload.sessionId);
  const result = await applyPositionUpdates(env.DB, session, [{
    studentId: payload.studentId,
    x: payload.x,
    z: payload.z,
    state: payload.state,
    source: 'manual',
    force: payload.force === true,
  }]);
  if (!result.updated) {
    const error = result.rejected[0]?.error || '没有写入位置';
    const status = error.includes('尚未报到') ? 404 : error.includes('冻结') ? 409 : 400;
    throw new RequestError(status, error);
  }
  return {occupant: occupantPublic(await readPresentOccupant(env.DB, session.id, payload.studentId), true)};
}

async function handleClass(request, env, url) {
  const origin = request.headers.get('Origin');
  const allowed = origin && origin === env.CABIN_SITE_ORIGIN;
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Origin',
  });
  if (request.method === 'GET') headers.set('Access-Control-Allow-Origin', '*');
  else if (allowed) headers.set('Access-Control-Allow-Origin', origin);
  const reply = (status, data) => new Response(JSON.stringify(data), {status, headers});
  try {
    if (request.method === 'OPTIONS') {
      if (!allowed) return new Response(null, {status: 403, headers});
      headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Content-Type');
      headers.set('Access-Control-Max-Age', '600');
      return new Response(null, {status: 204, headers});
    }
    if (request.method === 'GET' && url.pathname === classPrefix + '/session/current') {
      return reply(200, await currentClassSession(env));
    }
    if (request.method === 'POST') {
      if (origin && !allowed) throw new RequestError(403, '请从教室页面提交。');
      const payload = await readClassJson(request);
      const action = {
        [classPrefix + '/students']: importStudents,
        [classPrefix + '/students/list']: listStudents,
        [classPrefix + '/students/reset-bind']: resetBind,
        [classPrefix + '/session/open']: openClassSession,
        [classPrefix + '/session/close']: closeClassSession,
        [classPrefix + '/bind']: bindStudent,
        [classPrefix + '/arrive']: arrive,
        [classPrefix + '/leave']: leave,
        [classPrefix + '/position']: writePositions,
        [classPrefix + '/position/manual']: manualPosition,
      }[url.pathname];
      if (!action) return reply(404, {error: '没有这个教室请求。'});
      const result = await action(env, payload);
      const status = result.statusCode || 200;
      delete result.statusCode;
      return reply(status, result);
    }
    return reply(404, {error: '没有这个教室请求。'});
  } catch (error) {
    if (error instanceof RequestError) return reply(error.status, {error: error.message});
    console.error('Classroom presence request failed', error?.name);
    return reply(503, {error: '教室服务暂时连不上，请稍后再试。'});
  }
}

export default {
  async fetch(request, env) {
    const classUrl = new URL(request.url);
    if (classUrl.pathname === classPrefix || classUrl.pathname.startsWith(classPrefix + '/')) {
      return handleClass(request, env, classUrl);
    }
    const {pathname, searchParams} = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowed = origin && origin === env.CABIN_SITE_ORIGIN;
    const headers = new Headers({
      'Content-Type':'application/json; charset=utf-8',
      'Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff',
      'Vary':'Origin',
    });
    if (request.method === 'GET') headers.set('Access-Control-Allow-Origin', '*');
    else if (allowed) headers.set('Access-Control-Allow-Origin', origin);
    const reply = (status, data) => new Response(JSON.stringify(data), {status, headers});
    try {
      const id = pathname.startsWith(botsPath + '/') ? pathname.slice(botsPath.length + 1) : '';
      const isPostRoute = [botsPath, keyPath, verifyKeyPath, membersPath, minePath, templateProfilePath].includes(pathname);
      const isBot = botId.test(id);
      if (request.method === 'OPTIONS' && (isPostRoute || isBot) && allowed) {
        headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
        headers.set('Access-Control-Allow-Headers', 'Content-Type');
        headers.set('Access-Control-Max-Age', '600');
        return new Response(null, {status:204, headers});
      }
      if ((request.method === 'POST' && isPostRoute) || (request.method === 'PATCH' && isBot)) {
        if (origin && !allowed) throw new RequestError(403, '请从小屋的上传页提交。');
        const payload = await readJson(request);
        if (pathname === templateProfilePath) {
          return reply(200, await lookupTemplateProfile(payload.templateUrl));
        }
        if (request.method === 'PATCH') return reply(200, await editBot(env.DB, id, payload));
        if (pathname === membersPath) return reply(200, await manageMembers(env, payload));
        if (pathname === minePath) {
          const {memberId} = await requireUploadKey(env.DB, payload.uploadKey, true);
          return reply(200, await listBots(env.DB, payload.before, memberId));
        }
        if (pathname === keyPath) {
          await updateUploadKey(env, payload);
          return reply(200, {updated:true});
        }
        if (pathname === verifyKeyPath) {
          const {memberId} = await requireUploadKey(env.DB, payload.uploadKey);
          return reply(200, {valid:true, personal:Boolean(memberId)});
        }
        const result = await publishBot(env, payload);
        return reply(result.created ? 201 : 200, result);
      }
      if (request.method === 'GET') {
        if (pathname === botsPath) return reply(200, await listBots(env.DB, searchParams.get('before')));
        if (isBot) {
          const row = await env.DB.prepare('SELECT * FROM community_bots WHERE id = ?').bind(id).first();
          if (row) return reply(200, {bot:record(row)});
        }
      }
      return reply(404, {error:'小屋里没有这个请求。'});
    } catch (error) {
      if (error instanceof RequestError) return reply(error.status, {error:error.message});
      console.error('Cabin BOT API request failed', error?.name);
      return reply(503, {error:'小屋的投稿服务暂时连不上，请稍后再试。'});
    }
  },
};
