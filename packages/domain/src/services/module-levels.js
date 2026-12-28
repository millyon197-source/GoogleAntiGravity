/**
 * The Module Levels layout, after the "Stack - Naked" blueprint: every level holds one type of module,
 * the levels in the order the blueprint has the types from the bottom up.
 *
 * The cross structures (struct_*_cross_01; the Argon one is a 400 m cube) are the separators: every two levels are one
 * cross apart, and so are the modules side by side within a level. The station's own crosses stand in
 * those gaps, first those between the levels (up the tower's axis, touching both), then those within
 * the levels. Gaps without one stay open; `info.missing` tells how many of those between the levels do,
 * and crosses added for them (items with `added`) go there, changing nothing else. Crosses left over make
 * levels of their own at the bottom.
 *
 * What is too tall for one tower goes on in the next, beside it, a cross apart. A station with no room for
 * that has its modules closer together, side by side first. Piers stand past the towers at two sides, pointing
 * outward, at their place in the order: a level between others would have its docking lanes blocked.
 */
import { middle, longAlong, mountsOf, pierWithMount } from './spine-layout.js';

const isSeparator = (it) => /^struct_[a-z]+_cross_01/i.test(it.macro || '');
/** The gaps to try, as [side by side, between levels] in parts of a cross. */
const GAPS = [[1, 1], [0.5, 1], [0.25, 1], [0.125, 1], [0.125, 0.5], [0.125, 0.125]];

/**
 * @param {Array<object>} items as placeSpine's (size and centre: the module's real box, unturned)
 * @param {{ maxHeight?: number, maxRadius?: number }} [options]
 * @returns {Map} poses by item key, as placeStationPattern's. Its `info`: { levels, towers, gap,
 *   separators: { used, gaps }, missing } (gaps: between levels; used: how many of those hold one of the
 *   station's own crosses; missing: how many more would fill them, 0 where the gaps are too small for one).
 *   Added crosses beyond those missing get no pose
 */
export function placeModuleLevels(items, { maxHeight = 19000, maxRadius = 9500 } = {}) {
  const piers = items.filter(it => it.isPier);
  const mountOf = mountsOf(piers, items), mounts = new Set(mountOf.values());
  const added = items.filter(it => it.added);
  const crosses = items.filter(it => isSeparator(it) && !it.added && !mounts.has(it));
  // (how wide and how tall the biggest one is)
  const cross = crosses.length ? Math.max(...crosses.flatMap(it => [it.size.x, it.size.z])) : 400;
  const crossTall = crosses.length ? Math.max(...crosses.map(it => it.size.y)) : 400;
  const byIndex = (a, b) => (a.index ?? 0) - (b.index ?? 0);

  // One kind per module type, from the lowest in the blueprint up
  const kindsOf = (list) => {
    const byMacro = new Map();
    for (const it of list) byMacro.set(it.macro, [...(byMacro.get(it.macro) || []), it]);
    return [...byMacro].map(([macro, of]) => ({ macro, list: of.sort(byIndex), y: of.reduce((t, it) => t + it.position.y, 0) / of.length }))
      .sort((a, b) => a.y - b.y || (a.macro < b.macro ? -1 : 1));
  };
  const kinds = kindsOf(items.filter(it => !it.isPier && !mounts.has(it) && !it.added && !crosses.includes(it)));
  const sides = piers.map((it, i) => {
    const sign = i % 2 ? -1 : 1, parts = pierWithMount(it, mountOf.get(it), longAlong(it, sign * 90));
    const lo = (k) => Math.min(...parts.map(q => q.box[k] - q.e[k] / 2)), hi = (k) => Math.max(...parts.map(q => q.box[k] + q.e[k] / 2));
    return { it, sign, parts, x0: lo('x'), x1: hi('x'), z0: lo('z'), z1: hi('z') };
  });
  const width = Math.max(2000, 2 * (maxRadius - Math.max(0, ...sides.map(s => s.x1 - s.x0 + 50)))), depth = 2 * maxRadius;

  /** One type's levels (more than one where they do not fit side by side), one module on the axis. */
  const levelsOf = ({ macro, list, y }, g) => {
    const sx = Math.max(...list.map(it => it.size.x)), sz = Math.max(...list.map(it => it.size.z)), h = Math.max(...list.map(it => it.size.y));
    const most = (room, s) => Math.max(1, Math.floor((room + g) / (s + g)));
    const nx = Math.min(most(width, sx), Math.max(1, Math.round(Math.sqrt(list.length * (sz + g) / (sx + g)))));
    const per = nx * Math.min(most(depth, sz), Math.ceil(list.length / nx));
    const levels = [];
    for (let i = 0; i < list.length; i += per) {
      const here = list.slice(i, i + per), nz = Math.ceil(here.length / nx), cx = Math.floor((Math.min(nx, here.length) - 1) / 2), cz = Math.floor((nz - 1) / 2);
      const cells = here.map((it, k) => ({ it, x: (k % nx - cx) * (sx + g), z: (Math.floor(k / nx) - cz) * (sz + g) }));
      const has = (x, z) => cells.some(c => Math.abs(c.x - x) < 1 && Math.abs(c.z - z) < 1);
      // the places between neighbours a cross just fits in
      const slots = g < cross - 1 ? [] : cells.flatMap(c => [
        ...(has(c.x + sx + g, c.z) ? [{ x: c.x + (sx + g) / 2, z: c.z }] : []), ...(has(c.x, c.z + sz + g) ? [{ x: c.x, z: c.z + (sz + g) / 2 }] : [])
      ]).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
      levels.push({
        macro, y, h, cells, slots,
        x0: Math.min(...cells.map(c => c.x)) - sx / 2, x1: Math.max(...cells.map(c => c.x)) + sx / 2,
        z0: Math.min(...cells.map(c => c.z)) - sz / 2, z1: Math.max(...cells.map(c => c.z)) + sz / 2
      });
    }
    return levels;
  };

  /** The whole station with these gaps, `spare` crosses in levels of their own. */
  const build = ([side, up], spare) => {
    const g = side * cross, v = up * crossTall;
    const base = spare ? levelsOf({ macro: 'cross', list: crosses.slice(crosses.length - spare), y: -Infinity }, Math.min(g, cross / 8)).map(l => ({ ...l, slots: [] })) : [];
    const levels = [...base, ...kinds.flatMap(k => levelsOf(k, g))];
    const towers = [];
    for (const level of levels) {
      let t = towers[towers.length - 1];
      if (!t || t.h + v + level.h > maxHeight) towers.push(t = { levels: [], h: -v, x0: 0, x1: 0, z0: 0, z1: 0 });
      t.levels.push({ ...level, at: t.h + v });
      t.h += v + level.h;
      for (const k of ['x0', 'z0']) t[k] = Math.min(t[k], level[k]);
      for (const k of ['x1', 'z1']) t[k] = Math.max(t[k], level[k]);
    }
    // The towers side by side, in rows where one row is too wide
    const rows = [];
    for (const t of towers) {
      const w = t.x1 - t.x0, d = t.z1 - t.z0;
      let row = rows[rows.length - 1];
      if (!row || row.w + g + w > width) rows.push(row = { towers: [], w: -g, d: 0 });
      row.towers.push(t); row.w += g + w; row.d = Math.max(row.d, d);
    }
    const deep = rows.reduce((s, r) => s + r.d + g, -g), wide = Math.max(0, ...rows.map(r => r.w));
    let z = -deep / 2;
    for (const r of rows) {
      let x = -r.w / 2;
      for (const t of r.towers) { t.x = x - t.x0; t.z = z + r.d / 2 - (t.z0 + t.z1) / 2; x += t.x1 - t.x0 + g; }
      z += r.d + g;
    }
    const at = (t, y, s) => ({ x: t.x + s.x, y, z: t.z + s.z });
    const between = v < crossTall - 1 ? [] : towers.flatMap(t => t.levels.slice(1).map(l => at(t, l.at - v / 2, { x: 0, z: 0 })));
    const within = towers.flatMap(t => t.levels.flatMap(l => l.slots.map(s => at(t, l.at + l.h / 2, s))));
    // (a cross in a level thinner than itself reaches into the gaps above and below: only where those are free)
    const places = [...between], clear = (p, q) => Math.abs(p.x - q.x) > cross - 1 || Math.abs(p.z - q.z) > cross - 1 || Math.abs(p.y - q.y) > crossTall - 1;
    for (const p of within) if (places.length < crosses.length && places.every(q => clear(p, q))) places.push(p);
    return { g, v, towers, wide, spare, between, places, fits: wide <= width + 1 && deep <= depth + 1 && towers.every(t => t.h <= maxHeight + 1) };
  };
  /** As many crosses in levels of their own as the gaps have no place for. */
  const settle = (gaps) => {
    let plan = build(gaps, 0);
    for (let k = 0; k < 8 && plan.spare + plan.places.length < crosses.length; k++) plan = build(gaps, crosses.length - plan.places.length);
    if (plan.spare + plan.places.length < crosses.length) return build(gaps, crosses.length);
    // (the base level brought a gap more: its cross comes out of the base)
    while (plan.spare > 1) {
      const fewer = build(gaps, plan.spare - 1);
      if (fewer.spare + fewer.places.length < crosses.length) break;
      plan = fewer;
    }
    return plan;
  };
  let plan;
  for (const gaps of GAPS) { plan = settle(gaps); if (plan.fits) break; }

  const out = new Map();
  // (all of it where it belongs, touching: only what does not fit may be moved)
  const put = (it, x, y, z) => {
    const o = middle(it, 0);
    out.set(it.key, { x: x - o.x, y: y - o.y, z: z - o.z, yaw: 0, pitch: 0, roll: 0, flexible: !plan.fits && !isSeparator(it) });
  };
  for (const t of plan.towers) for (const l of t.levels) for (const c of l.cells) put(c.it, t.x + c.x, l.at + l.h / 2, t.z + c.z);
  const free = crosses.slice(0, crosses.length - plan.spare);
  free.forEach((it, i) => put(it, plan.places[i].x, plan.places[i].y, plan.places[i].z));

  // The added ones in the gaps between the levels that are left
  const open = plan.between.slice(free.length);
  added.slice(0, open.length).forEach((it, i) => put(it, open[i].x, open[i].y, open[i].z));

  // The piers of each side next to each other, each at the height its type has in the order
  const top = Math.max(0, ...plan.towers.map(t => t.h));
  const heightOf = (it) => {
    const above = plan.towers.flatMap(t => t.levels).find(l => l.y >= it.position.y);
    return above ? above.at + above.h / 2 : top;
  };
  for (const sign of [1, -1]) {
    const list = sides.filter(s => s.sign === sign);
    let z = -(list.reduce((t, s) => t + s.z1 - s.z0 + 50, -50)) / 2;
    for (const s of list) {
      const x = sign > 0 ? plan.wide / 2 + 50 - s.x0 : -(plan.wide / 2 + 50) - s.x1, y = heightOf(s.it);
      for (const q of s.parts) out.set(q.it.key, { x: x + q.d.x, y: y + q.d.y, z: z - s.z0 + q.d.z, ...q.angles, flexible: false, pierSlot: true });
      z += s.z1 - s.z0 + 50;
    }
  }
  out.info = {
    levels: plan.towers.reduce((t, w) => t + w.levels.length, 0), towers: plan.towers.length, gap: plan.v, sideGap: plan.g,
    missing: open.length,
    separators: { used: Math.min(free.length, plan.between.length), gaps: plan.towers.reduce((t, w) => t + w.levels.length - 1, 0) }
  };
  return out;
}
