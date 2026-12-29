/**
 * The Module Levels layout, after the "Stack - Naked" blueprint: every level holds one type of module,
 * the levels in the order the blueprint has the types, joined by a spine of struct_arg_cross_01.
 *
 * The cross (a 400 m cube) connects on all six faces, and the game's connection points are on a 200 m
 * grid, so everything here is laid out on a grid of crosses:
 * - The spine: the upright column of crosses through the middle, one of them exactly at the middle
 *   (0, 0, 0). No other module may stand in the column.
 * - The arms: on its level, each module has a cross of its own at the end of an arm of crosses from
 *   the spine, at least one long, which keeps it off the spine and off its neighbours. The module is
 *   joined to that cross at one of its connection points: on top of it, at its side, or under it.
 *
 * Levels stand clear above each other where the height allows; else they interlock around the spine
 * (each type still with its arms at a height of its own), and only in a station too big for that do
 * types share a height. Piers come first, at the top, and nothing else is put in their docking lanes.
 *
 * The places of the crosses do not depend on how many there are. The station's own fill them from the
 * middle of the spine outward; `info.missing` tells how many more would complete it, and added ones
 * (items with `added`) go there. Crosses to spare carry on from the spine's lower end.
 */
import { extent, middle } from './spine-layout.js';

const CELL = 400, HALF = CELL / 2;
/** How far models may reach into each other: their hulls stand out a little past their connection points. (Not into a docking lane.) */
const SLACK = 8;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
export const isSpineCross = (macro) => /^struct_arg_cross_01(_macro)?$/i.test(macro || '');

const turn = (v, yaw) => {
  const q = ((Math.round(yaw / 90) % 4) + 4) % 4, { x, y, z } = v;
  return q === 0 ? { x, y, z } : q === 1 ? { x: z, y, z: -x } : q === 2 ? { x: -x, y, z: -z } : { x: -z, y, z: x };
};
const turnBox = (b, yaw) => {
  const p = turn(b.min, yaw), q = turn(b.max, yaw);
  return { min: { x: Math.min(p.x, q.x), y: p.y, z: Math.min(p.z, q.z) }, max: { x: Math.max(p.x, q.x), y: q.y, z: Math.max(p.z, q.z) } };
};
const moveBox = (b, d) => ({ min: { x: b.min.x + d.x, y: b.min.y + d.y, z: b.min.z + d.z }, max: { x: b.max.x + d.x, y: b.max.y + d.y, z: b.max.z + d.z } });
const hits = (a, b, slack = SLACK) => Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > slack &&
  Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > slack && Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z) > slack;
const cellBox = (i, k, j) => ({ min: { x: i * CELL - HALF, y: k * CELL - HALF, z: j * CELL - HALF }, max: { x: i * CELL + HALF, y: k * CELL + HALF, z: j * CELL + HALF } });
const id = (i, k, j) => `${i},${k},${j}`;

/**
 * The ways a module can be joined to a cross: for each connection point and quarter turn, the face of
 * the cross it meets, and where the module's origin, box and docking lanes then are from the cross's middle.
 */
function jointsOf(it) {
  const e = extent(it, 0), o = middle(it, 0);
  const box = { min: { x: o.x - e.x / 2, y: o.y - e.y / 2, z: o.z - e.z / 2 }, max: { x: o.x + e.x / 2, y: o.y + e.y / 2, z: o.z + e.z / 2 } };
  const axial = (n) => Math.abs(n.x) + Math.abs(n.y) + Math.abs(n.z) < 1.01 && Math.max(Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)) > 0.99;
  let snaps = (it.snaps || []).filter(s => axial(s.normal));
  // (one without known connection points stands on its cross)
  if (!snaps.length) snaps = [{ position: { x: o.x, y: box.min.y, z: o.z }, normal: { x: 0, y: -1, z: 0 } }];
  // (hanging under a cross only where there is no other way)
  if (snaps.some(s => s.normal.y < 0.5)) snaps = snaps.filter(s => s.normal.y < 0.5);
  const joints = [], seen = new Set();
  for (const s of snaps) for (const yaw of [0, 90, 180, 270]) {
    const n = turn(s.normal, yaw), p = turn(s.position, yaw), face = { x: -Math.round(n.x), y: -Math.round(n.y), z: -Math.round(n.z) };
    const at = { x: face.x * HALF - p.x, y: face.y * HALF - p.y, z: face.z * HALF - p.z };
    const b = moveBox(turnBox(box, yaw), at), key = JSON.stringify([face, b, it.lanes ? yaw : 0]);
    if (seen.has(key)) continue;
    seen.add(key);
    joints.push({ yaw, face, at, box: b, lanes: (it.lanes || []).map(l => moveBox(turnBox(l, yaw), at)) });
  }
  return joints;
}

/**
 * @param {Array<object>} items as placeSpine's (size and centre: the module's real box, unturned), and in
 *   plan axes from the module's origin, unturned: snaps, its connection points [{ position, normal }];
 *   lanes, a pier's docking lanes as boxes [{ min, max }]
 * @param {{ maxHeight?: number, maxRadius?: number }} [options] the room around the middle: the whole
 *   height, and how far to each side
 * @returns {Map} poses by item key, as placeStationPattern's, around the spine's middle cross at
 *   (0, 0, 0). Its `info`: { exact: true (the poses are already centred), levels: [{ macro, y, count }]
 *   from the top down, mode ('stacked', 'interlocked' or 'shared'), crosses (places for them), spine
 *   (those in the column), missing (how many of the places the station's own crosses leave open),
 *   blockedPiers, unplaced }. Added crosses beyond those missing get no pose
 */
export function placeModuleLevels(items, { maxHeight = 19000, maxRadius = 9500 } = {}) {
  const byIndex = (a, b) => (a.index ?? 0) - (b.index ?? 0);
  const crosses = items.filter(it => isSpineCross(it.macro) && !it.added).sort(byIndex);
  const added = items.filter(it => it.added);
  // One kind per module type, from the blueprint's highest down, the piers' first
  const byMacro = new Map();
  for (const it of items) if (!it.added && !crosses.includes(it)) byMacro.set(it.macro, [...(byMacro.get(it.macro) || []), it]);
  const kinds = [...byMacro].map(([macro, of]) => ({ macro, pier: of.some(it => it.isPier), list: of.sort(byIndex), y: of.reduce((t, it) => t + it.position.y, 0) / of.length }))
    .sort((a, b) => b.pier - a.pier || b.y - a.y || (a.macro < b.macro ? -1 : 1));
  const joints = new Map(kinds.map(k => [k.macro, jointsOf(k.list[0])]));
  const tallest = Math.floor(maxHeight / CELL);

  /** The whole station: how its levels keep apart, how far to the sides its modules may reach, and how many crosses lower each level's arms are, on average, at least. */
  const build = (mode, reach, step = 1) => {
    const cells = new Map(), placed = [], lanes = [], levels = [], poses = new Map(), unplaced = [], own = new Set();
    let blockedPiers = 0, floor = Infinity, top = -Infinity, bottom = Infinity;
    /** The boxes that could be hit at these heights (all of them, by 400 m slice). */
    const slices = new Map();
    const slice = (list, b, what) => { for (let s = Math.floor(b.min.y / CELL); s <= Math.floor(b.max.y / CELL); s++) { const k = `${what}${s}`; if (!slices.has(k)) slices.set(k, []); slices.get(k).push(b); } list.push(b); };
    const free = (b, what, slack = what === 'lane' ? 0 : SLACK) => { for (let s = Math.floor(b.min.y / CELL); s <= Math.floor(b.max.y / CELL); s++) for (const o of slices.get(`${what}${s}`) || []) if (hits(b, o, slack)) return false; return true; };
    const inReach = (b, r) => b.min.x >= -r - 1 && b.max.x <= r + 1 && b.min.z >= -r - 1 && b.max.z <= r + 1;
    /** The crosses of the arm from the spine to (i, j) that are not there yet: along X, then along Z. */
    const armTo = (i, k, j) => {
      const list = [];
      for (let n = 1; n <= Math.abs(i); n++) if (!cells.has(id(Math.sign(i) * n, k, 0))) list.push([Math.sign(i) * n, k, 0]);
      for (let n = 1; n <= Math.abs(j); n++) if (!cells.has(id(i, k, Math.sign(j) * n))) list.push([i, k, Math.sign(j) * n]);
      return list;
    };
    const column = (b) => ({ min: { x: -HALF, y: b.min.y, z: -HALF }, max: { x: HALF, y: b.max.y, z: HALF } });
    /** The best place for one module with its arm at height k, or null: the shortest arm, then nearest the spine, then on the emptier side. */
    const findPlace = (kind, k, r, load, under, mindLanes) => {
      const most = Math.floor(r / CELL);
      let shapes = joints.get(kind.macro).filter(q => q.box.max.y - q.box.min.y <= maxHeight);
      if (under) shapes = shapes.filter(q => q.box.max.y + k * CELL <= floor + SLACK);
      if (!shapes.length || (under && k * CELL + HALF > floor + SLACK)) return null;
      for (let d = 1; d <= 2 * most; d++) {
        let best = null;
        for (let i = -Math.min(d, most); i <= Math.min(d, most); i++) for (const j of d === Math.abs(i) ? [0] : [d - Math.abs(i), Math.abs(i) - d]) {
          if (Math.abs(j) > most || own.has(id(i, k, j))) continue;
          let arm = null;
          for (const q of shapes) {
            const at = { x: i * CELL, y: k * CELL, z: j * CELL }, b = moveBox(q.box, at);
            if (!inReach(b, r)) continue;
            const far = Math.max(Math.abs(b.min.x), Math.abs(b.max.x)) + Math.max(Math.abs(b.min.z), Math.abs(b.max.z));
            const side = DIRS.findIndex(([x, z]) => (Math.abs(i) >= Math.abs(j) ? x === Math.sign(i) && !z : z === Math.sign(j) && !x));
            const score = far + load[side] * 300;
            if (best && score >= best.score - 0.5) continue;
            if (hits(b, column(b)) || !free(b, 'module') || !free(b, 'cross') || (mindLanes && !free(b, 'lane'))) continue;
            arm ??= armTo(i, k, j).map(c => ({ c, b: cellBox(...c) }));
            if (arm.some(a => hits(a.b, b) || !free(a.b, 'module') || (mindLanes && !free(a.b, 'lane')))) continue;
            const ways = q.lanes.map(l => moveBox(l, at));
            if (mindLanes && ways.some(l => hits(l, column(l), 0) || !free(l, 'module', 0) || !free(l, 'cross', 0) || arm.some(a => hits(l, a.b, 0)))) continue;
            best = { score, q, at, b, arm, ways, side, end: id(i, k, j) };
          }
        }
        if (best) return best;
      }
      return null;
    };
    const take = (it, p, k) => {
      if (!cells.has(id(0, k, 0))) { cells.set(id(0, k, 0), [0, k, 0]); slice([], cellBox(0, k, 0), 'cross'); }
      for (const a of p.arm) { cells.set(id(...a.c), a.c); slice([], a.b, 'cross'); }
      slice(placed, p.b, 'module'); own.add(p.end);
      for (const l of p.ways) slice(lanes, l, 'lane');
      top = Math.max(top, p.b.max.y, k * CELL + HALF); bottom = Math.min(bottom, p.b.min.y, k * CELL - HALF);
      poses.set(it.key, { x: p.at.x + p.q.at.x, y: p.at.y + p.q.at.y, z: p.at.z + p.q.at.z, yaw: p.q.yaw > 180 ? p.q.yaw - 360 : p.q.yaw, pitch: 0, roll: 0, flexible: false });
    };
    let last = 1;
    for (const kind of kinds) {
      const queue = [...kind.list];
      const start = mode === 'shared' ? 0 : last - Math.max(1, Math.round((levels.length + 1) * step) - Math.round(levels.length * step));
      // (piers may go further out than the rest: their lanes need the room)
      const r = kind.pier ? maxRadius : reach;
      for (let k = start; queue.length && k > start - 2 * tallest; k--) {
        const load = [0, 0, 0, 0];
        let here = 0;
        // (interlocked: a height that takes only a few of many is left to the others)
        const wanted = mode === 'interlocked' && k > start - 6 ? Math.min(queue.length, 4) : 1;
        const trial = [];
        const first = findPlace(kind, k, r, load, mode === 'stacked', true);
        if (!first) continue;
        if (wanted > 1) {
          // (how many of them this height has room for, without taking it)
          let at = first;
          const saved = { cells: new Map(cells), slices: new Map([...slices].map(([q, l]) => [q, [...l]])), own: new Set(own), placed: placed.length, lanes: lanes.length, top, bottom };
          while (at && trial.length < wanted) { trial.push(at); take(queue[trial.length - 1], at, k); load[at.side]++; at = findPlace(kind, k, r, load, false, true); }
          if (trial.length < wanted) {
            cells.clear(); for (const [q, c] of saved.cells) cells.set(q, c);
            slices.clear(); for (const [q, l] of saved.slices) slices.set(q, l);
            own.clear(); for (const q of saved.own) own.add(q);
            placed.length = saved.placed; lanes.length = saved.lanes; ({ top, bottom } = saved);
            for (let n = 0; n < trial.length; n++) poses.delete(queue[n].key);
            continue;
          }
          queue.splice(0, trial.length); here = trial.length;
        } else { take(queue.shift(), first, k); load[first.side]++; here = 1; }
        while (queue.length) {
          const p = findPlace(kind, k, r, load, mode === 'stacked', true);
          if (!p) break;
          take(queue.shift(), p, k); load[p.side]++; here++;
        }
        levels.push({ macro: kind.macro, y: k * CELL, count: here });
        last = Math.min(last, k);
        // (the next level starts under everything so far)
        if (mode === 'stacked') floor = bottom;
      }
      for (const it of queue) {
        // Not even so: a pier with its lane blocked, or a module left to the caller
        const p = kind.pier ? Array.from({ length: tallest }, (_, n) => start - n).map(k => ({ k, p: findPlace(kind, k, r, [0, 0, 0, 0], false, false) })).find(q => q.p) : null;
        if (p) { take(it, p.p, p.k); levels.push({ macro: kind.macro, y: p.k * CELL, count: 1 }); last = Math.min(last, p.k); blockedPiers++; } else unplaced.push(it);
      }
      if (top - bottom > maxHeight && mode !== 'shared') return null;
    }
    // The spine from its lowest arms to its highest, and which of its crosses is the middle one
    const ks = [...cells.values()].map(c => c[1]);
    const hi = ks.length ? Math.max(...ks) : 0, lo = ks.length ? Math.min(...ks) : 0;
    if (!placed.length) { top = HALF; bottom = -HALF; }
    let mid = Math.max(lo, Math.min(hi, Math.round((top + bottom) / 2 / CELL)));
    const fitsAt = (m) => top - m * CELL <= maxHeight / 2 + 1 && m * CELL - bottom <= maxHeight / 2 + 1;
    const other = [mid, mid - 1, mid + 1].find(m => m >= lo && m <= hi && fitsAt(m));
    mid = other ?? mid;
    for (let k = lo; k <= hi; k++) if (!cells.has(id(0, k, 0))) { cells.set(id(0, k, 0), [0, k, 0]); slice([], cellBox(0, k, 0), 'cross'); }
    return { mode, cells, poses, levels, unplaced, blockedPiers, free, lo, hi, mid, top, bottom, fits: other !== undefined && !unplaced.length };
  };

  let plan = null;
  const reaches = [3000, 5000, maxRadius].filter((r, i, all) => r <= maxRadius && all.indexOf(r) === i);
  // (interlocked no more than it takes: the levels as far apart as there is height for)
  for (const [mode, step] of [['stacked', 1], ['interlocked', 4], ['interlocked', 3], ['interlocked', 2], ['interlocked', 1.75], ['interlocked', 1.5], ['interlocked', 1.25], ['interlocked', 1], ['shared', 1]]) {
    for (const r of reaches) {
      const p = build(mode, r, step);
      if (p?.fits && !(p.blockedPiers && mode !== 'shared')) { plan = p; break; }
      if (mode === 'shared') plan = !plan || (p && p.unplaced.length < plan.unplaced.length) ? p : plan;
    }
    if (plan?.fits) break;
  }

  const out = new Map(), down = plan.mid * CELL;
  for (const [key, p] of plan.poses) out.set(key, { ...p, y: p.y - down });
  // The crosses' places, the spine's first, from the middle outward
  const places = [...plan.cells.values()].sort((a, b) => {
    const side = (c) => Math.abs(c[0]) + Math.abs(c[2]);
    return (side(a) > 0) - (side(b) > 0) || side(a) - side(b) || Math.abs(a[1] - plan.mid) - Math.abs(b[1] - plan.mid) || b[1] - a[1] || a[0] - b[0] || a[2] - b[2];
  });
  const count = places.length;
  if (crosses.length > count) {
    // More than there are places: on from the spine's lower end, each joined to one before it
    const seen = new Set(plan.cells.keys()), queue = [[0, plan.lo, 0]];
    for (let n = 0; n < queue.length && places.length < crosses.length; n++) {
      const [i, k, j] = queue[n];
      for (const c of [[i, k - 1, j], ...DIRS.map(([x, z]) => [i + x, k, j + z])]) {
        const b = cellBox(...c);
        if (seen.has(id(...c)) || Math.max(Math.abs(b.min.x), Math.abs(b.max.x), Math.abs(b.min.z), Math.abs(b.max.z)) > maxRadius || down - b.min.y > maxHeight / 2 + 1) continue;
        seen.add(id(...c));
        if (!plan.free(b, 'module') || !plan.free(b, 'lane')) continue;
        places.push(c); queue.push(c);
      }
    }
  }
  const missing = Math.max(0, count - crosses.length);
  [...crosses, ...added.slice(0, missing)].forEach((it, n) => {
    const c = places[n];
    if (!c) { plan.unplaced.push(it); return; }
    const o = middle(it, 0);
    out.set(it.key, { x: c[0] * CELL - o.x, y: (c[1] - plan.mid) * CELL - o.y, z: c[2] * CELL - o.z, yaw: 0, pitch: 0, roll: 0, flexible: false });
  });
  // What found no place at all: at the edge, for the caller to put where there is room
  for (const it of plan.unplaced) out.set(it.key, { x: maxRadius, y: plan.bottom - down, z: 0, yaw: 0, pitch: 0, roll: 0, flexible: true });
  out.info = {
    exact: true, mode: plan.mode, levels: plan.levels.map(l => ({ ...l, y: l.y - down })), crosses: count,
    spine: plan.hi - plan.lo + 1, missing, blockedPiers: plan.blockedPiers, unplaced: plan.unplaced.length
  };
  return out;
}
