import { DurableObject } from 'cloudflare:workers';

const MAC_TIMEOUT_MS = 55000;
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

function normCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}

export class ClassroomPresence extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.macSeats = new Map();
    this.boundDevices = new Map();
    this.lastEvent = null;
    this.loaded = false;
  }

  getCodeMap() {
    if (!this._codeMap) {
      try {
        this._codeMap = JSON.parse(this.env.DEVICE_CODES_JSON || '{}');
      } catch {
        this._codeMap = {};
      }
    }
    return this._codeMap;
  }

  async ensureLoaded() {
    if (this.loaded) return;
    const saved = await this.ctx.storage.get('boundDevices');
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) this.boundDevices.set(k, String(v));
    }
    this.loaded = true;
  }

  async saveBoundDevices() {
    await this.ctx.storage.put('boundDevices', Object.fromEntries(this.boundDevices));
  }

  pruneExpired(now = Date.now()) {
    let expired = 0;
    for (const [seat, info] of this.macSeats) {
      if (now - info.lastSeen > MAC_TIMEOUT_MS) {
        this.macSeats.delete(seat);
        expired++;
      }
    }
    return expired;
  }

  buildPayload(eventText = null) {
    const now = Date.now();
    this.pruneExpired(now);
    if (eventText) this.lastEvent = { at: now, text: eventText };
    const roster = [...this.macSeats.values()]
      .map((info) => ({
        seat: info.seat,
        studentNo: info.studentNo,
        group: info.group,
        name: info.name,
        status: info.status,
        focusSeconds: info.focusSeconds || 0,
        lastSeen: info.lastSeen,
      }))
      .sort((a, b) => a.studentNo.localeCompare(b.studentNo));
    const codeMap = this.getCodeMap();
    const studentCount = Object.keys(codeMap).length || 38;
    return {
      ok: true,
      type: 'mac-presence',
      at: now,
      onlineCount: roster.length,
      focusedCount: roster.filter((r) => r.status === 'focused').length,
      studentCount,
      roster,
      lastEvent: this.lastEvent,
    };
  }

  broadcast(eventText = null) {
    const payload = this.buildPayload(eventText);
    const raw = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(raw);
      } catch {}
    }
    return payload;
  }

  async scheduleCleanupAlarm() {
    if (this.macSeats.size > 0) {
      await this.ctx.storage.setAlarm(Date.now() + 20000);
    }
  }

  async alarm() {
    const expired = this.pruneExpired(Date.now());
    if (expired > 0) {
      this.broadcast(`检测到 ${expired} 台 Mac 超时离场`);
    }
    await this.scheduleCleanupAlarm();
  }

  async webSocketMessage(ws, message) {
    if (message === 'ping') {
      try { ws.send('pong'); } catch {}
    }
  }

  async webSocketClose() {}

  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    await this.ensureLoaded();
    const url = new URL(request.url);
    const codeMap = this.getCodeMap();

    if (request.method === 'GET' && url.pathname === '/health') {
      const p = this.buildPayload();
      return jsonResponse({
        ok: true,
        onlineMacs: p.onlineCount,
        focusedMacs: p.focusedCount,
        students: p.studentCount,
      });
    }

    if (request.method === 'GET' && url.pathname === '/api/mac/roster') {
      return jsonResponse(this.buildPayload());
    }

    if (request.method === 'GET' && url.pathname === '/api/mac/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426, headers: CORS_HEADERS });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify(this.buildPayload()));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === 'POST' && url.pathname === '/api/mac/activate') {
      let body = {};
      try { body = await request.json(); } catch { return jsonResponse({ ok: false, error: 'bad_json' }, 400); }
      const code = normCode(body.code);
      const student = codeMap[code];
      if (!student) {
        return jsonResponse({ ok: false, error: 'invalid_code' }, 401);
      }
      const devId = String(body.deviceId || '').trim().slice(0, 64);
      if (!devId) {
        return jsonResponse({ ok: false, error: 'missing_device_id' }, 400);
      }

      const prevDev = this.boundDevices.get(student.studentNo);
      const replaced = Boolean(prevDev && prevDev !== devId);
      for (const [sNo, dId] of this.boundDevices) {
        if (sNo !== student.studentNo && dId === devId) this.boundDevices.delete(sNo);
      }
      for (const [k, v] of this.macSeats) {
        if (k !== student.seat && v.deviceId === devId) this.macSeats.delete(k);
      }
      this.boundDevices.set(student.studentNo, devId);
      await this.saveBoundDevices();

      this.macSeats.set(student.seat, {
        seat: student.seat,
        studentNo: student.studentNo,
        group: student.group,
        name: student.name,
        status: 'online',
        deviceId: devId,
        focusSeconds: 0,
        lastSeen: Date.now(),
      });
      await this.scheduleCleanupAlarm();
      const eventText = replaced
        ? `${student.studentNo} ${student.name} 已在新设备上线`
        : `${student.studentNo} ${student.name} 开盖入座`;
      const payload = this.broadcast(eventText);
      return jsonResponse({
        ok: true,
        replaced,
        studentNo: student.studentNo,
        name: student.name,
        group: student.group,
        seat: student.seat,
        onlineCount: payload.onlineCount,
      });
    }

    if (request.method === 'POST' && url.pathname === '/api/mac/heartbeat') {
      let body = {};
      try { body = await request.json(); } catch { return jsonResponse({ ok: false, error: 'bad_json' }, 400); }
      const code = normCode(body.code);
      const student = codeMap[code];
      if (!student) {
        return jsonResponse({ ok: false, error: 'invalid_code' }, 401);
      }
      const devId = String(body.deviceId || '').trim().slice(0, 64);
      if (!devId) {
        return jsonResponse({ ok: false, error: 'missing_device_id' }, 400);
      }

      const bound = this.boundDevices.get(student.studentNo);
      if (bound && bound !== devId) {
        return jsonResponse({ ok: false, error: 'replaced_by_new_device' }, 409);
      }
      if (!bound) {
        this.boundDevices.set(student.studentNo, devId);
        await this.saveBoundDevices();
      }

      const status = body.status === 'focused' ? 'focused' : 'online';
      const focusSec = Number(body.focusSeconds) || 0;
      const tierOf = (st, sec) => st !== 'focused' ? 0 : (sec >= 1800 ? 3 : sec >= 900 ? 2 : 1);
      const prev = this.macSeats.get(student.seat);
      const prevTier = prev ? tierOf(prev.status, prev.focusSeconds || 0) : 0;
      const nextTier = tierOf(status, focusSec);
      this.macSeats.set(student.seat, {
        seat: student.seat,
        studentNo: student.studentNo,
        group: student.group,
        name: student.name,
        status,
        deviceId: devId,
        focusSeconds: focusSec,
        lastSeen: Date.now(),
      });
      await this.scheduleCleanupAlarm();

      const changed = !prev || prev.status !== status || prev.deviceId !== devId || prevTier !== nextTier;
      let onlineCount = this.macSeats.size;
      if (changed) {
        const eventText = !prev
          ? `${student.studentNo} ${student.name} 开盖入座`
          : nextTier > prevTier
            ? (nextTier === 3 ? `👑 ${student.studentNo} ${student.name} 触发至尊神光（30m+）`
              : nextTier === 2 ? `🔥 ${student.studentNo} ${student.name} 晋级狂热专注（15m+）`
              : `⚡ ${student.studentNo} ${student.name} 进入专注状态（5m+）`)
            : `${student.studentNo} ${student.name} 在线`;
        onlineCount = this.broadcast(eventText).onlineCount;
      }
      return jsonResponse({
        ok: true,
        seat: student.seat,
        studentNo: student.studentNo,
        name: student.name,
        group: student.group,
        status,
        onlineCount,
      });
    }

    if (request.method === 'POST' && url.pathname === '/api/mac/offline') {
      let body = {};
      try { body = await request.json(); } catch { return jsonResponse({ ok: false, error: 'bad_json' }, 400); }
      const code = normCode(body.code);
      const student = codeMap[code];
      const devId = String(body.deviceId || '').trim().slice(0, 64);
      if (!student) {
        return jsonResponse({ ok: false, error: 'invalid_code' }, 401);
      }
      const bound = this.boundDevices.get(student.studentNo);
      if (bound && devId && bound !== devId) {
        return jsonResponse({ ok: true, ignored: true, onlineCount: this.macSeats.size });
      }
      const existing = this.macSeats.get(student.seat);
      if (existing) {
        this.macSeats.delete(student.seat);
        this.broadcast(`${student.studentNo} ${student.name} 合盖离场`);
      }
      return jsonResponse({ ok: true, removed: existing ? student.seat : null, onlineCount: this.macSeats.size });
    }

    return jsonResponse({ ok: false, error: 'not_found' }, 404);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const id = env.CLASSROOM_ROOM.idFromName('qieman-main');
    const stub = env.CLASSROOM_ROOM.get(id);
    return stub.fetch(request);
  },
};
