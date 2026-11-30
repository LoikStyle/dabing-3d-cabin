(() => {
  const room = window.BotRoomScene;
  const plan = room.seatPlan;
  const seatMap = document.getElementById('seat-map');
  const labels = plan.seats.map(info => {
    const label = document.createElement('span');
    label.className = 'seat seat-' + info.role;
    label.dataset.seat = String(info.seat);
    label.dataset.role = info.role;
    label.dataset.group = String(info.group);
    label.setAttribute('role', 'listitem');
    if (info.role === 'student') {
      label.textContent = info.studentNo || '··';
      label.title = info.groupLabel + ' · ' + (info.studentNo ? info.studentNo + ' ' + info.name : '未录入');
      label.setAttribute('aria-label', label.title);
    } else if (info.role === 'assistant') {
      label.textContent = '助教';
      label.title = info.groupLabel + ' · 助教';
      label.setAttribute('aria-label', label.title);
    } else {
      label.textContent = '🐕';
      label.title = info.groupLabel + ' · 导盲犬位';
      label.setAttribute('aria-label', label.title);
    }
    seatMap.append(label);
    return label;
  });
  // One small tag per group, above its front pair of seats.
  const groupTags = new Map();
  for (const info of plan.seats) {
    if (groupTags.has(info.group)) continue;
    const tag = document.createElement('span');
    tag.className = 'group-tag';
    tag.textContent = info.groupLabel;
    tag.setAttribute('aria-hidden', 'true');
    seatMap.append(tag);
    groupTags.set(info.group, {tag, pts: new Map()});
  }
  const place = (seat, x, y) => {
    const label = labels[seat - 1];
    if (!label) return;
    label.style.left = x.toFixed(3) + '%';
    label.style.top = y.toFixed(3) + '%';
    const info = plan.seats[seat - 1];
    const g = groupTags.get(info.group);
    g.pts.set(seat, {x, y});
    if (g.pts.size === 4) {
      const pts = [...g.pts.values()];
      const gx = pts.reduce((a, p) => a + p.x, 0) / 4;
      const gy = Math.min(...pts.map(p => p.y));
      g.tag.style.left = gx.toFixed(3) + '%';
      g.tag.style.top = (gy - 3.2).toFixed(3) + '%';
    }
  };
  room.makeClassroom(document.getElementById('room'), place);
  document.body.classList.add('ble-live');
  const script = document.createElement('script');
  script.src = 'assets/mac-live.js';
  document.body.append(script);
})();
