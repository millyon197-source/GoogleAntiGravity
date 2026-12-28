/**
 * The Spinal Tap layout: a central spine with the station's modules branching off it on ribs.
 *
 * The spine is the station's structure, end to end along one axis: upright (Y), or lying (X). Level
 * after level along it, up to four ribs go out from it (upright: ±X and ±Z; lying: ±Z, up and down),
 * each a line of modules. A level holds one kind of module; along the spine, from the top (or +X):
 * piers, half the defense, habitats, production, dock areas, storage, the rest, the other defense,
 * piers. The piers are at the spine's two ends, pointing outward, in pairs on opposite sides, with bare
 * spine beside them where there is room for it: that keeps their docking lanes clear. Structure that
 * the spine has no room for starts the ribs. Given a categoryOrder (the Layers decorator), the kinds
 * between the piers follow it instead, from the bottom up (lying: from -X), each kind in one run,
 * that structure too.
 */

export const norm = (a) => { let d = ((a % 360) + 360) % 360; if (d > 180) d -= 360; return d; };
const RAD = Math.PI / 180;
/** How far from a pier level's middle the next level starts (m): half a docking lane's width, or less where that does not fit. */
const LANE_HALVES = [2000, 1000, 500];
/** Piers that ships dock at from the side (three berths along it), not at the tip. */
const isSidePier = (it) => /harbor_03/i.test(it.macro || '');
const MAX_DEPTH = 12;

/** A module's box (m, plan axes) turned by `yaw`, level. */
export function extent(it, yaw) {
  const s = it.size || { x: 100, y: 100, z: 100 }, c = Math.abs(Math.cos(yaw * RAD)), n = Math.abs(Math.sin(yaw * RAD));
  return { x: c * s.x + n * s.z, y: s.y, z: n * s.x + c * s.z };
}
/** Where a module's box has its middle, from the module's origin (item.centre, at yaw 0), turned by `yaw`. */
export function middle(it, yaw) {
  const o = it.centre || { x: 0, y: 0, z: 0 }, c = Math.cos(yaw * RAD), n = Math.sin(yaw * RAD);
  return { x: o.x * c + o.z * n, y: o.y, z: -o.x * n + o.z * c };
}
// Full rotations (3x3, rows), in X4's order: yaw about Y, then pitch about -X, then roll about -Z
const times = (P, Q) => P.map(row => [0, 1, 2].map(k => row[0] * Q[0][k] + row[1] * Q[1][k] + row[2] * Q[2][k]));
const transposed = (P) => [0, 1, 2].map(i => P.map(row => row[i]));
const turned = (P, v) => { const [x, y, z] = P.map(row => row[0] * v.x + row[1] * v.y + row[2] * v.z); return { x, y, z }; };
function rotationOf({ yaw = 0, pitch = 0, roll = 0 } = {}) {
  const [cy, sy, cp, sp, cr, sr] = [yaw, -pitch, -roll].flatMap(a => [Math.cos(a * RAD), Math.sin(a * RAD)]);
  return times(times([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], [[1, 0, 0], [0, cp, -sp], [0, sp, cp]]), [[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]]);
}
function anglesOf(R) {
  const steep = Math.abs(R[1][2]) > 0.999999;
  return {
    yaw: norm((steep ? Math.atan2(-R[2][0], R[0][0]) : Math.atan2(R[0][2], R[2][2])) / RAD),
    pitch: norm(Math.asin(Math.max(-1, Math.min(1, R[1][2]))) / RAD),
    roll: steep ? 0 : norm(-Math.atan2(R[1][0], R[1][1]) / RAD)
  };
}
/** The yaw that puts a module's long side along a heading (0: +Z, 90: +X). */
export const longAlong = (it, heading) => heading + ((it.size?.z ?? 1) >= (it.size?.x ?? 1) ? 0 : 90);

/** Each pier's mount: the module the plan connects it to. It goes with the pier, as in the blueprint. */
export function mountsOf(piers, items) {
  const mountOf = new Map(), mounts = new Set();
  for (const pier of piers) {
    const m = items.find(it => !it.isPier && !mounts.has(it) &&
      ((pier.predecessor && it.index === pier.predecessor.index) || (it.predecessor && it.predecessor.index === pier.index)));
    if (m) { mountOf.set(pier, m); mounts.add(m); }
  }
  return mountOf;
}

/**
 * A pier turned level to `yaw` and its mount `m` (if any) turned with it: for each, its angles, its
 * place from the pier's origin (d), and its box's size (e) and middle (box) from there.
 */
export function pierWithMount(it, m, yaw) {
  const parts = [{ it, angles: { yaw: norm(yaw), pitch: 0, roll: 0 }, d: { x: 0, y: 0, z: 0 }, e: extent(it, yaw), box: middle(it, yaw) }];
  if (m) {
    // turned about the pier's origin with the pier (which the blueprint may have on its side or
    // upside down: here it is level)
    const T = times(rotationOf({ yaw }), transposed(rotationOf(it.rotation))), R = times(T, rotationOf(m.rotation));
    const d = turned(T, { x: m.position.x - it.position.x, y: m.position.y - it.position.y, z: m.position.z - it.position.z });
    const size = m.size || { x: 100, y: 100, z: 100 }, o = turned(R, m.centre || { x: 0, y: 0, z: 0 });
    parts.push({ it: m, angles: anglesOf(R), d, e: turned(R.map(row => row.map(Math.abs)), size), box: { x: d.x + o.x, y: d.y + o.y, z: d.z + o.z } });
  }
  return parts;
}

/** The items by category, in the given order (categories it does not name last), as [{ category, list }]. */
export function inOrder(items, categoryOrder) {
  const all = [...new Set([...categoryOrder, ...items.map(it => it.category)])];
  return all.map(category => ({ category, list: items.filter(it => it.category === category) })).filter(k => k.list.length);
}

/**
 * @param {Array<object>} items as placeStationPattern's; centre: the middle of the module's box from
 *   its origin, unturned (plan axes; default the origin)
 * @param {{ lying?: boolean, gap?: number, maxHeight?: number, maxRadius?: number }} [options]
 *   lying: the spine along X instead of upright; maxHeight: the station's greatest height;
 *   maxRadius: how far from the middle it may reach sideways; categoryOrder: the kinds' order along
 *   the spine
 * @returns {Map} poses by item key, as placeStationPattern's, around the spine's middle (0, 0, 0)
 */
export function placeSpine(items, { lying = false, gap = 50, maxHeight = 20000, maxRadius = 8000, categoryOrder = null } = {}) {
  // A: along the spine; B: the horizontal ribs' axis; C: the other ribs' axis
  const [A, B, C] = lying ? ['x', 'z', 'y'] : ['y', 'x', 'z'];
  const room = lying ? 2 * maxRadius : maxHeight;
  const limit = { [B]: maxRadius, [C]: lying ? maxHeight / 2 : maxRadius };
  const headingOf = { x: 90, z: 0, y: 0 }; // (a rib going up or down: long sides across the spine)
  const DIRS = [[B, 1], [B, -1], [C, 1], [C, -1]];
  const headingTo = ([axis, sign]) => headingOf[axis] + (sign < 0 ? 180 : 0);

  const tallness = (it) => Math.round((lying ? it.size?.x : it.size?.y) || 0);
  // (alike sizes together, so that a level is not spread out by one big module)
  const byMacro = (a, b) => tallness(b) - tallness(a) || (a.macro < b.macro ? -1 : a.macro > b.macro ? 1 : (a.index ?? 0) - (b.index ?? 0));
  const piers = items.filter(it => it.isPier).sort(byMacro);
  const mountOf = mountsOf(piers, items), mounts = new Set(mountOf.values());
  const of = (...cats) => items.filter(it => !it.isPier && !mounts.has(it) && cats.includes(it.category)).sort(byMacro);

  // --- The spine: as much structure as fits end to end ---
  const spineYaw = (it) => longAlong(it, lying ? 90 : 0);
  const spine = [], surplus = [];
  let spineLength = 0;
  for (const it of of('structure')) {
    const e = extent(it, spineYaw(it))[A];
    if (spineLength + e <= room) { spine.push(it); spineLength += e; } else surplus.push(it);
  }
  const half = (axis) => Math.max(0, ...spine.map(it => extent(it, spineYaw(it))[axis])) / 2;
  const start = { [B]: half(B) + gap, [C]: half(C) + gap };

  // --- The levels ---
  const defense = of('defense');
  const known = ['structure', 'defense', 'habitation', 'production', 'docks', 'storage'];
  const others = items.filter(it => !it.isPier && !mounts.has(it) && !known.includes(it.category)).sort(byMacro);
  const blocks = categoryOrder ? inOrder([
    ...surplus, ...items.filter(it => !it.isPier && !mounts.has(it) && it.category !== 'structure').sort(byMacro)
  ], categoryOrder).map(k => k.list).reverse() : [
    defense.filter((_, i) => i % 2 === 0), of('habitation'), of('production'), of('docks'),
    of('storage'), others, defense.filter((_, i) => i % 2 === 1)
  ];
  // The piers' levels at the two ends (outermost first), as [pier, direction] pairs. Lying, a side pier
  // has its lane along the spine, so it goes alone, on the side where the lane leads off that end.
  const ends = [[], []];
  const deal = (pairs) => ends[ends[0].length <= ends[1].length ? 0 : 1].push(pairs);
  const paired = lying ? piers.filter(it => !isSidePier(it)) : piers;
  if (lying) piers.filter(isSidePier).forEach((it, i) => ends[i % 2].push([[it, [B, i % 2 ? 1 : -1]]]));
  for (let i = 0; i < paired.length; i += 2) {
    const turned = !lying && (i / 2) % 4 > 1;
    deal(paired.slice(i, i + 2).map((it, k) => [it, DIRS[(turned ? 2 : 0) + k]]));
  }

  /** One level: takes modules off the queue, up to `depth` per rib, the ribs filled evenly. */
  const fillLevel = (queue, depth, struts) => {
    const ribs = DIRS.map(dir => ({ dir, list: [], length: 0 }));
    // how far out the C ribs begin: beside the B ribs' modules, so that the two do not meet
    let across = start[C];
    const add = (rib, it, force = false) => {
      const [axis] = rib.dir, yaw = longAlong(it, headingTo(rib.dir)), e = extent(it, yaw);
      const from = axis === B ? start[B] : across;
      if (!force && from + rib.length + e[axis] > limit[axis]) return false;
      rib.list.push({ it, yaw, e });
      rib.length += e[axis] + gap;
      if (axis === B) across = Math.max(across, e[C] / 2 + gap);
      return true;
    };
    for (let i = 0; i < Math.min(4, queue.length) && struts.length; i++) if (add(ribs[i], struts[0])) struts.shift();
    let taken = 0;
    for (let k = 0; k < depth; k++) for (const rib of ribs) if (queue.length && add(rib, queue[0])) { queue.shift(); taken++; }
    if (!taken) add(ribs[0], queue.shift(), true);
    const placed = ribs.flatMap(({ dir, list }) => {
      let at = dir[0] === B ? start[B] : across;
      return list.map(({ it, yaw, e }, k) => { const out = at + e[dir[0]] / 2; at += e[dir[0]] + gap; return { it, yaw, dir, out, k, end: at - gap, a: e[A] }; });
    });
    return { placed, size: Math.max(...placed.map(q => q.a)), reach: Math.max(...placed.map(q => q.end)) };
  };

  /** One level of piers, each with its mount, pointing outward. */
  const pierLevel = (list) => {
    let across = start[C];
    const placed = list.map(([it, dir]) => {
      const [axis, sign] = dir, yaw = longAlong(it, headingTo(dir));
      const parts = pierWithMount(it, mountOf.get(it), yaw);
      const inner = Math.min(...parts.map(q => sign * q.box[axis] - q.e[axis] / 2));
      const outer = Math.max(...parts.map(q => sign * q.box[axis] + q.e[axis] / 2));
      const side = (k) => Math.max(...parts.map(q => Math.abs(q.box[k]) + q.e[k] / 2));
      if (axis === B) across = Math.max(across, side(C) + gap);
      return { it, dir, parts, inner, outer, a: 2 * side(A) };
    });
    for (const q of placed) { q.out = (q.dir[0] === B ? start[B] : across) - q.inner; q.end = q.out + q.outer; }
    return { placed, piers: true, lane: !lying || !isSidePier(list[0][0]), size: Math.max(...placed.map(q => q.a)), reach: Math.max(...placed.map(q => q.end)) };
  };

  // The room between two levels: bare spine beside a pier level whose lane is wider than it
  const between = (a, b, lane) => Math.max(gap, ...[a, b].filter(l => l.lane).map(l => lane - l.size / 2));
  const build = (depth, lane) => {
    const levels = ends[0].map(pierLevel), struts = categoryOrder ? [] : [...surplus];
    for (const block of blocks) {
      const queue = [...block];
      while (queue.length) levels.push(fillLevel(queue, depth, struts));
    }
    while (struts.length) levels.push(fillLevel(struts, depth, []));
    levels.push(...ends[1].map(pierLevel).reverse());
    const gaps = levels.map((l, i) => (i ? between(levels[i - 1], l, lane) : 0));
    const length = levels.reduce((t, l, i) => t + l.size + gaps[i], 0);
    return { levels, gaps, length, reach: Math.max(0, ...levels.filter(l => !l.piers).map(l => l.reach)) };
  };

  // How many modules deep the ribs are: short ribs where the spine is long enough for them; else as
  // deep as keeps the station at least as long as it is wide; else as deep as it takes to fit
  let options = [], fitting = [];
  for (const lane of piers.length ? LANE_HALVES : [0]) {
    options = [];
    for (let d = 1; d <= MAX_DEPTH; d++) options.push(build(d, lane));
    fitting = options.filter(o => o.length <= room);
    if (fitting.length) break;
  }
  const plan = options.slice(0, 3).find(o => o.length <= spineLength)
    || fitting.filter(o => o.reach <= o.length / 2).pop() || fitting[0]
    || options.reduce((a, b) => (b.length < a.length ? b : a));

  // --- Poses ---
  const out = new Map();
  const vec = (axis, v) => ({ x: 0, y: 0, z: 0, [axis]: v });
  // Levels spread over the spine where it is longer; the spine's modules spread over the levels where
  // those are longer
  const span = Math.max(plan.length, spineLength);
  const put = (it, p, yaw, rest) => {
    const o = middle(it, yaw);
    out.set(it.key, { x: p.x - o.x, y: p.y - o.y, z: p.z - o.z, yaw: norm(yaw), pitch: 0, roll: 0, ...rest });
  };
  // (the first and last levels flush with the spine's ends, so that it does not stick out past the piers)
  const spare = plan.levels.length > 1 ? (span - plan.length) / (plan.levels.length - 1) : 0;
  let at = plan.levels.length > 1 ? span / 2 : plan.length / 2;
  plan.levels.forEach((level, l) => {
    at -= plan.gaps[l];
    const a = at - level.size / 2;
    at -= level.size + spare;
    for (const q of level.placed) {
      const [axis, sign] = q.dir;
      if (level.piers) {
        for (const part of q.parts) {
          const p = { ...part.d };
          p[A] += a; p[axis] += sign * q.out;
          out.set(part.it.key, { ...p, ...part.angles, flexible: false, pierSlot: true });
        }
      } else {
        put(q.it, { ...vec(axis, sign * q.out), [A]: a }, q.yaw, { flexible: true, slide: vec(axis, sign), slideOrder: 1 + q.k + l / 1000 });
      }
    }
  });
  const spread = spine.length ? (span - spineLength) / spine.length : 0;
  at = span / 2;
  for (const it of spine) {
    const yaw = spineYaw(it), e = extent(it, yaw)[A], a = at - spread / 2 - e / 2;
    at -= e + spread;
    put(it, vec(A, a), yaw, { flexible: false });
  }
  return out;
}
