/**
 * Where to add crosses (struct_arg_cross_01 or its like) so that a station's modules are joined, with
 * no module moved: placeJoiningCrosses, by the fewest, and placeCrossSpine, by an upright spine through
 * the middle of the station.
 *
 * The cross connects on all six faces (Argon's is a 400 m cube). Every added one is part of a chain from a
 * connection point of one module to a connection point of another that was not joined to it: none is
 * added that would hang loose, or end short of a module.
 *
 * A chain stands on the grid of such crosses that its connection points are on. Parts of the station on
 * different grids cannot be joined to each other directly, so the grids are gone through one after the
 * other, each time the one that joins the most separate parts, and then with the fewest crosses. On a
 * grid, from the biggest part on, the nearest other is joined each time by the shortest chain, clear of
 * every module, docking lane and cross already added.
 */
/** The size of a cross. */
const CROSS = Object.freeze({ x: 400, y: 400, z: 400 });
const NEAR = 10;
/** How far models may reach into each other: their hulls stand out a little past their connection points. */
const SLACK = 8;
const FAR = 0x7fffffff;
const AXES = ['x', 'y', 'z'];
const mod = (v, cell) => ((v % cell) + cell) % cell;
/** How far apart two places on a grid are, along one axis. */
const off = (a, b, cell) => { const d = mod(a - b, cell); return Math.min(d, cell - d); };
const crossBox = (p, size) => ({ min: { x: p.x - size.x / 2, y: p.y - size.y / 2, z: p.z - size.z / 2 }, max: { x: p.x + size.x / 2, y: p.y + size.y / 2, z: p.z + size.z / 2 } });

/** A cross in this place, as the modules are given. */
export const crossAt = (p, size = CROSS) => ({
  box: crossBox(p, size),
  snaps: AXES.flatMap(k => [-1, 1].map(d => ({ position: { ...p, [k]: p[k] + d * size[k] / 2 }, normal: { x: 0, y: 0, z: 0, [k]: d } })))
});

/** Which modules are joined already, their connection points meeting: find gives the part a module is in, join joins two. */
function partsOf(modules) {
  const parent = modules.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const at = new Map(), bucket = (p, d = [0, 0, 0]) => AXES.map((k, i) => Math.floor(p[k] / 50) + d[i]).join();
  modules.forEach((m, i) => { for (const s of m.snaps || []) { const k = bucket(s.position); if (!at.has(k)) at.set(k, []); at.get(k).push([i, s]); } });
  const around = [-1, 0, 1].flatMap(x => [-1, 0, 1].flatMap(y => [-1, 0, 1].map(z => [x, y, z])));
  for (const list of at.values()) for (const [i, s] of list) for (const d of around) for (const [j, t] of at.get(bucket(s.position, d)) || []) {
    const p = s.position, q = t.position, a = s.normal, b = t.normal;
    if (i < j && Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < NEAR && a.x * b.x + a.y * b.y + a.z * b.z < -0.9) parent[find(i)] = find(j);
  }
  return { parent, find, count: () => new Set(modules.map((_, i) => find(i))).size };
}

/** How far a place is off a grid (by one of its places), all axes together. */
const offGrid = (c, at, size) => Math.hypot(...AXES.map(k => off(c[k], at[k], size[k])));

/**
 * Where a cross on each connection point would stand, and the grids those places are on:
 * [{ at, doors: [{ i, c }] }]. A door is on every grid it is within reach (NEAR) of: blueprints often
 * have modules a few metres off each other. For that, two grids that close have one midway as well.
 */
function gridsOf(modules, size) {
  const grids = new Map();
  modules.forEach((m, i) => {
    for (const { position, normal } of m.snaps || []) {
      const axis = AXES.find(k => Math.abs(normal[k]) > 0.99);
      if (!axis) continue;
      const c = { x: position.x, y: position.y, z: position.z };
      c[axis] += Math.sign(normal[axis]) * size[axis] / 2;
      // (its box may reach past its connection point, but a cross in the middle of it is none)
      if (AXES.every(k => c[k] >= m.box.min[k] && c[k] <= m.box.max[k])) continue;
      const k = AXES.map(a => Math.round(mod(c[a], size[a]) / NEAR) % Math.round(size[a] / NEAR)).join();
      if (!grids.has(k)) grids.set(k, { at: c, doors: [] });
      grids.get(k).doors.push({ i, c });
    }
  });
  const list = [...grids.values()], own = list.map(g => g.doors);
  const near = (p, q, far) => AXES.every(k => off(p[k], q[k], size[k]) < far);
  const all = list.map(g => g.at);
  list.forEach((g, a) => list.slice(a + 1).forEach(h => {
    if (!near(g.at, h.at, 2 * NEAR)) return;
    const at = {};
    for (const k of AXES) { const d = mod(h.at[k] - g.at[k], size[k]); at[k] = g.at[k] + (d > size[k] / 2 ? d - size[k] : d) / 2; }
    all.push(at);
  }));
  return all.map((at, a) => ({ at, doors: own.flatMap((doors, b) => (near(list[b].at, at, 3 * NEAR) ? doors.filter(d => a === b || offGrid(d.c, at, size) < NEAR) : [])) }));
}

/**
 * @param {Array<{ key: *, box: { min, max }, snaps: Array<{ position, normal }>, lanes?: Array<{ min, max }> }>} modules
 *   as they stand, all in the same axes: each one's box, connection points, and docking lanes
 * @param {{ min, max }} room what the crosses must stay inside
 * @param {{ x, y, z }} [size] the cross's
 * @returns {{ places: Array<{ x, y, z }>, parts: number, left: number }} the middles of the crosses to
 *   add; how many separate parts there were; and how many there still are with them
 */
export function placeJoiningCrosses(modules, room, size = CROSS) {
  const { parent, find, count: partCount } = partsOf(modules);
  const parts = partCount(), places = [];
  const open = new Set(gridsOf(modules, size));
  // (each round tries the likeliest few; a grid is done once used, or once it joins nothing)
  const tries = 6;
  for (;;) {
    const reach = (g) => new Set(g.doors.map(d => find(d.i))).size;
    const likely = [...open].map(g => ({ g, n: reach(g) })).filter(({ g, n }) => n > 1 || !open.delete(g)).sort((a, b) => b.n - a.n).slice(0, tries);
    if (!likely.length) break;
    const found = likely.map(({ g }) => ({ g, ...joinOn(g, { modules, places, find, room, size }) }))
      .filter(r => r.joined.length || !open.delete(r.g))
      .sort((a, b) => b.joined.length - a.joined.length || a.places.length - b.places.length);
    // The best; and the others too where they neither meet its crosses nor join what it has joined
    const now = places.length;
    for (const r of found) {
      if (r.places.some(p => places.slice(now).some(q => AXES.every(k => Math.abs(p[k] - q[k]) < size[k] - 1)))) continue;
      const was = [...parent];
      if (!r.joined.every(([i, j]) => find(i) !== find(j) && (parent[find(i)] = find(j), true))) { parent.splice(0, parent.length, ...was); continue; }
      open.delete(r.g);
      places.push(...r.places);
    }
  }
  return { places, parts, left: partCount() };
}

/**
 * The places of one grid: which are shut, which are doors (a cross there meets a module) and to what
 * (find's number for the module), and spread, which works out how many crosses it takes to each place
 * (need) from those given. Null when fewer than two can be joined on it.
 */
function spaceOn(grid, { modules, places, find, room, size }) {
  const lo = {}, n = {};
  for (const k of AXES) {
    lo[k] = room.min[k] + size[k] / 2 + mod(grid.at[k] - room.min[k] - size[k] / 2, size[k]);
    n[k] = Math.max(0, Math.floor((room.max[k] - size[k] / 2 - lo[k]) / size[k] + 1e-6) + 1);
  }
  if (AXES.some(k => !n[k])) return null;
  // (and a border round it that is closed, so that the search need not mind the edges)
  for (const k of AXES) { lo[k] -= size[k]; n[k] += 2; }
  const count = n.x * n.y * n.z, steps = [-1, 1, -n.x, n.x, -n.x * n.y, n.x * n.y];
  const id = (i, j, k) => i + n.x * (j + n.y * k);
  const cellOf = (c) => [c % n.x, Math.floor(c / n.x) % n.y, Math.floor(c / (n.x * n.y))];
  const middleOf = (c) => { const [i, j, k] = cellOf(c); return { x: lo.x + i * size.x, y: lo.y + j * size.y, z: lo.z + k * size.z }; };

  // What stands in each place: nothing (0), one module (its number + 1), or more, a lane or a cross (-1)
  const taken = new Int32Array(count);
  const fill = (b, slack, what) => {
    const range = (k) => [Math.max(0, Math.floor((b.min[k] + slack - size[k] / 2 - lo[k]) / size[k]) + 1), Math.min(n[k] - 1, Math.ceil((b.max[k] - slack + size[k] / 2 - lo[k]) / size[k]) - 1)];
    const [x0, x1] = range('x'), [y0, y1] = range('y'), [z0, z1] = range('z');
    for (let k = z0; k <= z1; k++) for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const c = id(i, j, k); taken[c] = taken[c] && taken[c] !== what ? -1 : what; }
  };
  modules.forEach((m, i) => { fill(m.box, SLACK, i + 1); for (const l of m.lanes || []) fill(l, 0, -1); });
  for (let k = 0; k < n.z; k++) for (let j = 0; j < n.y; j++) for (let i = 0; i < n.x; i += j % (n.y - 1) && k % (n.z - 1) ? n.x - 1 : 1) taken[id(i, j, k)] = -1;
  for (const p of places) fill(crossBox(p, size), 1, -1);

  // The places where a cross meets a module, by the module's part and by place
  const doorsOf = new Map(), partsAt = new Map(), usable = new Set();
  for (const { i, c } of grid.doors) {
    const g = AXES.map(k => Math.round((c[k] - lo[k]) / size[k]));
    if (AXES.some((k, a) => g[a] < 0 || g[a] >= n[k]) || offGrid(c, grid.at, size) >= NEAR) continue;
    const cell = id(...g), part = find(i);
    // (taken by no other than the module itself, whose box may reach past its connection point)
    if (taken[cell] && taken[cell] !== i + 1) continue;
    usable.add(cell);
    if (!doorsOf.has(part)) doorsOf.set(part, new Set());
    doorsOf.get(part).add(cell);
    if (!partsAt.has(cell)) partsAt.set(cell, new Set());
    partsAt.get(cell).add(part);
  }
  if (doorsOf.size < 2) return null;

  const shut = new Uint8Array(count);
  for (let c = 0; c < count; c++) if (taken[c] && !usable.has(c)) shut[c] = 1;
  const need = new Int32Array(count);
  const spread = (queue) => {
    while (queue.length) {
      const more = [];
      for (let a = 0; a < queue.length; a++) for (let b = 0, c = queue[a], d = need[c] + 1; b < 6; b++) { const q = c + steps[b]; if (need[q] > d && !shut[q]) { need[q] = d; more.push(q); } }
      queue = more;
    }
  };
  /** The chain from a place back to what it was reached from, as straight as it can be; those of it still needed. */
  const chainFrom = (best) => {
    const chain = [];
    for (let c = best, step = 0; ;) {
      if (need[c] > 0) chain.push(c);
      if (need[c] <= 1) return chain;
      const back = steps.map(d => c + d).filter(q => need[q] === need[c] - 1), q = back.find(b => b - c === step) ?? back[0];
      step = q - c; c = q;
    }
  };
  /** Of these, the door it takes the fewest crosses to, or -1. */
  const nearest = (waiting) => {
    let best = -1;
    for (const part of waiting) for (const c of doorsOf.get(part)) if (need[c] < FAR && (best < 0 || need[c] < need[best])) best = c;
    return best;
  };
  return { n, lo, id, cellOf, middleOf, steps, shut, doorsOf, partsAt, need, spread, chainFrom, nearest };
}

/**
 * Joins what can be joined on one grid.
 * @returns {{ places: Array<{ x, y, z }>, joined: Array<[number, number]> }} the crosses, and the
 *   modules of separate parts they join, two by two
 */
function joinOn(grid, given) {
  const out = { places: [], joined: [] }, space = spaceOn(grid, given);
  if (!space) return out;
  const { modules, find } = given, { middleOf, doorsOf, partsAt, need, spread, chainFrom, nearest } = space;
  const sizes = new Map();
  modules.forEach((_, i) => sizes.set(find(i), (sizes.get(find(i)) || 0) + 1));
  const waiting = new Set([...doorsOf.keys()].sort((a, b) => sizes.get(b) - sizes.get(a)));
  while (waiting.size > 1) {
    // From the biggest part left, one after the other. need: how many crosses it takes to have one there, joined
    need.fill(FAR);
    const [start] = waiting;
    const join = (part) => {
      waiting.delete(part);
      const from = [...doorsOf.get(part)].filter(c => need[c] > 1);
      for (const c of from) need[c] = 1;
      spread(from);
    };
    join(start);
    for (;;) {
      const best = nearest(waiting);
      if (best < 0) break;
      const chain = chainFrom(best);
      for (const c of chain) { need[c] = 0; out.places.push(middleOf(c)); }
      spread(chain);
      for (const c of [best, ...chain]) for (const part of partsAt.get(c) || []) if (waiting.has(part)) { out.joined.push([start, part]); join(part); }
    }
  }
  return out;
}

/**
 * An upright spine of crosses through the middle of the station, and arms of them from it to the
 * modules as they stand: every separate part of the station gets an arm of its own, or, where no two
 * parts could share a spine (or it is all in one piece), every module that could. The spine is the column nearest
 * the middle that is clear over the height the arms need (where none is, that is balanced: each metre
 * off the middle counts as much as one of height missed), and goes no further than its last arms. It is
 * the only one: what is on no grid with it stays as it is.
 *
 * A structure module of the station's own that stands in the column, its connection points up and down
 * in line with it, is part of the spine: no cross goes there, and each metre of such in a column makes
 * up for one off the middle.
 *
 * With a cross of the station's own to go through, the spine is the column that one stands in, wherever
 * it is; only when nothing could be attached to that is it as if none were given.
 * @param {Array<object>} modules as placeJoiningCrosses'; structure: whether it is one
 * @param {{ min, max }} room
 * @param {{ x, y, z }} [size] the cross's
 * @param {number} [through] the index of the module it is to go through
 * @returns {{ places: Array<{ x, y, z }>, parts: number, left: number, spine: number, used: Array<number>, attached: number }}
 *   as placeJoiningCrosses', the spine's own first, from the middle outward; how many those are; which
 *   modules are part of the spine (by index); and how many parts (or modules) are attached
 */
export function placeCrossSpine(modules, room, size = CROSS, through = -1) {
  const joined = partsOf(modules), parts = joined.count();
  const middle = Object.fromEntries(AXES.map(k => [k, (Math.min(...modules.map(m => m.box.min[k])) + Math.max(...modules.map(m => m.box.max[k]))) / 2]));
  const box = modules[through]?.box, own = box && Object.fromEntries(AXES.map(k => [k, (box.min[k] + box.max[k]) / 2]));
  const grids = gridsOf(modules, size).filter(g => !own || offGrid(own, g.at, size) < NEAR);
  let best = null;
  for (const find of [joined.find, (i) => i]) for (const { g } of best ? [] : grids.map(g => ({ g, n: new Set(g.doors.map(d => find(d.i))).size })).filter(q => q.n > 1).sort((a, b) => b.n - a.n).slice(0, 6)) {
    const r = spineOn(g, { modules, places: [], find, room, size, middle, own });
    if (r && (!best || r.attached > best.attached || (r.attached === best.attached && r.off < best.off))) best = r;
  }
  if (!best) return own ? placeCrossSpine(modules, room, size) : { places: [], parts, left: parts, spine: 0, used: [], attached: 0 };
  // (as joined here, where a cross may be a few metres off a connection point, not measured anew)
  for (const i of best.met) joined.parent[joined.find(i)] = joined.find(best.met[0]);
  return { places: best.places, parts, left: joined.count(), spine: best.spine, used: best.used, attached: best.attached };
}

/** placeCrossSpine's spine and arms on one grid, or null. off: how far the spine is off the middle, and short of the height. */
function spineOn(grid, given) {
  const space = spaceOn(grid, given);
  if (!space) return null;
  const { modules, find, size, middle, own: goes } = given, { n, lo, id, cellOf, middleOf, steps, shut, doorsOf, partsAt, need, spread, nearest } = space;
  // (the place of the one it is to go through)
  const via = goes && AXES.map(k => Math.round((goes[k] - lo[k]) / size[k]));
  if (via && AXES.some((k, a) => via[a] < 1 || via[a] > n[k] - 2)) return null;
  const heights = [...[...partsAt.keys()].map(c => cellOf(c)[1]), ...(via ? [via[1]] : [])], low = Math.min(...heights), high = Math.max(...heights);
  // The structure modules that go straight up on this grid, by the places they fill
  const standing = new Map();
  modules.forEach((m, i) => {
    if (!m.structure) return;
    const end = (d) => (m.snaps || []).filter(s => s.normal.y * d > 0.99).map(s => ({ ...s.position, y: s.position.y - d * size.y / 2 }));
    for (const b of end(-1)) for (const t of end(1)) {
      if (Math.hypot(b.x - t.x, b.z - t.z) >= NEAR || offGrid(b, grid.at, size) >= NEAR || offGrid(t, grid.at, size) >= NEAR) continue;
      const [x, z, from, to] = [[b, 'x'], [b, 'z'], [b, 'y'], [t, 'y']].map(([p, k]) => Math.round((p[k] - lo[k]) / size[k]));
      if (x < 1 || z < 1 || from < 1 || x > n.x - 2 || z > n.z - 2 || to > n.y - 2) continue;
      for (let j = from; j <= to; j++) standing.set(id(x, j, z), i);
    }
  });
  // The column: its longest stretch that is clear or the station's own structure
  let column = null;
  for (let k = 1; k < n.z - 1; k++) for (let i = 1; i < n.x - 1; i++) {
    if (via && (i !== via[0] || k !== via[2])) continue;
    const at = middleOf(id(i, low, k)), aside = Math.hypot(at.x - middle.x, at.z - middle.z);
    for (let j = low, from = low, own = 0; j <= high + 1; j++) {
      const c = j <= high ? id(i, j, k) : 0;
      if (j <= high && standing.has(c)) { own++; continue; }
      if (j <= high && !shut[c]) continue;
      const off = aside + (high - low + 1 - (j - from) - own) * size.y;
      if (j > from && (!via || (from <= via[1] && j > via[1])) && (!column || off < column.off)) column = { i, k, from, to: j - 1, off };
      from = j + 1; own = 0;
    }
  }
  if (!column) return null;
  // (arms start at the spine's new crosses, and at the connection points of what is the station's own in it)
  const chosen = new Set(), used = new Set(), start = [];
  need.fill(FAR);
  for (let j = column.from; j <= column.to; j++) {
    const c = id(column.i, j, column.k);
    if (standing.has(c)) used.add(standing.get(c));
    else { need[c] = 0; chosen.add(c); start.push(c); }
  }
  for (const [c, i] of standing) if (used.has(i)) shut[c] = 1;
  const usedParts = new Set([...used].map(i => find(i)));
  for (const { i, c } of grid.doors) if (used.has(i)) {
    const cell = id(...AXES.map(k => Math.round((c[k] - lo[k]) / size[k])));
    if (partsAt.get(cell)?.has(find(i)) && need[cell] > 1) { need[cell] = 1; start.push(cell); }
  }
  spread(start);
  // The arms, the shortest first, each the shortest way to the spine, along those there where it can
  const waiting = new Set([...doorsOf.keys()].filter(p => !usedParts.has(p)));
  for (;;) {
    const door = nearest(waiting);
    if (door < 0) break;
    for (let c = door, step = 0; ;) {
      chosen.add(c);
      for (const part of partsAt.get(c) || []) waiting.delete(part);
      const back = need[c] ? steps.map(d => c + d).filter(q => need[q] === need[c] - 1) : [];
      if (!back.length) break;
      const q = back.find(b => chosen.has(b)) ?? back.find(b => b - c === step) ?? back[0];
      step = q - c; c = q;
    }
  }
  // No loose ends: the spine stops at its last arms
  const loose = (c) => steps.filter(d => chosen.has(c + d)).length + (partsAt.get(c)?.size || 0) < 2;
  for (let ends = [...chosen].filter(loose); ends.length;) {
    const around = new Set();
    for (const c of ends) { chosen.delete(c); for (const d of steps) if (chosen.has(c + d)) around.add(c + d); }
    ends = [...around].filter(c => chosen.has(c) && loose(c));
  }
  const reached = new Set([...chosen].flatMap(c => [...(partsAt.get(c) || [])]));
  if (reached.size < 2) return null;
  const inSpine = (c) => { const [i, j, k] = cellOf(c); return i === column.i && k === column.k && j >= column.from && j <= column.to; };
  const spine = [...chosen].filter(inSpine).sort((a, b) => Math.abs(middleOf(a).y - middle.y) - Math.abs(middleOf(b).y - middle.y));
  return { places: [...spine, ...[...chosen].filter(c => !inSpine(c))].map(middleOf), spine: spine.length, used: [...used], attached: reached.size, met: modules.map((_, i) => i).filter(i => reached.has(find(i))), off: column.off };
}
