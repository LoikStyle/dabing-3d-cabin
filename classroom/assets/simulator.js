(() => {
  const presence = window.CabinClassroomPresence;
  const room = window.BotRoomScene;
  const panel = document.getElementById('sim-panel');
  const keyName = 'qieman.trackerKey';
  if (!presence || !room || !panel) return;

  let selectedId = '';
  let playing = false;
  let message = '';

  panel.innerHTML = `
    <h2>位置模拟器</h2>
    <label>跟踪密钥<input id="sim-key" type="password" autocomplete="off" spellcheck="false"></label>
    <p id="sim-session"></p>
    <div id="sim-roster" role="listbox" aria-label="已报到学员"></div>
    <div class="sim-actions">
      <button type="button" id="sim-uncertain" class="quiet">标为不确定</button>
      <button type="button" id="sim-frozen" class="quiet">冻结</button>
      <button type="button" id="sim-play" class="quiet">播放示例子轨迹</button>
    </div>
    <p class="sim-help">选中一名已报到学员，点座位让其坐下，点地面让其走到那里。跟丢只会停在原地，不会把名字安到旁边的人身上。</p>
    <p id="sim-message" role="status"></p>
  `;

  const keyInput = panel.querySelector('#sim-key');
  const saved = sessionStorage.getItem(keyName);
  if (saved) keyInput.value = saved;
  keyInput.addEventListener('change', () => {
    const value = keyInput.value.trim();
    if (value) sessionStorage.setItem(keyName, value);
    else sessionStorage.removeItem(keyName);
  });

  function endpoint() {
    return String(window.CabinPublication?.classEndpoint || '').replace(/\/$/, '');
  }

  function setMessage(text) {
    message = text || '';
    panel.querySelector('#sim-message').textContent = message;
  }

  function selectedPerson(snapshot) {
    return snapshot.occupants.find(person => person.studentId === selectedId) || null;
  }

  function render(snapshot) {
    const session = snapshot.session;
    panel.querySelector('#sim-session').textContent = session
      ? '当前场次：' + (session.title || '本节课')
      : '当前没有进行中的课';
    const roster = panel.querySelector('#sim-roster');
    roster.replaceChildren(...snapshot.occupants.map(person => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'quiet';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', person.studentId === selectedId ? 'true' : 'false');
      const mark = person.state === 'uncertain' ? ' 不确定' : person.state === 'frozen' ? ' 已冻结' : '';
      button.textContent = person.studentNo + ' ' + person.displayName + mark;
      button.addEventListener('click', () => {
        selectedId = person.studentId;
        render(presence.getSnapshot());
      });
      return button;
    }));
    if (!snapshot.occupants.length) {
      const empty = document.createElement('p');
      empty.textContent = '还没有人报到';
      roster.append(empty);
    }
    if (selectedId && !snapshot.occupants.some(person => person.studentId === selectedId)) selectedId = '';
  }

  async function postUpdates(updates) {
    const trackerKey = (sessionStorage.getItem(keyName) || keyInput.value).trim();
    if (trackerKey) sessionStorage.setItem(keyName, trackerKey);
    const snapshot = presence.getSnapshot();
    if (!trackerKey) {
      setMessage('请先填写跟踪密钥');
      return false;
    }
    if (!snapshot.session?.id) {
      setMessage('本节课还没开始');
      return false;
    }
    if (!endpoint()) {
      setMessage('教室接口还没有配置');
      return false;
    }
    const response = await fetch(endpoint() + '/position', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({trackerKey, sessionId:snapshot.session.id, updates}),
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      setMessage('跟踪密钥不正确');
      return false;
    }
    if (!response.ok) {
      setMessage(data.error || '位置没有写入');
      return false;
    }
    if (data.rejected?.length) {
      setMessage(data.rejected.map(item => item.error).filter(Boolean).join('；') || '有位置被拒绝');
      return false;
    }
    setMessage('');
    return true;
  }

  function nearestSeat(x, z) {
    let best = null;
    let bestDistance = 0.45;
    room.seatPositions.forEach((seat, index) => {
      const distance = Math.hypot(x - seat.x, z - seat.z);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = index + 1;
      }
    });
    return best;
  }

  function moveSelected(pose) {
    const person = selectedPerson(presence.getSnapshot());
    if (!person) {
      setMessage('先在名单里选一位已报到学员');
      return;
    }
    presence.preview(person.studentId, pose);
    postUpdates([{studentId:person.studentId, x:pose.x, z:pose.z, state:pose.state, source:'sim'}]);
  }

  document.getElementById('seat-map').addEventListener('click', event => {
    const seatEl = event.target.closest('.seat');
    if (!seatEl) return;
    const seat = Number(seatEl.dataset.seat);
    const pos = room.seatPositions[seat - 1];
    if (!pos) return;
    moveSelected({x:pos.x, z:pos.z, seat, state:'seated'});
  });

  document.getElementById('room').addEventListener('click', event => {
    const point = room.pickFloor(event.clientX, event.clientY);
    if (!point) return;
    moveSelected({x:point.x, z:point.z, seat:null, state:'walking'});
  });

  function mark(state) {
    const person = selectedPerson(presence.getSnapshot());
    if (!person) {
      setMessage('先在名单里选一位已报到学员');
      return;
    }
    const pose = room.getOccupantPose(person.studentId) || person;
    moveSelected({x:pose.x, z:pose.z, seat:null, state});
  }

  panel.querySelector('#sim-uncertain').addEventListener('click', () => mark('uncertain'));
  panel.querySelector('#sim-frozen').addEventListener('click', () => mark('frozen'));

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  panel.querySelector('#sim-play').addEventListener('click', async () => {
    if (playing) return;
    const snapshot = presence.getSnapshot();
    if (!snapshot.occupants.length) {
      setMessage('需要至少一位已报到学员');
      return;
    }
    playing = true;
    panel.querySelector('#sim-play').disabled = true;
    try {
      const walk = await fetch('fixtures/sim-walk.json', {cache:'no-store'}).then(response => {
        if (!response.ok) throw new Error('missing');
        return response.json();
      });
      const numbers = [...new Set(walk.steps.map(step => step.studentNo))];
      const present = new Set(snapshot.occupants.map(person => person.studentNo));
      const assigned = new Map();
      for (const number of numbers) {
        if (present.has(number)) assigned.set(number, number);
      }
      const pool = snapshot.occupants.filter(person => ![...assigned.values()].includes(person.studentNo));
      let cursor = 0;
      for (const number of numbers) {
        if (!assigned.has(number) && pool[cursor]) assigned.set(number, pool[cursor++].studentNo);
      }
      if ([...assigned.values()].some((number, index, list) => list.indexOf(number) !== index) || !assigned.size) {
        setMessage('示例子轨迹对不上已报到学员');
        return;
      }
      const byStudent = new Map(snapshot.occupants.map(person => [person.studentNo, person]));
      const steps = walk.steps.map(step => {
        const studentNo = assigned.get(step.studentNo);
        const person = studentNo && byStudent.get(studentNo);
        return person ? {...step, studentId:person.studentId, studentNo} : null;
      }).filter(Boolean);
      if ([...assigned.entries()].some(([from, to]) => from !== to)) {
        setMessage('示例子轨迹已对应当前已报到学员');
      }
      const times = [...new Set(steps.map(step => step.t))].sort((a, b) => a - b);
      let previous = 0;
      for (const time of times) {
        await sleep(Math.max(0, time - previous));
        previous = time;
        const batch = steps.filter(step => step.t === time);
        for (const step of batch) {
          const seat = step.state === 'seated' ? nearestSeat(step.x, step.z) : null;
          presence.preview(step.studentId, {x:step.x, z:step.z, seat, state:step.state});
        }
        const ok = await postUpdates(batch.map(step => ({
          studentId:step.studentId, x:step.x, z:step.z, state:step.state, source:'sim',
        })));
        if (!ok) return;
      }
      setMessage('示例子轨迹播放完了');
    } catch {
      setMessage('读不到示例子轨迹');
    } finally {
      playing = false;
      panel.querySelector('#sim-play').disabled = false;
    }
  });

  presence.subscribe(render);
})();
