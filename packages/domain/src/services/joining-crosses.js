/**
 * Where to add struct_arg_cross_01s so that a station's modules are joined, with no module moved.
 *
 * The cross is a 400 m cube that connects on all six faces. The added ones stand on one grid of such
 * cubes: of the grids that meet the connection points of the most of the station's separate parts, the
 * one that joins the most of them, and then with the fewest crosses. From the biggest part on, the nearest other part is joined each time by the shortest
 * chain of crosses, from connection point to connection point, clear of every module and docking lane.
 * A part that is not on the grid gets the chain up to it, less than a cross away.
 */
const CELL = 400, HALF = CELL / 2, NEAR = 10;
/** How far models may reach into each other: their hulls stand out a little past their connection points. */
const SLACK = 8;
const AXES = ['x', 'y', 'z'];
const mod = (v) => ((v % CELL) + CELL) % CELL;
/** How far apart two places on the 400 m grid are, along one axis. */
const off = (a, b) => { const d = mod(a - b); return Math.min(d, CELL - d); };

/**
 * @param {Array<{ key: *, box: { min, max }, snaps: Array<{ position, normal }>, lanes?: Array<{ min, max }> }>} modules
 *   as they stand, all in the same axes: each one's box, connection points, and docking lanes
 * @param {{ min, max }} room what the crosses must stay inside
 * @returns {{ places: Array<{ x, y, z }>, parts: number, near: number, apart: number }} the middles of the
 *   crosses to add; how many separate parts there were; how many of them are only met less than a
 *   cross away; and how many no chain could reach
 */
export function placeJoiningCrosses(modules, room) {
  const none = { places: [], parts: Math.min(1, modules.length), near: 0, apart: 0 };
  if (modules.length < 2) return none;
  const snapsOf = modules.map(m => {
    const list = (m.snaps || []).map(s => {
      const axis = AXES.reduce((a, k) => (Math.abs(s.normal[k]) > Math.abs(s.normal[a]) ? k : a), 'x');
      return { p: s.position, axis, sign: Math.sign(s.normal[axis]) || 1, straight: Math.abs(s.normal[axis]) > 0.99, n: s.normal };
    });
    if (list.length) return list;
    // (one without known connection points: the middle of each side)
    const c = Object.fromEntries(AXES.map(k => [k, (m.box.min[k] + m.box.max[k]) / 2]));
    return AXES.flatMap(axis => [-1, 1].map(sign => ({ p: { ...c, [axis]: sign > 0 ? m.box.max[axis] : m.box.min[axis] }, axis, sign, straight: false, n: { x: 0, y: 0, z: 0, [axis]: sign } })));
  });

  // The parts: modules whose connection points meet are joined already
  const parent = modules.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const at = new Map(), bucket = (p, d = [0, 0, 0]) => AXES.map((k, i) => Math.floor(p[k] / 50) + d[i]).join();
  snapsOf.forEach((list, i) => { if (modules[i].snaps?.length) for (const s of list) { const k = bucket(s.p); if (!at.has(k)) at.set(k, []); at.get(k).push([i, s]); } });
  const around = [-1, 0, 1].flatMap(x => [-1, 0, 1].flatMap(y => [-1, 0, 1].map(z => [x, y, z])));
  for (const list of at.values()) for (const [i, s] of list) for (const d of around) for (const [j, t] of at.get(bucket(s.p, d)) || []) {
    if (i < j && Math.hypot(s.p.x - t.p.x, s.p.y - t.p.y, s.p.z - t.p.z) < NEAR && s.n.x * t.n.x + s.n.y * t.n.y + s.n.z * t.n.z < -0.9) parent[find(i)] = find(j);
  }
  const parts = new Map();
  modules.forEach((_, i) => { const r = find(i); if (!parts.has(r)) parts.set(r, []); parts.get(r).push(i); });
  if (parts.size < 2) return none;

  // The grid: where a cross on a connection point would stand, as most parts have it
  const crossAt = (s) => ({ ...s.p, [s.axis]: s.p[s.axis] + s.sign * HALF });
  const votes = new Map();
  for (const [r, of] of parts) for (const i of of) for (const s of snapsOf[i]) if (s.straight) {
    const c = crossAt(s), k = AXES.map(a => Math.round(mod(c[a]) / NEAR) % (CELL / NEAR)).join();
    if (!votes.has(k)) votes.set(k, { c, parts: new Set(), modules: new Set() });
    votes.get(k).parts.add(r); votes.get(k).modules.add(i);
  }
  const grids = [...votes.values()].sort((a, b) => b.parts.size - a.parts.size || b.modules.size - a.modules.size)
    .slice(0, modules.length > 150 ? 3 : 8).map(v => v.c);
  if (!grids.length) grids.push(crossAt(snapsOf[0][0]));
  return grids.map(g => joinOn(g, { modules, snapsOf, crossAt, parts, room }))
    .reduce((a, b) => ((b.apart - a.apart || b.near - a.near || b.places.length - a.places.length) < 0 ? b : a));
}

/** placeJoiningCrosses with the crosses on this grid. */
function joinOn(grid, { modules, snapsOf, crossAt, parts, room }) {
  const none = { places: [], parts: parts.size, near: 0, apart: parts.size - 1 };
  const lo = {}, n = {};
  for (const k of AXES) {
    lo[k] = room.min[k] + HALF + mod(grid[k] - room.min[k] - HALF);
    n[k] = Math.max(0, Math.floor((room.max[k] - HALF - lo[k]) / CELL + 1e-6) + 1);
  }
  const count = n.x * n.y * n.z;
  if (!count) return none;
  const id = (i, j, k) => i + n.x * (j + n.y * k);
  const cellOf = (c) => [c % n.x, Math.floor(c / n.x) % n.y, Math.floor(c / (n.x * n.y))];
  const middleOf = (c) => { const [i, j, k] = cellOf(c); return { x: lo.x + i * CELL, y: lo.y + j * CELL, z: lo.z + k * CELL }; };

  // What stands in each place: nothing (0), one module (its number + 1), or more or a lane (-1)
  const taken = new Int32Array(count);
  const fill = (b, slack, what) => {
    const range = (k) => [Math.max(0, Math.floor((b.min[k] + slack - HALF - lo[k]) / CELL) + 1), Math.min(n[k] - 1, Math.ceil((b.max[k] - slack + HALF - lo[k]) / CELL) - 1)];
    const [x0, x1] = range('x'), [y0, y1] = range('y'), [z0, z1] = range('z');
    for (let k = z0; k <= z1; k++) for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const c = id(i, j, k); taken[c] = taken[c] && taken[c] !== what ? -1 : what; }
  };
  modules.forEach((m, i) => { fill(m.box, SLACK, i + 1); for (const l of m.lanes || []) fill(l, 0, -1); });

  // The places from which a cross meets each module
  const usable = new Set(), exact = new Set();
  const doors = modules.map((m, i) => {
    const cells = { met: new Set(), own: new Set(), near: new Set() };
    for (const s of snapsOf[i]) {
      const c = crossAt(s), g = {};
      const on = s.straight && AXES.every(k => off(c[k], grid[k]) < NEAR);
      for (const k of AXES) g[k] = !on && k === s.axis ? (s.sign > 0 ? Math.ceil((c[k] - NEAR - lo[k]) / CELL) : Math.floor((c[k] + NEAR - lo[k]) / CELL)) : Math.round((c[k] - lo[k]) / CELL);
      if (AXES.some(k => g[k] < 0 || g[k] >= n[k])) continue;
      const cell = id(g.x, g.y, g.z);
      if (!taken[cell]) (on ? cells.met : cells.near).add(cell);
      // (its box may reach past its connection point, where the game has the cross all the same)
      else if (on && taken[cell] === i + 1 && AXES.some(k => c[k] < m.box.min[k] || c[k] > m.box.max[k])) cells.own.add(cell);
    }
    const best = cells.met.size ? cells.met : cells.own.size ? cells.own : cells.near;
    if (best !== cells.near) exact.add(i);
    for (const c of best) usable.add(c);
    return [...best];
  });

  // From the biggest part, one after the other. need: how many crosses it takes to have one there, joined
  const need = new Int32Array(count).fill(0x7fffffff);
  const next = (c) => { const [i, j, k] = cellOf(c), out = []; if (i) out.push(c - 1); if (i < n.x - 1) out.push(c + 1); if (j) out.push(c - n.x); if (j < n.y - 1) out.push(c + n.x); if (k) out.push(c - n.x * n.y); if (k < n.z - 1) out.push(c + n.x * n.y); return out; };
  const free = (c) => !taken[c] || usable.has(c);
  const spread = (from) => {
    let queue = from;
    while (queue.length) {
      const more = [];
      for (const c of queue) for (const q of next(c)) if (need[q] > need[c] + 1 && free(q)) { need[q] = need[c] + 1; more.push(q); }
      queue = more;
    }
  };
  const waiting = new Map(parts), byDoor = new Map(), chosen = [];
  for (const [r, of] of parts) for (const i of of) for (const c of doors[i]) byDoor.set(c, [...(byDoor.get(c) || []), r]);
  let near = 0;
  const join = (r) => {
    const of = waiting.get(r);
    waiting.delete(r);
    const from = of.flatMap(i => doors[i]).filter(c => need[c] > 1);
    for (const c of from) need[c] = 1;
    spread(from);
  };
  // (the biggest that has a way out at all)
  const order = [...parts].filter(([, of]) => of.some(i => doors[i].length)).sort((a, b) => b[1].length - a[1].length);
  if (!order.length) return none;
  if (!order[0][1].some(i => exact.has(i) && doors[i].length)) near++;
  join(order[0][0]);
  for (;;) {
    let best = -1, part = null;
    for (const [r, of] of waiting) for (const i of of) for (const c of doors[i]) if (need[c] < 0x7fffffff && (best < 0 || need[c] < need[best])) { best = c; part = r; }
    if (best < 0) break;
    // The chain back, as straight as it can be
    const chain = [];
    for (let c = best, step = 0; ;) {
      if (need[c] > 0) chain.push(c);
      if (need[c] <= 1) break;
      const back = next(c).filter(q => need[q] === need[c] - 1), q = back.find(b => b - c === step) ?? back[0];
      step = q - c; c = q;
    }
    for (const c of chain) { need[c] = 0; chosen.push(c); }
    spread(chain);
    const met = new Set([part, ...chain.flatMap(c => byDoor.get(c) || [])]);
    for (const r of met) if (waiting.has(r)) {
      if (!waiting.get(r).some(i => exact.has(i) && doors[i].some(c => need[c] === 0))) near++;
      join(r);
    }
  }
  return { places: chosen.map(middleOf), parts: parts.size, near, apart: waiting.size };
}
