/**
 * Where to add struct_arg_cross_01s so that a station's modules are joined, with no module moved.
 *
 * The cross is a 400 m cube that connects on all six faces. Every added one is part of a chain from a
 * connection point of one module to a connection point of another that was not joined to it: none is
 * added that would hang loose, or end short of a module.
 *
 * A chain stands on the grid of such cubes that its connection points are on. Parts of the station on
 * different grids cannot be joined to each other directly, so the grids are gone through one after the
 * other, each time the one that joins the most separate parts, and then with the fewest crosses. On a
 * grid, from the biggest part on, the nearest other is joined each time by the shortest chain, clear of
 * every module, docking lane and cross already added.
 */
const CELL = 400, HALF = CELL / 2, NEAR = 10;
/** How far models may reach into each other: their hulls stand out a little past their connection points. */
const SLACK = 8;
const FAR = 0x7fffffff;
const AXES = ['x', 'y', 'z'];
const mod = (v) => ((v % CELL) + CELL) % CELL;
/** How far apart two places on the 400 m grid are, along one axis. */
const off = (a, b) => { const d = mod(a - b); return Math.min(d, CELL - d); };

/**
 * @param {Array<{ key: *, box: { min, max }, snaps: Array<{ position, normal }>, lanes?: Array<{ min, max }> }>} modules
 *   as they stand, all in the same axes: each one's box, connection points, and docking lanes
 * @param {{ min, max }} room what the crosses must stay inside
 * @returns {{ places: Array<{ x, y, z }>, parts: number, left: number }} the middles of the crosses to
 *   add; how many separate parts there were; and how many there still are with them
 */
export function placeJoiningCrosses(modules, room) {
  // The parts: modules whose connection points meet are joined already
  const parent = modules.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const at = new Map(), bucket = (p, d = [0, 0, 0]) => AXES.map((k, i) => Math.floor(p[k] / 50) + d[i]).join();
  modules.forEach((m, i) => { for (const s of m.snaps || []) { const k = bucket(s.position); if (!at.has(k)) at.set(k, []); at.get(k).push([i, s]); } });
  const around = [-1, 0, 1].flatMap(x => [-1, 0, 1].flatMap(y => [-1, 0, 1].map(z => [x, y, z])));
  for (const list of at.values()) for (const [i, s] of list) for (const d of around) for (const [j, t] of at.get(bucket(s.position, d)) || []) {
    const p = s.position, q = t.position, a = s.normal, b = t.normal;
    if (i < j && Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < NEAR && a.x * b.x + a.y * b.y + a.z * b.z < -0.9) parent[find(i)] = find(j);
  }
  const partCount = () => new Set(modules.map((_, i) => find(i))).size;
  const parts = partCount(), places = [];

  // Where a cross on each connection point would stand, and the grids those places are on
  const grids = new Map();
  modules.forEach((m, i) => {
    for (const { position, normal } of m.snaps || []) {
      const axis = AXES.find(k => Math.abs(normal[k]) > 0.99);
      if (!axis) continue;
      const c = { x: position.x, y: position.y, z: position.z };
      c[axis] += Math.sign(normal[axis]) * HALF;
      // (its box may reach past its connection point, but a cross in the middle of it is none)
      if (AXES.every(k => c[k] >= m.box.min[k] && c[k] <= m.box.max[k])) continue;
      const k = AXES.map(a => Math.round(mod(c[a]) / NEAR) % (CELL / NEAR)).join();
      if (!grids.has(k)) grids.set(k, { at: c, doors: [] });
      grids.get(k).doors.push({ i, c });
    }
  });
  const open = new Set(grids.values());
  // (each round tries the likeliest few; a grid is done once used, or once it joins nothing)
  const tries = 6;
  for (;;) {
    const reach = (g) => new Set(g.doors.map(d => find(d.i))).size;
    const likely = [...open].map(g => ({ g, n: reach(g) })).filter(({ g, n }) => n > 1 || !open.delete(g)).sort((a, b) => b.n - a.n).slice(0, tries);
    if (!likely.length) break;
    const found = likely.map(({ g }) => ({ g, ...joinOn(g, { modules, places, find, room }) }))
      .filter(r => r.joined.length || !open.delete(r.g))
      .sort((a, b) => b.joined.length - a.joined.length || a.places.length - b.places.length);
    // The best; and the others too where they neither meet its crosses nor join what it has joined
    const now = places.length;
    for (const r of found) {
      if (r.places.some(p => places.slice(now).some(q => AXES.every(k => Math.abs(p[k] - q[k]) < CELL - 1)))) continue;
      const was = [...parent];
      if (!r.joined.every(([i, j]) => find(i) !== find(j) && (parent[find(i)] = find(j), true))) { parent.splice(0, parent.length, ...was); continue; }
      open.delete(r.g);
      places.push(...r.places);
    }
  }
  return { places, parts, left: partCount() };
}

/**
 * Joins what can be joined on one grid.
 * @returns {{ places: Array<{ x, y, z }>, joined: Array<[number, number]> }} the crosses, and the
 *   modules of separate parts they join, two by two
 */
function joinOn(grid, { modules, places, find, room }) {
  const lo = {}, n = {}, out = { places: [], joined: [] };
  for (const k of AXES) {
    lo[k] = room.min[k] + HALF + mod(grid.at[k] - room.min[k] - HALF);
    n[k] = Math.max(0, Math.floor((room.max[k] - HALF - lo[k]) / CELL + 1e-6) + 1);
  }
  if (AXES.some(k => !n[k])) return out;
  // (and a border round it that is closed, so that the search need not mind the edges)
  for (const k of AXES) { lo[k] -= CELL; n[k] += 2; }
  const count = n.x * n.y * n.z, steps = [-1, 1, -n.x, n.x, -n.x * n.y, n.x * n.y];
  const id = (i, j, k) => i + n.x * (j + n.y * k);
  const cellOf = (c) => [c % n.x, Math.floor(c / n.x) % n.y, Math.floor(c / (n.x * n.y))];
  const middleOf = (c) => { const [i, j, k] = cellOf(c); return { x: lo.x + i * CELL, y: lo.y + j * CELL, z: lo.z + k * CELL }; };

  // What stands in each place: nothing (0), one module (its number + 1), or more, a lane or a cross (-1)
  const taken = new Int32Array(count);
  const fill = (b, slack, what) => {
    const range = (k) => [Math.max(0, Math.floor((b.min[k] + slack - HALF - lo[k]) / CELL) + 1), Math.min(n[k] - 1, Math.ceil((b.max[k] - slack + HALF - lo[k]) / CELL) - 1)];
    const [x0, x1] = range('x'), [y0, y1] = range('y'), [z0, z1] = range('z');
    for (let k = z0; k <= z1; k++) for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const c = id(i, j, k); taken[c] = taken[c] && taken[c] !== what ? -1 : what; }
  };
  modules.forEach((m, i) => { fill(m.box, SLACK, i + 1); for (const l of m.lanes || []) fill(l, 0, -1); });
  for (let k = 0; k < n.z; k++) for (let j = 0; j < n.y; j++) for (let i = 0; i < n.x; i += j % (n.y - 1) && k % (n.z - 1) ? n.x - 1 : 1) taken[id(i, j, k)] = -1;
  for (const p of places) fill({ min: { x: p.x - HALF, y: p.y - HALF, z: p.z - HALF }, max: { x: p.x + HALF, y: p.y + HALF, z: p.z + HALF } }, 1, -1);

  // The places where a cross meets a module, by the module's part and by place
  const doorsOf = new Map(), partsAt = new Map(), usable = new Set();
  for (const { i, c } of grid.doors) {
    const g = AXES.map(k => Math.round((c[k] - lo[k]) / CELL));
    if (AXES.some((k, a) => g[a] < 0 || g[a] >= n[k] || off(c[k], grid.at[k]) >= NEAR)) continue;
    const cell = id(...g), part = find(i);
    // (taken by no other than the module itself, whose box may reach past its connection point)
    if (taken[cell] && taken[cell] !== i + 1) continue;
    usable.add(cell);
    if (!doorsOf.has(part)) doorsOf.set(part, new Set());
    doorsOf.get(part).add(cell);
    if (!partsAt.has(cell)) partsAt.set(cell, new Set());
    partsAt.get(cell).add(part);
  }
  if (doorsOf.size < 2) return out;

  const shut = new Uint8Array(count);
  for (let c = 0; c < count; c++) if (taken[c] && !usable.has(c)) shut[c] = 1;
  const sizes = new Map();
  modules.forEach((_, i) => sizes.set(find(i), (sizes.get(find(i)) || 0) + 1));
  const waiting = new Set([...doorsOf.keys()].sort((a, b) => sizes.get(b) - sizes.get(a)));
  const need = new Int32Array(count);
  while (waiting.size > 1) {
    // From the biggest part left, one after the other. need: how many crosses it takes to have one there, joined
    need.fill(FAR);
    const [start] = waiting;
    const spread = (queue) => {
      while (queue.length) {
        const more = [];
        for (let a = 0; a < queue.length; a++) for (let b = 0, c = queue[a], d = need[c] + 1; b < 6; b++) { const q = c + steps[b]; if (need[q] > d && !shut[q]) { need[q] = d; more.push(q); } }
        queue = more;
      }
    };
    const join = (part) => {
      waiting.delete(part);
      const from = [...doorsOf.get(part)].filter(c => need[c] > 1);
      for (const c of from) need[c] = 1;
      spread(from);
    };
    join(start);
    for (;;) {
      let best = -1;
      for (const part of waiting) for (const c of doorsOf.get(part)) if (need[c] < FAR && (best < 0 || need[c] < need[best])) best = c;
      if (best < 0) break;
      // The chain back, as straight as it can be
      const chain = [];
      for (let c = best, step = 0; ;) {
        if (need[c] > 0) chain.push(c);
        if (need[c] <= 1) break;
        const back = steps.map(d => c + d).filter(q => need[q] === need[c] - 1), q = back.find(b => b - c === step) ?? back[0];
        step = q - c; c = q;
      }
      for (const c of chain) { need[c] = 0; out.places.push(middleOf(c)); }
      spread(chain);
      for (const c of [best, ...chain]) for (const part of partsAt.get(c) || []) if (waiting.has(part)) { out.joined.push([start, part]); join(part); }
    }
  }
  return out;
}
