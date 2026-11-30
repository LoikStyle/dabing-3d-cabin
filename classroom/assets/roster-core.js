// Shared by the big screen (browser) and mac-client/server.mjs (Node).
// Turns classroom/roster.json into seat coordinates, roles and 学号.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QiemanRosterCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const HALF_WIDTH = 7.45;
  const COLUMN_X = [-4.33, 0, 4.33];
  const FIRST_DESK_Z = -3.78, DESK_PITCH = 1.36, GROUP_GAP = 0.46, CHAIR_OFFSET = 0.71, SEAT_SPACING = 0.66;
  const GROUP_PITCH = DESK_PITCH * 2 + GROUP_GAP;
  const GUIDE_DOG = /导盲犬/;
  const pad = n => String(n).padStart(2, '0');

  function columnX(col) {
    const c = Number(col) || 0;
    const lo = Math.max(0, Math.min(2, Math.floor(c))), hi = Math.max(0, Math.min(2, Math.ceil(c)));
    return COLUMN_X[lo] + (COLUMN_X[hi] - COLUMN_X[lo]) * (c - Math.floor(c));
  }

  function buildSeatPlan(data) {
    const groups = (data && Array.isArray(data.groups) ? data.groups : []).slice().sort((a, b) => a.group - b.group);
    const assistants = new Set((data && data.assistants || []).map(s => String(s).trim()).filter(Boolean));
    const fixedNumbers = (data && data.studentNumbers) || {};
    const seats = [], tables = [];
    let maxZ = 0;
    const rowBack = new Map();
    for (const g of groups) {
      const baseZ = FIRST_DESK_Z + (Number(g.row) || 0) * GROUP_PITCH;
      const names = Array.isArray(g.seats) ? g.seats : [];
      // Default group = 2x2 (two desks, one behind the other). layout:"row" = one row of desks, one per entry in cols.
      const single = g.layout === 'row';
      const desks = single
        ? (Array.isArray(g.cols) ? g.cols : [g.col]).map(c => ({x: columnX(c), z: baseZ}))
        : [0, 1].map(k => ({x: Number.isFinite(g.x) ? g.x : columnX(g.col), z: baseZ + k * DESK_PITCH}));
      const labels = single ? names.map((_, i) => '第' + (i + 1) + '位') : ['前左', '前右', '后左', '后右'];
      desks.forEach((desk, k) => {
        tables.push({x: desk.x, z: desk.z, group: g.group});
        for (let side = 0; side < 2; side++) {
          const pos = k * 2 + side + 1;
          const name = String(names[pos - 1] || '').trim();
          const role = GUIDE_DOG.test(name) ? 'guide_dog' : (assistants.has(name) || /^助教/.test(name)) ? 'assistant' : 'student';
          const z = desk.z + CHAIR_OFFSET;
          maxZ = Math.max(maxZ, z);
          rowBack.set(Number(g.row) || 0, Math.max(rowBack.get(Number(g.row) || 0) ?? -Infinity, desk.z));
          seats.push({
            seat: seats.length + 1, seatId: pad(seats.length + 1),
            group: g.group, groupLabel: g.label || (g.group + '组'), pos,
            posLabel: labels[pos - 1] || ('第' + pos + '位'),
            name, role, studentNo: '',
            x: desk.x + (side ? SEAT_SPACING : -SEAT_SPACING), z
          });
        }
      });
    }
    // 学号: explicit studentNumbers win; the rest are numbered by group order, then seat order.
    const used = new Set(Object.values(fixedNumbers).map(String));
    let next = 1;
    for (const s of seats) {
      if (s.role !== 'student' || !s.name) continue;
      if (fixedNumbers[s.name]) { s.studentNo = String(fixedNumbers[s.name]); continue; }
      while (used.has(pad(next))) next++;
      s.studentNo = pad(next); used.add(s.studentNo); next++;
    }
    const studentSeats = seats.filter(s => s.role === 'student');
    const aisleZ = [-4.45];
    for (const r of [...rowBack.keys()].sort((a, b) => a - b)) aisleZ.push(rowBack.get(r) + 1.2);
    return {
      seats, tables,
      students: studentSeats.filter(s => s.name),
      studentSeatCount: studentSeats.length,
      halfWidth: HALF_WIDTH,
      rear: Math.max(7.15, maxZ + 1.0),
      aisleX: [-6.53, (COLUMN_X[0] + COLUMN_X[1]) / 2, (COLUMN_X[1] + COLUMN_X[2]) / 2, 6.53],
      aisleZ
    };
  }
  return {buildSeatPlan};
});
