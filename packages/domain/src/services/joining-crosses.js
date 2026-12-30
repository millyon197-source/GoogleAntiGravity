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
/**
 * How much farther a module may reach into the edge of a docking lane, some 4 km wide, by a move to a
 * connection point that there is no other way to; and a pier, by one to the closest, also into the modules it touches.
 */
const DIP = 25;
const FAR = 0x7fffffff;
/** What a cross above or below another counts for in Cross Spine's arms, in crosses to the side: they go up or down only
 * where that is clearly shorter, as from an arm right above. */
const RISE = 2;
/** The most that a cross of a stepped arm is off the one before, along an axis (m), where its steps are together. */
const BEND = 100;
const AXES = ['x', 'y', 'z'];
const mod = (v, cell) => ((v % cell) + cell) % cell;
/** How far apart two places on a grid are, along one axis. */
const off = (a, b, cell) => { const d = mod(a - b, cell); return Math.min(d, cell - d); };
const crossBox = (p, size) => ({ min: { x: p.x - size.x / 2, y: p.y - size.y / 2, z: p.z - size.z / 2 }, max: { x: p.x + size.x / 2, y: p.y + size.y / 2, z: p.z + size.z / 2 } });

/**
 * The structure pieces to build for crosses: where two of them in line only pass on to each other and to
 * what is at the far end of each, one 800 m piece in their place, which has a connection point at either end
 * (_base_02 level, _vertical_02 upright); and for the odd one of such a run a 400 m one (_base_01, _vertical_01). A cross stays one where a module is attached to it, where it has a
 * connection to any other side, and where the next one is not exactly in line (a stepped arm).
 * @param {Array<{ x, y, z }>} places the middles of the crosses
 * @param {Array<object>} modules placeJoiningCrosses', as they stand with the crosses; structure: one of the station's
 *   own structure modules, which a run may end at
 * @param {{ x, y, z }} [size] the cross's
 * @returns {Array<{ x, y, z, along?: 'x' | 'y' | 'z', length?: number }>} the middle of each piece; along: of one that is no cross, the way it lies; and its length
 */
export function straightPieces(places, modules, size = CROSS) {
  const LONG = 800, cell = (p, d = [0, 0, 0]) => AXES.map((k, i) => Math.floor(p[k] / size[k]) + d[i]).join();
  const at = new Map(), around = [-1, 0, 1].flatMap(x => [-1, 0, 1].flatMap(y => [-1, 0, 1].map(z => [x, y, z])));
  places.forEach((p, i) => { const k = cell(p); if (!at.has(k)) at.set(k, []); at.get(k).push(i); });
  const near = (p) => around.flatMap(d => at.get(cell(p, d)) || []);
  // What is at each side of each: the next cross (its number), or a structure module (-1); shut: anything else is attached
  const sides = places.map(() => ({})), shut = places.map(() => false);
  places.forEach((p, i) => {
    for (const j of near(p)) {
      if (j === i) continue;
      const d = AXES.map(k => places[j][k] - p[k]), k = AXES.findIndex((a, n) => Math.abs(Math.abs(d[n]) - size[a]) < 1 && d.every((v, m) => m === n || Math.abs(v) < 1));
      if (k >= 0) sides[i][AXES[k] + Math.sign(d[k])] = j;
      else if (AXES.every((a, n) => Math.abs(d[n]) < size[a] + 1) && AXES.filter((a, n) => Math.abs(d[n]) < size[a] - 1).length > 1) shut[i] = true;
    }
  });
  for (const m of modules) {
    let met = false;
    for (const s of m.snaps || []) {
      const k = AXES.find(a => Math.abs(s.normal[a]) > 0.99);
      if (!k) continue;
      const way = Math.sign(s.normal[k]), c = { x: s.position.x, y: s.position.y, z: s.position.z };
      c[k] += way * size[k] / 2;
      for (const i of near(c)) {
        if (Math.hypot(...AXES.map(a => places[i][a] - c[a])) >= 2 * NEAR) continue;
        met = true;
        if (m.structure) sides[i][k + -way] = -1; else shut[i] = true;
      }
    }
    // (none at its connection points: one may lie flush against its hull)
    if (!met) for (const c of sidesOf(m, size)) for (const i of near(c)) {
      if (AXES.every(a => Math.abs(places[i][a] - c[a]) < (a === c.side ? 2 * NEAR : size[a] / 2))) shut[i] = true;
    }
  }
  const axisOf = (i) => { const on = Object.keys(sides[i]); return !shut[i] && on.length === 2 && on[0][0] === on[1][0] ? on[0][0] : null; };
  const axes = places.map((_, i) => axisOf(i)), out = [], done = new Set();
  places.forEach((p, i) => {
    const k = axes[i];
    if (!k || done.has(i)) return;
    // The run it is in, from the end that is nearest the middle of the spine (the first of the places) on
    const next = (j, way) => { const o = sides[j][k + way]; return o >= 0 && axes[o] === k ? o : -1; };
    const run = [i];
    for (const way of [-1, 1]) for (let j = next(i, way); j >= 0; j = next(j, way)) way < 0 ? run.unshift(j) : run.push(j);
    const far = (j) => Math.hypot(...AXES.map(a => places[j][a] - places[0][a]));
    if (far(run[run.length - 1]) < far(run[0])) run.reverse();
    const each = Math.max(1, Math.round(LONG / size[k]));
    for (let n = 0; n < run.length; n += each) {
      const of = run.slice(n, n + each);
      of.forEach(j => done.add(j));
      if (of.length === each) out.push({ ...p, [k]: (places[of[0]][k] + places[of[each - 1]][k]) / 2, along: k, length: LONG });
      else of.forEach(j => out.push({ ...places[j], along: k, length: LONG / each }));
    }
  });
  return [...places.filter((_, i) => !done.has(i)).map(p => ({ ...p })), ...out];
}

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

/** The places of the grid through a place, inside the room; taken and fill: what stands in each. Null where there are none. */
function cellsOn(at, room, size) {
  const lo = {}, n = {};
  for (const k of AXES) {
    lo[k] = room.min[k] + size[k] / 2 + mod(at[k] - room.min[k] - size[k] / 2, size[k]);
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
  /** How many crosses it takes to each place (need), from those given, past what is shut. */
  const need = new Int32Array(count);
  // (rise: what one above or below another counts for)
  // (goals: places, marked, it is wanted for: no farther than well past the first of them)
  const spreadPast = (shut, rise = 1) => (queue, goals) => {
    let last = FAR;
    // (by how many it takes, the fewest first, so that each place is gone through once)
    const costs = [1, 1, rise, rise, 1, 1], levels = [];
    for (const c of queue) (levels[need[c]] ||= []).push(c);
    for (let l = 0; l < levels.length && l <= last; l++) {
      const level = levels[l];
      if (!level) continue;
      for (let a = 0; a < level.length; a++) {
        const c = level[a];
        if (need[c] !== l) continue;
        if (goals && last === FAR && goals[c]) last = l + 16;
        for (let b = 0; b < 6; b++) { const q = c + steps[b], d = l + costs[b]; if (need[q] > d && !shut[q]) { need[q] = d; (levels[d] ||= []).push(q); } }
      }
      levels[l] = null;
    }
  };
  const close = () => { for (let k = 0; k < n.z; k++) for (let j = 0; j < n.y; j++) for (let i = 0; i < n.x; i += j % (n.y - 1) && k % (n.z - 1) ? n.x - 1 : 1) taken[id(i, j, k)] = -1; };
  /** The next place on the way back from one: up or down first, so that an arm goes sideways from where it starts; then straight on. */
  const wayBack = (c, step, rise, first = () => false) => {
    const back = steps.map((d, b) => [c + d, b === 2 || b === 3 ? rise : 1]).filter(([q, w]) => need[q] === need[c] - w).map(([q]) => q);
    return back.find(first) ?? back.find(q => Math.abs(q - c) === n.x) ?? back.find(q => q - c === step) ?? back[0];
  };
  return { lo, n, count, steps, id, cellOf, middleOf, taken, fill, close, need, spreadPast, wayBack };
}

/**
 * The places of one grid: which are shut, which are doors (a cross there meets a module) and to what
 * (find's number for the module), and spread, which works out how many crosses it takes to each place
 * (need) from those given. Null when fewer than two (or least) can be joined on it.
 */
function spaceOn(grid, { modules, places, find, room, size, least = 2, rise = 1 }) {
  const cells = cellsOn(grid.at, room, size);
  if (!cells) return null;
  const { lo, n, count, steps, id, cellOf, middleOf, taken, fill, close, need, spreadPast, wayBack } = cells;
  modules.forEach((m, i) => { fill(m.box, SLACK, i + 1); for (const l of m.lanes || []) fill(l, 0, -1); });
  close();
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
  if (doorsOf.size < least) return null;

  const shut = new Uint8Array(count);
  for (let c = 0; c < count; c++) if (taken[c] && !usable.has(c)) shut[c] = 1;
  const spread = spreadPast(shut, rise);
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
  return { n, lo, id, cellOf, middleOf, steps, shut, doorsOf, partsAt, need, spread, wayBack, chainFrom, nearest };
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
 * parts share a grid (or it is all in one piece), every module that shares the spine's. The spine is the column nearest
 * the middle that is clear over the height the arms need (where none is, that is balanced: each metre
 * off the middle counts as much as one of height missed), and goes no further than its last arms. It is
 * the only one.
 *
 * A part that is on no grid with it gets a square arm, on the spine's, and is moved to meet it exactly
 * (squareUp): the only modules that are moved. One that cannot be gets a fitted arm (fitArm): its crosses are each a little off the
 * one before, so that the last is exactly on the connection point. It starts at the closest cross of the
 * spine or of any arm. Where no connection point of a part has room for a cross in front of it, the arm
 * ends flush against its hull instead (m.sides: a function that gives the hull's sides, { k, d, spot, at }).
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
 * @returns {{ places: Array<{ x, y, z }>, parts: number, left: number, spine: number, used: Array<number>, attached: number, squared: number, moves: Array<{ i: number, by: { x, y, z } }>, fitted: number, hull: number, shift: number }}
 *   as placeJoiningCrosses', the spine's own first, from the middle outward; how many those are; which
 *   modules are part of the spine (by index); how many parts (or modules) are attached, how many of them were moved to a square arm, and
 *   which modules that moves, by how much; to how many of them the arm
 *   is a fitted one, and how many of those are flush against the hull; and the most that a cross of those is off the one before, along an axis (m)
 */
export function placeCrossSpine(modules, room, size = CROSS, through = -1, turned = null, column = null) {
  const joined = partsOf(modules), parts = joined.count();
  const middle = Object.fromEntries(AXES.map(k => [k, (Math.min(...modules.map(m => m.box.min[k])) + Math.max(...modules.map(m => m.box.max[k]))) / 2]));
  const box = modules[through]?.box, own = column || (box ? Object.fromEntries(AXES.map(k => [k, (box.min[k] + box.max[k]) / 2])) : null);
  const grids0 = gridsOf(modules, size);
  // (column: a place of a spine there was, whose grid it is to be on exactly)
  const grids = column ? [{ at: column, doors: [...new Map(grids0.flatMap(g => g.doors).filter(d => offGrid(d.c, column, size) < NEAR).map(d => [[d.i, d.c.x, d.c.y, d.c.z].join(), d])).values()] }] : grids0.filter(g => !own || offGrid(own, g.at, size) < NEAR);
  const doors = grids0.flatMap(g => g.doors.map(d => d.c.y)), levels = [Math.min(...doors), Math.max(...doors)];
  let best = null;
  // (at least two on the spine's own grid, if there are any; else all the arms are fitted)
  for (const [find, least] of [[joined.find, 2], [(i) => i, 2], ...(parts > 1 ? [[joined.find, 1]] : [])]) for (const { g } of best ? [] : grids.map(g => ({ g, n: new Set(g.doors.map(d => find(d.i))).size })).filter(q => q.n >= least).sort((a, b) => b.n - a.n).slice(0, 6)) {
    const r = spineOn(g, { modules, places: [], find, partOf: joined.find, room, size, middle, own, levels, least });
    if (r && r.attached >= least && (!best || r.attached > best.attached || (r.attached === best.attached && r.off < best.off))) best = r;
  }
  // (once more with those first that were left, if few: they may have been shut in by the others' arms)
  const found = best;
  // (some modules turn to the spine: then it is all done again with them so, the spine in the same place)
  const after = found && turned?.(found.spineBox);
  if (after) return placeCrossSpine(after, room, size, through, null, found.at);
  best = found?.finish();
  for (let first = [], tries = 0; tries < 2 && best?.missed.length && best.missed.length <= 8; tries++) {
    first = [...best.missed.filter(p => !first.includes(p)), ...first];
    const other = found.finish(first);
    if (!other || other.missed.length >= best.missed.length) break;
    best = other;
  }
  if (!best) return own ? placeCrossSpine(modules, room, size, -1, turned) : { places: [], parts, left: parts, spine: 0, used: [], attached: 0, fitted: 0, squared: 0, moves: [], hull: 0, shift: 0 };
  // (as joined here, where a cross may be a few metres off a connection point, not measured anew)
  for (const i of best.met) joined.parent[joined.find(i)] = joined.find(best.met[0]);
  return { places: best.places, parts, left: joined.count(), spine: best.spine, used: best.used, attached: best.attached, fitted: best.fitted, squared: best.squared, moves: best.moves, hull: best.hull, shift: best.shift, at: found.at };
}

/** Where a cross meets a module exactly at a connection point; those that face into it are none. */
function doorsTo(m, size) {
  const inside = (p) => AXES.every(k => p[k] >= m.box.min[k] && p[k] <= m.box.max[k]);
  return (m.snaps || []).flatMap(s => {
    const k = AXES.find(a => Math.abs(s.normal[a]) > 0.99);
    return k ? [{ x: s.position.x, y: s.position.y, z: s.position.z, [k]: s.position[k] + Math.sign(s.normal[k]) * size[k] / 2 }] : [];
  }).filter(p => !inside(p));
}

/** The spots on the sides of a box, nine to each: { k, d, spot } (the axis and way it faces). The middles first. */
export function sideSpots(box) {
  const parts = [0, -0.3, 0.3], out = [];
  for (const u of parts) for (const v of parts) for (const k of AXES) for (const d of [-1, 1]) {
    const spot = {}, shares = [u, v];
    for (const a of AXES) spot[a] = (box.min[a] + box.max[a]) / 2 + (a === k ? 0 : shares.shift() * (box.max[a] - box.min[a]));
    out.push({ k, d, spot });
  }
  return out;
}

/** Where a cross lies flush against a module's hull: at the middle of each side and round it, as m.sides() has the hull there, or else its box. */
function sidesOf(m, size) {
  const sides = m.sides ? m.sides(size) : sideSpots(m.box).map(s => ({ ...s, at: s.d > 0 ? m.box.max[s.k] : m.box.min[s.k] }));
  return sides.map(({ k, d, at, spot }) => ({ ...spot, [k]: at + d * size[k] / 2, side: k, way: k + d }));
}

/**
 * An arm to a place (door) off the grid: the shortest way on a grid from the crosses there (tree, starts:
 * places of it) to the place of it nearest the door, on the far side of it, and from there to the door in
 * steps from each cross to the next, so that they overlap a little rather than leave gaps. The steps are
 * all in a few crosses (BEND at most each), as near the door as they are clear, and the rest of the arm is
 * straight; or, where that is nowhere clear, equal ones all along it.
 * @param {object} from cells: cellsOn's of the grid; tree, starts; crosses: all there are so far
 * @returns {{ places: Array<{ x, y, z }>, from: number, shift: number, length: number } | null} from the arm's first;
 *   from: the place of the cross it starts at, or -1
 */
function fitArm(door, { cells, tree, starts }, { modules, size, crosses }) {
  const { lo, n, id, cellOf, middleOf, steps, taken, fill, close, need, spreadPast, wayBack } = cells;
  const first = tree.length ? tree : starts;
  let near = null;
  for (const c of first) { const p = middleOf(c), d = AXES.reduce((t, k) => t + Math.abs(p[k] - door[k]), 0); if (!near || d < near.d) near = { p, d }; }
  if (!near) return null;
  const g = AXES.map(k => {
    const v = (door[k] - lo[k]) / size[k], away = door[k] - near.p[k];
    const far = Math.abs(away) < size[k] / 2 ? Math.round(v) : away > 0 ? Math.ceil(v - 0.02) : Math.floor(v + 0.02);
    return far < 1 || far > n[k] - 2 ? Math.round(v) : far;
  });
  if (AXES.some((k, a) => g[a] < 1 || g[a] > n[k] - 2)) return null;
  const goal = id(...g), at = middleOf(goal), d = Object.fromEntries(AXES.map(k => [k, door[k] - at[k]]));
  const isTree = new Set(tree), others = crosses.filter(p => !tree.some(c => AXES.every(k => Math.abs(middleOf(c)[k] - p[k]) < 1)));
  // Clear as they are on the grid, where most of them stay, if the arm then turns out to be; or else wherever
  // a cross could be along its way, or on the door's grid or halfway
  for (const [from0, to] of [[0, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
    const swept = (b) => ({ min: Object.fromEntries(AXES.map(k => [k, b.min[k] - Math.max(d[k] * from0, d[k] * to)])), max: Object.fromEntries(AXES.map(k => [k, b.max[k] - Math.min(d[k] * from0, d[k] * to)])) });
    taken.fill(0);
    for (const m of modules) { fill(swept(m.box), SLACK, 1); for (const l of m.lanes || []) fill(swept(l), 0, 1); }
    for (const p of others) fill(swept(crossBox(p, size)), SLACK, 1);
    close();
    taken[goal] = 0;
    need.fill(FAR);
    const from = [...tree];
    for (const c of tree) need[c] = 0;
    for (const c of starts) if (!taken[c] && need[c] > 1) { need[c] = 1; from.push(c); }
    spreadPast(taken, RISE)(from);
    if (!need[goal] || need[goal] === FAR) continue;
    const way = [];
    let c = goal;
    for (let step = 0; need[c] > 0;) {
      way.unshift(c);
      const q = wayBack(c, step, RISE);
      if (q === undefined) { c = -1; break; }
      step = q - c; c = q;
    }
    const count = way.length, whole = Math.max(...AXES.map(k => Math.abs(d[k])));
    // (bends: over how many crosses the steps are, and how many come after those)
    const few = Math.max(1, Math.ceil(whole / BEND - 1e-6)), bends = few < count ? Array.from({ length: count - few + 1 }, (_, after) => [few, after]) : [];
    for (const [over, after] of [...bends, [count, 0]]) {
      const places = way.map((w, i) => { const p = middleOf(w), part = Math.max(0, Math.min(1, (i + 1 - (count - after - over)) / over)); return Object.fromEntries(AXES.map(k => [k, p[k] + d[k] * part])); });
      const shift = whole / over;
      // (all but the last, which was seen to: clear of the modules; and no deeper in another cross than a step)
      const deep = (a, b, by) => AXES.every(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > by);
      const sound = places.every((p, i) => {
        const b = crossBox(p, size);
        return (i === places.length - 1 || !modules.some(m => deep(b, m.box, SLACK) || (m.lanes || []).some(l => deep(b, l, 0)))) &&
          !crosses.some(q => deep(b, crossBox(q, size), shift + 1)) && !places.some((q, j) => j < i && deep(b, crossBox(q, size), shift + 1));
      });
      if (sound) return { places, from: isTree.has(c) ? c : -1, shift, length: need[goal] };
    }
  }
  return null;
}

/**
 * placeCrossSpine's spine and arms on one grid, or null. attached: how many parts are on it; off: how
 * far the spine is off the middle, and short of the height; finish: adds the fitted arms to the others,
 * takes off what hangs loose, and gives the crosses, or null when fewer than two parts are attached.
 */
function spineOn(grid, given) {
  const space = spaceOn(grid, { ...given, rise: RISE });
  if (!space) return null;
  const { modules, find, partOf, room, size, middle, own: goes, levels } = given, { n, lo, id, cellOf, middleOf, steps, shut, doorsOf, partsAt, need, spread, wayBack, nearest } = space;
  // (the place of the one it is to go through)
  const via = goes && AXES.map(k => Math.round((goes[k] - lo[k]) / size[k]));
  if (via && AXES.some((k, a) => via[a] < 1 || via[a] > n[k] - 2)) return null;
  const heights = [...levels.map(y => Math.max(1, Math.min(n.y - 2, Math.round((y - lo.y) / size.y)))), ...(via ? [via[1]] : [])], low = Math.min(...heights), high = Math.max(...heights);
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
  // The arms, the shortest first, each from the closest of the spine and the arms there are by then, on
  // one level as far as it can be
  const waiting = new Set([...doorsOf.keys()].filter(p => !usedParts.has(p)));
  for (;;) {
    const door = nearest(waiting);
    if (door < 0) break;
    const arm = [];
    for (let c = door, step = 0; ;) {
      if (!chosen.has(c)) arm.push(c);
      chosen.add(c);
      for (const part of partsAt.get(c) || []) waiting.delete(part);
      const q = need[c] ? wayBack(c, step, RISE, b => chosen.has(b)) : undefined;
      if (q === undefined) break;
      step = q - c; c = q;
    }
    for (const c of arm) need[c] = 0;
    spread(arm);
  }
  const touched = () => new Set([...chosen].flatMap(c => [...(partsAt.get(c) || [])]));
  const before = [...chosen];
  const foot = crossBox(middleOf(id(column.i, column.from, column.k)), size), head = crossBox(middleOf(id(column.i, column.to, column.k)), size);
  return { attached: touched().size, off: column.off, at: middleOf(id(column.i, (column.from + column.to) >> 1, column.k)), spineBox: { min: foot.min, max: head.max }, finish };

  /** first: the parts to join before all others. */
  function finish(first = []) {
    chosen.clear();
    for (const c of before) chosen.add(c);
    // The parts not on it yet, first by square arms, on the spine's own grid: the part is moved to them
    const { now: modules, squared, moves, hulls, squareJoints } = squareUp(first);
    // Those that cannot be moved, the nearest first: each a fitted arm from the closest of the spine and the
    // arms there are by then. At one of its connection points; where none has room for a cross, flush
    // against its hull. Those that cannot be reached yet are tried again from the arms made since; and
    // where the arms took the last room beside some, all is done anew with those first (at most twice)
    const on = touched(), done = new Set(modules.map((_, i) => i).filter(i => on.has(find(i)) || used.has(i) || squared.has(partOf(i))).map(partOf));
    const tree = [...chosen];
    const main = { cells: cellsOn(grid.at, room, size), tree, starts: start.filter(q => !chosen.has(q)) };
    const far = (p, q) => AXES.reduce((t, k) => t + Math.abs(p[k] - q[k]) / size[k] * (k === 'y' ? RISE : 1), 0);
    const overlap = (o, b, slack) => AXES.every(k => Math.min(o.max[k], b.max[k]) - Math.max(o.min[k], b.min[k]) > slack);
    const around = new Map();
    const free = (p, i, slack = SLACK) => {
      const b = crossBox(p, size);
      // (only what is near the module could be in the way)
      if (!around.has(i)) {
        const o = modules[i].box, wide = { min: {}, max: {} };
        for (const k of AXES) { wide.min[k] = o.min[k] - size[k] - 1; wide.max[k] = o.max[k] + size[k] + 1; }
        around.set(i, modules.map((m, j) => ({ m, j })).filter(({ m }) => overlap(m.box, wide, 0) || (m.lanes || []).some(l => overlap(l, wide, 0))));
      }
      return AXES.every(k => b.min[k] >= room.min[k] - 1 && b.max[k] <= room.max[k] + 1) &&
        !around.get(i).some(({ m, j }) => (j !== i && overlap(m.box, b, slack)) || (m.lanes || []).some(l => overlap(l, b, 0)));
    };
    // (the places at each module where there is room for a cross, before there are any arms. tight: against
    // its hull, where the cross reaches a little into the box of the module next to it; only if no other will do)
    const known = new Map([[doorsTo, new Map()], [sidesOf, new Map()]]);
    const doorsAt = (doorsOn, i) => { const l = known.get(doorsOn); if (!l.has(i)) l.set(i, doorsOn(modules[i], size).map(c => { const open = free(c, i), tight = !open && doorsOn === sidesOf && free(c, i, 25); return { c, i, open: open || tight, tight }; })); return l.get(i); };
    const all = new Map();
    modules.forEach((m, i) => { const p = partOf(i); if (!done.has(p)) all.set(p, [...(all.get(p) || []), i]); });
    const reachAll = (first) => {
      const rest = new Map(all), crosses = tree.map(middleOf), joints = new Map(squareJoints), fitted = [], met = [];
      let shift = 0, hull = hulls;
      const reach = (part, doors, flush) => {
        const begins = crosses.length ? crosses : main.starts.map(middleOf), away = (p) => Math.min(...begins.map(q => far(p, q)));
        let best = null;
        // (one that lies against it already will do)
        if (flush) for (const { c, i } of doors) {
          const at = crosses.findIndex(q => AXES.every(k => Math.abs(q[k] - c[k]) < (k === c.side ? NEAR : size[k] / 2)));
          if (at >= 0) { best = { places: [], from: at < tree.length ? tree[at] : -1, shift: 0, i }; break; }
        }
        const open = best ? [] : doors.filter(({ c, open }) => open && !fitted.some(q => overlap(crossBox(q, size), crossBox(c, size), SLACK))).map(q => ({ ...q, d: away(q.c) })).sort((a, b) => a.tight - b.tight || a.d - b.d)
          // (no more than two on one side, which may be boxed in as a whole)
          .filter((q, n, l) => !flush || l.slice(0, n).filter(o => o.i === q.i && o.c.way === q.c.way).length < 2).slice(0, flush ? 12 : 6);
        for (const { c, i, wide } of [...open, ...open.map(q => ({ ...q, wide: true }))]) {
          if (wide && best) break;
          // (from each of the closest, in the space round the two; only then from anywhere on the spine's grid)
          const closest = wide ? [{}] : crosses.map((p, at) => ({ p, at, d: far(p, c) })).sort((a, b) => a.d - b.d).slice(0, 4);
          for (const { p, at } of closest) {
            let from = main, there = { modules, size, crosses };
            if (p) {
              const round = { min: {}, max: {} };
              for (const k of AXES) { round.min[k] = Math.max(room.min[k], Math.min(p[k], c[k]) - 3.6 * size[k]); round.max[k] = Math.min(room.max[k], Math.max(p[k], c[k]) + 3.6 * size[k]); }
              const cells = cellsOn(p, round, size), near = (b) => AXES.every(k => b.max[k] > round.min[k] - size[k] && b.min[k] < round.max[k] + size[k]);
              there = { modules: modules.filter(m => near(m.box) || (m.lanes || []).some(near)), size, crosses: crosses.filter(q => near(crossBox(q, size))) };
              from = { cells, tree: [cells.id(...AXES.map(k => Math.round((p[k] - cells.lo[k]) / size[k])))], starts: [] };
            }
            const arm = fitArm(c, from, there);
            if (!arm) continue;
            if (p) arm.from = at < tree.length ? tree[at] : -1;
            const cost = arm.length + Math.max(0, arm.shift - 140) / 10;
            if (!best || cost < best.cost) best = { ...arm, i, cost };
          }
          if (best && best.shift <= 140) break;
        }
        if (!best) return false;
        fitted.push(...best.places); crosses.push(...best.places); met.push(best.i);
        shift = Math.max(shift, best.shift);
        if (flush) hull++;
        if (best.from >= 0) joints.set(best.from, (joints.get(best.from) || 0) + 1);
        rest.delete(part);
        return true;
      };
      const doorsOf = (part, doorsOn) => all.get(part).flatMap(i => doorsAt(doorsOn, i));
      for (const part of first) if (!reach(part, doorsOf(part, doorsTo), false)) reach(part, doorsOf(part, sidesOf), true);
      for (let again = true; again && rest.size;) {
        again = false;
        for (const [doorsOn, flush] of [[doorsTo, false], [sidesOf, true]]) {
          const waiting = [...rest.keys()].map(part => ({ part, doors: doorsOf(part, doorsOn) })).filter(w => w.doors.some(q => q.open));
          const begins = crosses.length ? crosses : main.starts.map(middleOf);
          for (const w of waiting) w.d = Math.min(FAR, ...w.doors.filter(q => q.open).map(({ c }) => Math.min(...begins.map(q => far(c, q)))));
          for (const w of waiting.sort((a, b) => a.d - b.d)) if (reach(w.part, w.doors, flush)) again = true;
        }
      }
      return { rest, joints, fitted, met, shift, hull };
    };
    let arms = null;
    for (let first = [], tries = 0; tries < 3; tries++) {
      const now = reachAll(first);
      if (arms && now.rest.size >= arms.rest.size) break;
      arms = now;
      const more = [...now.rest.keys()].filter(p => !first.includes(p) && [doorsTo, sidesOf].some(on => all.get(p).some(i => doorsAt(on, i).some(d => d.open))));
      if (!more.length) break;
      first = [...more, ...first];
    }
    const { rest: missed, joints, fitted, met, shift, hull } = arms;
    // No loose ends: the spine stops at its last arms
    const loose = (c) => steps.filter(d => chosen.has(c + d)).length + (partsAt.get(c)?.size || 0) + (joints.get(c) || 0) < 2;
    for (let ends = [...chosen].filter(loose); ends.length;) {
      const around = new Set();
      for (const c of ends) { chosen.delete(c); for (const d of steps) if (chosen.has(c + d)) around.add(c + d); }
      ends = [...around].filter(c => chosen.has(c) && loose(c));
    }
    const reached = touched();
    met.push(...squared.values());
    if (reached.size + met.length < 2 && !(used.size && met.length)) return null;
    const inSpine = (c) => { const [i, j, k] = cellOf(c); return i === column.i && k === column.k && j >= column.from && j <= column.to; };
    const spine = [...chosen].filter(inSpine).sort((a, b) => Math.abs(middleOf(a).y - middle.y) - Math.abs(middleOf(b).y - middle.y));
    return {
      places: [...[...spine, ...[...chosen].filter(c => !inSpine(c))].map(middleOf), ...fitted], spine: spine.length, used: [...used],
      attached: reached.size + met.length, fitted: met.length - squared.size, squared: squared.size, moves, hull, shift, missed: [...missed.keys()], met: [...modules.map((_, i) => i).filter(i => reached.has(find(i)) || used.has(i)), ...met]
    };
  }

  /**
   * Square arms: every cross on the spine's grid, to the parts that are off it, which are moved to meet
   * them, each as one piece and the nearest first. The arm starts at the closest cross; of the places its
   * connection points (or, where none will do, the sides of its hull) could be moved to, the one that
   * takes the shortest arm and move. Never moved: a part with a module that is to stay (fixed), nor any
   * into another module, a lane, a cross or the plot's wall, or more than a few metres (NEAR) deeper into one
   * that it is in already.
   * And a part that is on the grid, but for a few metres, is moved by those.
   * @returns now: the modules as they then stand; squared: a module of each part joined so, by part;
   *   moves: how far each module is moved, by index; squareJoints: how many are joined at each place
   */
  function squareUp(first) {
    const now = modules.map(m => ({ ...m })), squared = new Map(), moves = new Map(), squareJoints = new Map(), members = new Map();
    modules.forEach((m, i) => { const p = partOf(i); if (!members.has(p)) members.set(p, []); members.get(p).push(i); });
    let hulls = 0;
    const by = (b, d) => ({ min: Object.fromEntries(AXES.map(k => [k, b.min[k] + d[k]])), max: Object.fromEntries(AXES.map(k => [k, b.max[k] + d[k]])) });
    const deep = ({ min: a, max: b }, { min: c, max: d }) => Math.min(Math.min(b.x, d.x) - Math.max(a.x, c.x), Math.min(b.y, d.y) - Math.max(a.y, c.y), Math.min(b.z, d.z) - Math.max(a.z, c.z));
    const lanesOf = (m) => m.lanes || [];
    // (a part that is to stay is joined where it stands, if it lines up)
    const stays = (part) => members.get(part).some(i => now[i].fixed), here = (d) => AXES.every(k => Math.abs(d[k]) < 0.5);
    /** The modules and crosses that a part could be moved into, by up to a cross and a half and a bit. */
    const aroundPart = (part) => {
      const own = members.get(part), mine = new Set(own);
      const wide = own.flatMap(i => [now[i].box, ...lanesOf(now[i])]).map(b => ({ min: Object.fromEntries(AXES.map(k => [k, b.min[k] - 1.6 * size[k]])), max: Object.fromEntries(AXES.map(k => [k, b.max[k] + 1.6 * size[k]])) }));
      const near = (b) => wide.some(w => deep(w, b) > 0);
      return { mods: now.filter((o, j) => !mine.has(j) && (near(o.box) || lanesOf(o).some(near))), crosses: [...chosen].map(c => crossBox(middleOf(c), size)).filter(near) };
    };
    /** Whether a part can be moved by d: into nothing it is not in already, and no more than a few metres (NEAR) deeper into a module that it is in. dip: how far into a lane, and a pier into what it touches. */
    const canMove = (part, d, { mods, crosses } = aroundPart(part), dip = 0) => {
      const own = members.get(part);
      if (stays(part) && !here(d)) return false;
      return own.every(i => {
        const m = now[i], b = by(m.box, d), lanes = lanesOf(m).map(l => by(l, d));
        if (AXES.some(k => b.min[k] < Math.min(room.min[k], m.box.min[k]) - 1 || b.max[k] > Math.max(room.max[k], m.box.max[k]) + 1)) return false;
        const worse = (moved, was, o, slack, more = 0.5) => { const q = deep(moved, o), had = deep(was, o); return q > slack && q > had + (had > slack ? more : 0.5) && !(lanes.length && had > -1 && q <= Math.max(0, had) + dip); };
        const inLane = (moved, was, o) => { const q = deep(moved, o); return q > 0.5 && q > Math.max(0, deep(was, o)) + 0.5 + dip; };
        if (mods.some(o => worse(b, m.box, o.box, SLACK, NEAR) || lanesOf(o).some(l => inLane(b, m.box, l)) || lanes.some((l, n) => inLane(l, lanesOf(m)[n], o.box)))) return false;
        for (const q of crosses) { if (deep(b, q) > SLACK || lanes.some(l => deep(l, q) > 0.5 + dip)) return false; }
        return true;
      });
    };
    const move = (part, d) => {
      if (stays(part) || AXES.every(k => Math.abs(d[k]) < 0.01)) return;
      for (const i of members.get(part)) {
        const m = now[i];
        now[i] = { ...m, box: by(m.box, d), lanes: lanesOf(m).map(l => by(l, d)), snaps: (m.snaps || []).map(q => ({ ...q, position: Object.fromEntries(AXES.map(k => [k, q.position[k] + d[k]])) })) };
        moves.set(i, d);
      }
    };
    const on = touched(), attachedParts = new Set(modules.map((_, i) => i).filter(i => on.has(find(i)) || used.has(i)).map(partOf));
    const kept = new Set([...used].map(partOf));
    // Those a few metres off
    if (members.size > 1) for (const part of attachedParts) {
      if (kept.has(part)) continue;
      const own = new Set(members.get(part)), off = [];
      for (const { i, c } of grid.doors) {
        if (!own.has(i) || offGrid(c, grid.at, size) >= NEAR) continue;
        const cell = id(...AXES.map(k => Math.round((c[k] - lo[k]) / size[k])));
        if (chosen.has(cell)) { const p = middleOf(cell); off.push(Object.fromEntries(AXES.map(k => [k, p[k] - c[k]]))); }
      }
      if (off.length && off.every(d => AXES.every(k => Math.abs(d[k] - off[0][k]) < 0.5)) && (canMove(part, off[0]) || canMove(part, off[0], undefined, DIP))) move(part, off[0]);
    }
    // Those off the grid
    const cells = cellsOn(grid.at, room, size), { taken, fill, close, need, spreadPast } = cells;
    const starts = start.filter(q => !chosen.has(q));
    /** How far each place is from the closest cross, past all modules but those of the part, which are where d puts them, if given. */
    const marked = new Uint8Array(cells.count);
    const look = (part, goals, d, goal) => {
      const mine = new Set(members.get(part));
      taken.fill(0);
      now.forEach((m, i) => {
        if (mine.has(i) && !d) return;
        fill(d && mine.has(i) ? by(m.box, d) : m.box, SLACK, 1);
        for (const l of lanesOf(m)) fill(d && mine.has(i) ? by(l, d) : l, 0, 1);
      });
      close();
      if (goal !== undefined) taken[goal] = 0;
      need.fill(FAR);
      const from = [...chosen];
      for (const c of chosen) need[c] = 0;
      for (const c of starts) if (!taken[c] && need[c] > 1) { need[c] = 1; from.push(c); }
      for (const g of goals) marked[g] = 1;
      spreadPast(taken, RISE)(from, marked);
      for (const g of goals) marked[g] = 0;
    };
    const wayTo = (goal) => {
      const way = [];
      for (let c = goal, step = 0; need[c] > 0;) {
        way.unshift(c);
        const q = cells.wayBack(c, step, RISE);
        if (q === undefined) break;
        step = q - c; c = q;
      }
      return way;
    };
    const join = (part) => {
      const own = members.get(part);
      const still = stays(part), round = aroundPart(part);
      // (a pier goes to the closest connection point there is; others into a lane only where there is no other)
      const pier = own.some(i => lanesOf(now[i]).length), byLane = pier || round.mods.some(o => lanesOf(o).length);
      for (const [flush, dip] of [...(pier ? [] : [[false, 0]]), ...(byLane ? [[false, DIP]] : []), [true, 0]]) {
        const ways = [];
        for (const i of own) for (const c of (flush ? sidesOf : doorsTo)(now[i], size)) {
          const ends = AXES.map(k => { const near = Math.round((c[k] - lo[k]) / size[k]); return [near - 1, near, near + 1]; });
          for (const x of ends[0]) for (const y of ends[1]) for (const z of ends[2]) {
            if (x < 1 || y < 1 || z < 1 || x > n.x - 2 || y > n.y - 2 || z > n.z - 2) continue;
            const goal = id(x, y, z);
            const p = middleOf(goal), d = Object.fromEntries(AXES.map(k => [k, p[k] - c[k]]));
            if (!still || here(d)) ways.push({ i, goal, d, by: Math.hypot(d.x, d.y, d.z) / 50 });
          }
        }
        if (!ways.length) continue;
        const goals = ways.map(w => w.goal);
        look(part, goals);
        const tries = ways.filter(w => need[w.goal] < FAR).map(w => ({ ...w, cost: need[w.goal] + w.by }));
        let looks = 0;
        for (const { i, goal, d } of tries.sort((a, b) => a.cost - b.cost).slice(0, 200)) {
          if (!canMove(part, d, round, dip)) continue;
          // (the last cross may reach into the box of the module it is at, which can be past its connection point)
          const meets = (way) => way.some(c => { const q = crossBox(middleOf(c), size); return own.some(j => (c !== goal || j !== i) && (deep(by(now[j].box, d), q) > SLACK || lanesOf(now[j]).some(l => deep(by(l, d), q) > 0.5))) || (c === goal && lanesOf(now[i]).some(l => deep(by(l, d), q) > 0.5)); });
          let way = wayTo(goal);
          if (need[goal] && meets(way)) {
            if (looks++ >= 3) break;
            look(part, [goal], d, goal);
            way = need[goal] < FAR ? wayTo(goal) : null;
            const bad = !way || meets(way);
            if (bad) { look(part, goals); continue; }
          }
          for (const c of way) chosen.add(c);
          squareJoints.set(goal, (squareJoints.get(goal) || 0) + 1);
          move(part, d);
          squared.set(part, i);
          if (flush) hulls++;
          return true;
        }
      }
      return false;
    };
    const far = (m) => { const p = Object.fromEntries(AXES.map(k => [k, (m.box.min[k] + m.box.max[k]) / 2])); return Math.min(...[...chosen, ...starts].map(c => { const q = middleOf(c); return AXES.reduce((t, k) => t + Math.abs(p[k] - q[k]) / size[k] * (k === 'y' ? RISE : 1), 0); })); };
    const rest = new Set([...members.keys()].filter(p => !attachedParts.has(p)));
    for (const part of first) if (rest.has(part) && join(part)) rest.delete(part);
    for (let again = true; again && rest.size;) {
      again = false;
      for (const { part } of [...rest].map(part => ({ part, d: Math.min(...members.get(part).map(i => far(now[i]))) })).sort((a, b) => a.d - b.d)) if (join(part)) { rest.delete(part); again = true; }
    }
    return { now, squared, moves: [...moves].map(([i, d]) => ({ i, by: d })), hulls, squareJoints };
  }
}
