(() => {
  const holds = new Map();
  const listeners = new Set();
  const communityStyles = new Map();
  let snapshot = {session:null, occupants:[]};

  const trim = value => String(value || '').replace(/\/$/, '');
  const endpoint = () => trim(window.CabinPublication?.classEndpoint);
  const botsEndpoint = () => trim(window.CabinPublication?.botsEndpoint);
  const suffix = state => state === 'uncertain' ? ' 不确定' : state === 'frozen' ? ' 已冻结' : '';

  function notice(text) {
    const node = document.getElementById('presence-notice');
    if (node) node.textContent = text || '';
  }

  function styled(occupant) {
    const community = occupant.communityBotId && communityStyles.get(occupant.communityBotId);
    if (!community?.shape) return occupant;
    return {
      ...occupant,
      botStyle:{...(occupant.botStyle || {}), shape:community.shape, body:community.body || occupant.botStyle?.body},
    };
  }

  function applyHolds(occupants) {
    return occupants.map(occupant => {
      const hold = holds.get(occupant.studentId);
      if (!hold) return occupant;
      const close = Math.hypot((occupant.x ?? 0) - hold.x, (occupant.z ?? 0) - hold.z) < .05 && occupant.state === hold.state;
      if (close || performance.now() - hold.at > 4000) {
        holds.delete(occupant.studentId);
        return occupant;
      }
      return {...occupant, x:hold.x, z:hold.z, state:hold.state, seat:hold.seat};
    });
  }

  function view() {
    return {session:snapshot.session, occupants:applyHolds(snapshot.occupants).map(styled)};
  }

  function paintSeats(occupants) {
    document.querySelectorAll('#seat-map .seat').forEach(label => {
      const seat = Number(label.dataset.seat);
      const person = occupants.find(occupant => occupant.seat === seat && occupant.state === 'seated');
      const number = String(seat).padStart(2, '0');
      if (person) {
        label.textContent = number + ' ' + (person.displayName || person.studentNo);
        label.dataset.state = 'present';
        label.setAttribute('aria-label', number + ' 号座位，' + person.displayName);
      } else {
        label.textContent = number;
        delete label.dataset.state;
        label.setAttribute('aria-label', number + ' 号座位');
      }
    });
  }

  function paint() {
    const current = view();
    window.BotRoomScene?.setOccupants?.(current.occupants);
    const title = document.getElementById('session-title');
    const count = document.getElementById('present-count');
    const list = document.getElementById('present-list');
    const status = document.getElementById('lesson-status');
    if (title) title.textContent = current.session ? (current.session.title || '本节课') : '还没有开课';
    if (count) count.textContent = '本节已到 ' + current.occupants.length + ' 人';
    if (status) status.dataset.mode = current.session ? 'live' : 'demo';
    if (list) {
      list.replaceChildren(...current.occupants.map(person => {
        const item = document.createElement('li');
        item.dataset.state = person.state || '';
        item.textContent = person.studentNo + ' ' + person.displayName + suffix(person.state);
        return item;
      }));
    }
    paintSeats(current.occupants);
    for (const listener of listeners) listener(current);
  }

  async function enrich(occupants) {
    const base = botsEndpoint();
    if (!base) return;
    const missing = [...new Set(occupants.map(occupant => occupant.communityBotId).filter(id => id && !communityStyles.has(id)))];
    if (!missing.length) return;
    await Promise.all(missing.map(async id => {
      try {
        const response = await fetch(base + '/' + id, {cache:'no-store'});
        const data = response.ok ? await response.json() : null;
        communityStyles.set(id, data?.bot?.shape ? {shape:data.bot.shape, body:data.bot.color || ''} : null);
      } catch {
        communityStyles.set(id, null);
      }
    }));
    paint();
  }

  async function poll() {
    const base = endpoint();
    if (!base) {
      notice('教室接口还没有配置');
      paint();
      return;
    }
    try {
      const response = await fetch(base + '/session/current', {cache:'no-store'});
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json();
      snapshot = {session:data.session || null, occupants:Array.isArray(data.occupants) ? data.occupants : []};
      notice('');
      paint();
      enrich(snapshot.occupants);
    } catch {
      notice('在场名单暂时连不上');
      paint();
    }
  }

  function start() {
    poll();
    window.setInterval(() => {
      if (document.visibilityState === 'visible') poll();
    }, 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') poll();
    });
  }

  window.CabinClassroomPresence = {
    start,
    getSnapshot: view,
    preview(studentId, pose) {
      holds.set(studentId, {...pose, at:performance.now()});
      paint();
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(view());
      return () => listeners.delete(listener);
    },
  };
})();
