/**
 * Station patterns: what a blueprint's layout is made of, measured from the blueprint, and a layout
 * that builds a station from them.
 *
 * Five patterns (the Radial Pattern decorator's four, and the Row Pattern decorator's rows):
 *  - spokes:   the base frame (structure, dock areas) on radial spokes around a vertical axis, with
 *              the piers at the spoke ends (e.g. A600: 8 spokes, 45° apart, every 800 m)
 *  - helix:    a central column of habitats, one per level, each level turned a little further
 *              than the one below, with production arms that turn with their level
 *  - symmetry: the arms repeated around the axis (point symmetry: 2 arms = a half turn)
 *  - ring:     storage in a ring one level below the docks' base level
 *  - linear:   straight rows instead of the radial four: a structure spine along one direction with
 *              copies a fixed step apart, and rows of production and habitats in layers above and
 *              below it (e.g. Prod Max: rows along X every 400 m, habitats 1 km over a spine). It
 *              replaces the radial patterns: a layout is one or the other
 *
 * Everything here is in plan (X4) coordinates: x, y, z as in the construction plan, yaw in degrees.
 * A point's heading is atan2(x, z): turning a module by +yaw about the axis adds yaw to its heading.
 *
 * Modules given to detectStationPatterns / placeStationPattern are plain objects:
 *   { key, macro, category, isPier, position: {x,y,z}, rotation: {yaw,pitch,roll}, size?: {x,y,z} }
 * category is getModuleCategory's ('docks', 'structure', 'habitation', 'production', 'storage', 'defense').
 */
import { placeSpine, middle, inOrder } from './spine-layout.js';
import { placeRadialLayers } from './radial-layers.js';

const TOL = 30;
/** The fewest modules that make a row (the linear pattern). */
const MIN_ROW = 2;
/** The fewest modules in a row its layer's height and pitch are measured from: a pair's one gap says little. */
const MIN_MEASURED_ROW = 4;

const norm = (a) => { let d = ((a % 360) + 360) % 360; if (d > 180) d -= 360; return d; };
const heading = (x, z) => Math.atan2(x, z) * 180 / Math.PI;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mode = (xs, step = 1) => { const c = new Map(); for (const x of xs) { const k = Math.round(x / step) * step; c.set(k, (c.get(k) || 0) + 1); } let best = null, n = 0; for (const [k, v] of c) if (v > n) { best = k; n = v; } return best; };
/** The median of angles that may wrap (all near one value). */
const angleMedian = (as) => { if (!as.length) return null; const ref = as[0]; return norm(ref + median(as.map(a => norm(a - ref)))); };
const yawOf = (m) => m.rotation?.yaw || 0;
const isDockArea = (m) => m.category === 'docks' && !m.isPier;
const isVerticalStructure = (m) => /vertical/i.test(m.macro || '');

/**
 * The A600 blueprint's patterns: the values used where a blueprint lacks a pattern.
 */
export const DEFAULT_STATION_PATTERN = Object.freeze({
  axis: { x: 0, z: 0 },
  baseY: 0,
  spokes: { present: false, count: 8, angleStep: 45, startHeading: 0, radii: [800, 1400, 2200, 3000, 3800, 4600, 5400], step: 800, pierGap: 600, hubDock: true, yawOffsets: {}, pierYawOffsets: {} },
  helix: { present: false, levels: 17, levelHeight: 400, twist: 5, firstLevel: 1200, baseYaw: 0, arms: 2, armHeadings: [180, 0], perArm: 5, armStart: 1300, armPitch: 1000, prodYawOffset: 180, spineStart: 600, spineStep: 1600, verticalOffsets: [600] },
  symmetry: { present: false, order: 2, rot90: 0, rot180: 0, mirrorX: 0, mirrorZ: 0, outliers: [] },
  ring: { present: false, drop: 1000, radius: 1400, count: 8, centre: true },
  // (the rows' values where a blueprint lacks them: Prod Max's)
  linear: {
    present: false, direction: 90, step: 400, rows: 0, inRows: 0, total: 0, spineLength: 12800, centre: { x: 0, z: 0 },
    layers: {
      structure: { above: null, below: null, pitch: 400, yawOffset: -90 },
      production: { above: 600, below: -600, pitch: 800, yawOffset: -90 },
      habitation: { above: 1000, below: null, pitch: 400, yawOffset: -90 }
    }
  }
});

const clone = (o) => JSON.parse(JSON.stringify(o));

/**
 * Measure a blueprint's patterns. Each pattern has `present` (found in this blueprint) and its
 * values: measured when present, else DEFAULT_STATION_PATTERN's (A600's).
 * @param {Array<object>} modules plain plan modules (see the file header)
 * @returns {object} { axis, baseY, spokes, helix, symmetry, ring }
 */
export function detectStationPatterns(modules) {
  const out = clone(DEFAULT_STATION_PATTERN);
  const M = (modules || []).filter(m => m && m.position);
  if (M.length === 0) return out;

  // The axis: the habitats' column when there is one, else the middle of the footprint
  const habs = M.filter(m => m.category === 'habitation');
  const cols = new Map();
  for (const h of habs) { const k = `${Math.round(h.position.x / 50)},${Math.round(h.position.z / 50)}`; (cols.get(k) || cols.set(k, []).get(k)).push(h); }
  const column = [...cols.values()].sort((a, b) => b.length - a.length)[0];
  if (column && column.length >= 3) {
    out.axis = { x: median(column.map(m => m.position.x)), z: median(column.map(m => m.position.z)) };
  } else {
    const xs = M.map(m => m.position.x), zs = M.map(m => m.position.z);
    out.axis = { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 };
  }
  const ax = out.axis.x, az = out.axis.z;
  const R = M.map(m => ({ m, x: m.position.x - ax, y: m.position.y, z: m.position.z - az }));
  for (const r of R) { r.r = Math.hypot(r.x, r.z); r.h = heading(r.x, r.z); }

  // The base level: where most docks and structure are
  const frameYs = R.filter(r => r.m.category === 'docks' || r.m.category === 'structure').map(r => r.y);
  out.baseY = frameYs.length ? mode(frameYs, 10) : Math.min(...R.map(r => r.y));
  const atBase = (r) => Math.abs(r.y - out.baseY) < 50;

  // Symmetry about the axis
  const matches = (f) => {
    const miss = [];
    for (const r of R) {
      const [x, z] = f(r.x, r.z);
      if (!R.some(o => o.m.macro === r.m.macro && Math.abs(o.x - x) < TOL && Math.abs(o.z - z) < TOL && Math.abs(o.y - r.y) < TOL)) miss.push(r.m);
    }
    return { frac: (R.length - miss.length) / R.length, miss };
  };
  const rot90 = matches((x, z) => [-z, x]), rot180 = matches((x, z) => [-x, -z]);
  const mirX = matches((x, z) => [-x, z]), mirZ = matches((x, z) => [x, -z]);
  const order = rot90.frac >= 0.9 ? 4 : rot180.frac >= 0.9 ? 2 : 1;
  out.symmetry = {
    present: order > 1,
    order: order > 1 ? order : DEFAULT_STATION_PATTERN.symmetry.order,
    rot90: rot90.frac, rot180: rot180.frac, mirrorX: mirX.frac, mirrorZ: mirZ.frac, total: R.length,
    outliers: (order === 4 ? rot90.miss : rot180.miss).map(m => m.index ?? m.key)
  };

  // Spokes: the base frame's headings, equally spaced
  const frame = R.filter(r => atBase(r) && r.r > 300 && (r.m.category === 'structure' || r.m.isPier));
  const hc = new Map();
  for (const r of frame) { const k = Math.round(norm(r.h)); hc.set(k, (hc.get(k) || 0) + 1); }
  const spokeHeadings = [...hc.entries()].filter(([, n]) => n >= 2).map(([h]) => h).sort((a, b) => a - b);
  const n = spokeHeadings.length;
  const equal = n >= 3 && spokeHeadings.every((h, i) => {
    const d = i < n - 1 ? spokeHeadings[i + 1] - h : spokeHeadings[0] + 360 - h;
    return Math.abs(d - 360 / n) < 2;
  });
  if (equal) {
    const s = out.spokes;
    s.present = true;
    s.count = n;
    s.angleStep = 360 / n;
    s.startHeading = ((spokeHeadings[0] % s.angleStep) + s.angleStep) % s.angleStep;
    const struct = frame.filter(r => r.m.category === 'structure');
    const rc = new Map();
    for (const r of struct) { const k = Math.round(r.r / 50) * 50; rc.set(k, (rc.get(k) || 0) + 1); }
    s.radii = [...rc.entries()].filter(([, c]) => c >= n * 0.75).map(([k]) => k).sort((a, b) => a - b);
    const diffs = s.radii.slice(1).map((r, i) => r - s.radii[i]);
    if (diffs.length) s.step = mode(diffs, 50);
    const gaps = [];
    for (const p of frame.filter(r => r.m.isPier)) {
      const inner = struct.filter(r => Math.abs(norm(r.h - p.h)) < 3 && r.r < p.r).map(r => r.r);
      if (inner.length) gaps.push(p.r - Math.max(...inner));
    }
    if (gaps.length) s.pierGap = median(gaps);
    s.hubDock = R.some(r => isDockArea(r.m) && atBase(r) && r.r < 100);
    const yawOff = (list) => { const by = {}; for (const r of list) (by[r.m.macro] ||= []).push(norm(yawOf(r.m) - r.h)); const o = {}; for (const [k, v] of Object.entries(by)) o[k] = angleMedian(v); return o; };
    s.yawOffsets = yawOff(struct);
    s.pierYawOffsets = yawOff(frame.filter(r => r.m.isPier));
  }

  // The column (habitats on the axis) and its production arms
  const colHabs = R.filter(r => r.m.category === 'habitation' && r.r < 100 && r.y > out.baseY + 50).sort((a, b) => a.y - b.y);
  if (colHabs.length >= 2) {
    const h = out.helix;
    h.levels = colHabs.length;
    h.levelHeight = median(colHabs.slice(1).map((r, i) => r.y - colHabs[i].y));
    h.twist = median(colHabs.slice(1).map((r, i) => norm(yawOf(r.m) - yawOf(colHabs[i].m))));
    h.firstLevel = colHabs[0].y - out.baseY;
    h.baseYaw = norm(yawOf(colHabs[0].m));
    h.present = Math.abs(h.twist) >= 0.5;
    const levelOf = (y) => colHabs.find(c => Math.abs(c.y - y) < 50);
    const prods = R.filter(r => r.m.category === 'production' && levelOf(r.y));
    if (prods.length) {
      const ah = new Map();
      for (const p of prods) { p.arm = norm(Math.round(norm(p.h - yawOf(levelOf(p.y).m)) / 5) * 5); ah.set(p.arm, (ah.get(p.arm) || 0) + 1); }
      const arms = [...ah.entries()].filter(([, c]) => c >= colHabs.length / 2).sort((a, b) => b[1] - a[1]).map(([a]) => a);
      if (arms.length) {
        h.arms = arms.length;
        h.armHeadings = arms;
        const perArm = [], pitches = [];
        for (const c of colHabs) for (const a of arms) {
          const rs = prods.filter(p => p.arm === a && Math.abs(p.y - c.y) < 50).map(p => p.r).sort((x, y) => x - y);
          if (rs.length) perArm.push(rs.length);
          rs.slice(1).forEach((r, i) => pitches.push(r - rs[i]));
        }
        h.perArm = Math.round(median(perArm));
        h.armStart = Math.min(...prods.map(p => p.r));
        if (pitches.length) h.armPitch = median(pitches);
        h.prodYawOffset = angleMedian(prods.map(p => norm(yawOf(p.m) - yawOf(levelOf(p.y).m) - p.arm)));
      }
    }
    const spine = R.filter(r => r.m.category === 'storage' && r.r < 100 && r.y > out.baseY + 50).sort((a, b) => a.y - b.y);
    if (spine.length) {
      h.spineStart = spine[0].y - colHabs[0].y;
      if (spine.length > 1) h.spineStep = median(spine.slice(1).map((r, i) => r.y - spine[i].y));
    }
    const vert = R.filter(r => r.m.category === 'structure' && r.r < 100 && r.y > out.baseY + 50 && r.y < colHabs[0].y);
    if (vert.length) h.verticalOffsets = vert.map(r => r.y - out.baseY).sort((a, b) => a - b);
    // A column without the twist is not the pattern: A600's values, as for any missing pattern
    if (!h.present) out.helix = clone(DEFAULT_STATION_PATTERN.helix);
  }

  // Storage in a ring below the base level
  // (on one level, the ones off the axis all about the same distance from it)
  const below = R.filter(r => r.m.category === 'storage' && r.y < out.baseY - 50);
  const ringY = below.length ? mode(below.map(r => r.y), 10) : null;
  const onRing = below.filter(r => Math.abs(r.y - ringY) < 50);
  const outer = onRing.filter(r => r.r >= 100);
  const ringR = outer.length ? median(outer.map(r => r.r)) : 0;
  if (onRing.length >= 3 && outer.length >= 2 && outer.every(r => Math.abs(r.r - ringR) <= ringR * 0.15)) {
    const g = out.ring;
    g.present = true;
    g.drop = out.baseY - ringY;
    g.centre = onRing.some(r => r.r < 100);
    g.radius = ringR;
    g.count = outer.length;
  }
  // Measured values to whole metres and tenths of a degree
  const m1 = (x) => Math.round(x), d1 = (x) => Math.round(x * 10) / 10;
  const s = out.spokes, h = out.helix, g = out.ring;
  s.step = m1(s.step); s.pierGap = m1(s.pierGap); s.startHeading = d1(s.startHeading);
  for (const o of [s.yawOffsets, s.pierYawOffsets]) for (const k of Object.keys(o)) o[k] = d1(o[k]);
  h.levelHeight = m1(h.levelHeight); h.twist = d1(h.twist); h.firstLevel = m1(h.firstLevel); h.baseYaw = d1(h.baseYaw);
  h.armStart = m1(h.armStart); h.armPitch = m1(h.armPitch); h.prodYawOffset = d1(h.prodYawOffset);
  h.spineStart = m1(h.spineStart); h.spineStep = m1(h.spineStep); h.verticalOffsets = h.verticalOffsets.map(m1);
  g.drop = m1(g.drop); g.radius = m1(g.radius);
  out.axis = { x: d1(out.axis.x), z: d1(out.axis.z) };
  out.linear = detectLinearRows(M);
  return out;
}

/** The rows along one direction (degrees): their step, the rows, and how many modules are in them; null without any. */
function rowsAlong(M, dir) {
  const h = dir * Math.PI / 180, ux = Math.sin(h), uz = Math.cos(h);
  const U = (q) => q.x * ux + q.z * uz, V = (q) => -q.x * uz + q.z * ux;
  const lines = new Map();
  for (const m of M) { const k = `${m.category}|${Math.round(m.position.y / 40)}|${Math.round(V(m.position) / 40)}`; (lines.get(k) || lines.set(k, []).get(k)).push(m); }
  const cand = [];
  for (const ms of lines.values()) {
    if (ms.length < MIN_ROW) continue;
    const us = ms.map(m => U(m.position)).sort((a, b) => a - b);
    const g = us.slice(1).map((u, i) => u - us[i]).filter(d => d > 100);
    if (g.length >= MIN_ROW - 1) cand.push({ ms, us, g });
  }
  const gaps = cand.flatMap(r => r.g);
  if (!gaps.length) return null;
  const first = mode(gaps, 10);
  const fits = (c) => gaps.filter(d => Math.abs(d / c - Math.round(d / c)) * c < 25).length / gaps.length;
  // the largest step most gaps are a multiple of
  const step = [first, first / 2, first / 4].find(c => c >= 150 && fits(c) >= 0.7) || first;
  const onStep = (d) => Math.abs(d / step - Math.round(d / step)) * step < 25;
  const rows = cand.filter(r => r.g.filter(onStep).length / r.g.length >= 0.7).map(r => ({
    category: r.ms[0].category, y: median(r.ms.map(m => m.position.y)), v: median(r.ms.map(m => V(m.position))),
    u0: r.us[0], u1: r.us[r.us.length - 1], n: r.ms.length, pitch: mode(r.g, 10), yawOffset: mode(r.ms.map(m => norm(yawOf(m) - dir)), 5)
  }));
  const inRows = rows.reduce((t, r) => t + r.n, 0);
  return { dir, step, rows, inRows };
}

/**
 * The rows of a blueprint: the direction that puts the most modules in rows (of those same-macro
 * modules on one level commonly line up along, and the ones square to them), the step their spacing
 * is a multiple of, and the rows (MIN_ROW or more of a category on one level and one line, mostly on
 * the step). Present when at least half the modules are in such rows. Each
 * category's layer: how far above and below the nearest structure row (the spine) its rows are,
 * their usual pitch, and how the modules turn from the row's direction; measured from the rows of
 * MIN_MEASURED_ROW or more, the defaults where there are none.
 */
function detectLinearRows(M) {
  const out = clone(DEFAULT_STATION_PATTERN.linear);
  const hs = [];
  const byMacro = new Map();
  for (const m of M) (byMacro.get(m.macro) || byMacro.set(m.macro, []).get(m.macro)).push(m);
  for (const ms of byMacro.values()) for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
    const a = ms[i].position, b = ms[j].position;
    if (Math.abs(a.y - b.y) > TOL) continue;
    const dx = b.x - a.x, dz = b.z - a.z;
    if (Math.hypot(dx, dz) < 200) continue;
    hs.push(((heading(dx, dz) % 180) + 180) % 180);
  }
  if (!hs.length) return out;
  // the common directions (to 5°), the one with the most aligned pairs first (it wins a tie)
  const bins = new Map();
  for (const a of hs) { const k = (Math.round(a / 5) * 5) % 180; bins.set(k, (bins.get(k) || 0) + 1); }
  const common = [...bins].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k);
  let best = null;
  for (const d of common.flatMap(a => [a, (a + 90) % 180])) {
    const r = rowsAlong(M, d);
    if (r && (!best || r.inRows > best.inRows)) best = r;
  }
  if (!best) return out;
  const { dir, step, rows, inRows } = best;
  out.rows = rows.length; out.inRows = inRows; out.total = M.length;
  out.present = rows.length >= 2 && inRows / M.length >= 0.5;
  const xs = M.map(m => m.position.x), zs = M.map(m => m.position.z);
  out.centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 };
  // (without the rows, the direction and step stay the defaults: a few rows say little)
  if (!out.present) return out;
  out.direction = dir; out.step = step;
  const measured = rows.filter(r => r.n >= MIN_MEASURED_ROW);
  const spines = measured.filter(r => r.category === 'structure');
  if (spines.length) out.spineLength = Math.round(Math.max(...spines.map(r => r.u1 - r.u0)));
  for (const cat of new Set(measured.map(r => r.category))) {
    const mine = measured.filter(r => r.category === cat);
    const L = out.layers[cat] || (out.layers[cat] = { above: null, below: null, pitch: step, yawOffset: -90 });
    L.pitch = mode(mine.flatMap(r => Array(r.n).fill(r.pitch)), 10);
    L.yawOffset = mode(mine.flatMap(r => Array(r.n).fill(r.yawOffset)), 5);
    if (cat === 'structure') continue;
    // how far above / below the nearest spine that shares its stretch of the row
    const dys = mine.map(r => {
      const s = spines.filter(q => Math.abs(q.v - r.v) < 1000 && Math.min(q.u1, r.u1) - Math.max(q.u0, r.u0) > -step)
        .sort((a, b) => Math.abs(a.y - r.y) - Math.abs(b.y - r.y))[0];
      return s ? Math.round(r.y - s.y) : null;
    }).filter(d => d !== null && d !== 0);
    if (!spines.length) continue; // nothing to measure the heights from
    const up = dys.filter(d => d > 0), down = dys.filter(d => d < 0);
    L.measured = true; // (the blueprint's own heights, not the defaults)
    L.above = up.length ? mode(up, 10) : null;
    L.below = down.length ? mode(down, 10) : null;
  }
  return out;
}

/**
 * Short labels of what a blueprint's patterns are, for the decorator's elements.
 * @param {object} p detectStationPatterns' result
 * @returns {{ spokes: string, helix: string, symmetry: string, ring: string, linear: string }}
 */
export function describeStationPatterns(p) {
  const r = (x) => Math.round(x);
  const s = p.spokes, h = p.helix, y = p.symmetry, g = p.ring, l = p.linear || DEFAULT_STATION_PATTERN.linear;
  const layer = (c, word) => { const L = l.layers?.[c]; if (!L || (l.present && !L.measured)) return null; const at = [L.above != null ? `${r(L.above)} m above` : null, L.below != null ? `${r(-L.below)} m below` : null].filter(Boolean).join(' and '); return at ? `${word} ${at}` : null; };
  const layers = [layer('habitation', 'habitats'), layer('production', 'production')].filter(Boolean).join(', ');
  return {
    linear: l.present ? `${l.inRows} of ${l.total} modules in ${l.rows} rows, every ${r(l.step)} m${layers ? `; ${layers} the spine` : ''}` : `not seen (uses rows every ${r(l.step)} m${layers ? `, ${layers} the spine` : ''})`,
    spokes: s.present ? `${s.count} spokes, ${r(s.angleStep)}° apart, every ${r(s.step)} m; piers ${r(s.pierGap)} m past the ends` : `not seen (uses ${s.count} × ${r(s.angleStep)}°, ${r(s.step)} m)`,
    helix: h.present ? `${h.levels} levels ${r(h.levelHeight)} m apart, ${+h.twist.toFixed(1)}° per level; ${h.arms} arm${h.arms === 1 ? '' : 's'} of ${h.perArm}, ${r(h.armPitch)} m apart` : `not seen (uses ${+h.twist.toFixed(1)}° per ${r(h.levelHeight)} m level)`,
    symmetry: y.present ? `${y.order === 4 ? 'quarter' : 'half'} turn about the axis: ${y.total - y.outliers.length} of ${y.total} modules${y.outliers.length ? ` (no partner: #${y.outliers.join(', #')})` : ''}` : `not seen (uses a ${y.order === 4 ? 'quarter' : 'half'} turn)`,
    ring: g.present ? `${g.count + (g.centre ? 1 : 0)} storage ${r(g.drop)} m below the docks, ring of ${g.count} at ${r(g.radius)} m` : `not seen (uses ${g.count} at ${r(g.radius)} m, ${r(g.drop)} m below)`
  };
}

/**
 * A layout from the patterns: the docks' base frame on spokes (or a plain ring), piers at the spoke
 * ends, the habitats in a column turned by the twist per level, production in arms on each level,
 * defense on arms between them, storage in a ring below the base and in the column. Coordinates are relative to
 * the axis (x = z = 0) and the base level (y = 0); the caller moves the station into place.
 *
 * Where the blueprint has the spokes (patterns.spokes.present), each frame module and pier keeps its
 * blueprint pose relative to the axis and base level, so the blueprint's frame is rebuilt as it was.
 *
 * @param {Array<object>} items plain modules with size (see the file header); position/rotation are
 *   the blueprint's, used for order and, with spokes in the blueprint, for radii
 * @param {object} patterns detectStationPatterns' result
 * @param {{ spokes?: boolean, helix?: boolean, symmetry?: boolean, ring?: boolean, linear?: boolean }} features
 *   (linear: the rows instead; the radial four are then not used. linearFresh: the rows laid out
 *   anew even where the blueprint has them, with the blueprint's own direction, step and layers)
 * @param {{ gap?: number, maxHeight?: number }} [options] maxHeight: the most the column's levels may
 *   rise above the base (the plot's room), default 20 km; maxRadius: how far out the station may
 *   reach (the base frame's rings stop short of it by the longest pier, then continue on a level
 *   below; the arms multiply rather than pass it), default 8 km; categoryOrder: the kinds of module
 *   in the Layers order (default none: the pattern's own arrangement). With it every layout puts the
 *   kinds one above the other in that order, the first at the bottom, and is laid out anew even where
 *   the blueprint has the pattern; the items then need their real boxes (size and centre)
 * @returns {Map<any, {x:number,y:number,z:number,yaw:number,pitch:number,roll:number,flexible:boolean,slide?:object,slideOrder?:number}>}
 *   by item key; flexible: not taken from the blueprint, so free to slide outward when it overlaps;
 *   slide (the rows layout): the direction to slide in (plan coordinates) instead of out from the
 *   axis, slideOrder the order to settle in (smallest first); pierSlot (the rows layout): a pier (or
 *   its mount) put where the layout chose, not where the blueprint has it, so free to move to keep
 *   its docking corridors clear
 */
export function placeStationPattern(items, patterns, features = {}, { gap = 50, maxHeight = 20000, maxRadius = 8000, categoryOrder = null } = {}) {
  if (features.spineUpright || features.spineLying) return placeSpine(items, { lying: !!features.spineLying, gap, maxHeight, maxRadius, categoryOrder });
  const P = patterns || clone(DEFAULT_STATION_PATTERN);
  if (features.linear || features.linearFresh) return placeLinearRows(items, P, { gap, maxRadius, fresh: !!features.linearFresh, categoryOrder });
  if (categoryOrder) return placeRadialLayers(items, P, features, { categoryOrder, gap, maxHeight, maxRadius });
  const S = P.spokes, H = P.helix, G = P.ring;
  const out = new Map();
  const ax = P.axis?.x || 0, az = P.axis?.z || 0, by = P.baseY || 0;
  const rel = (it) => { const x = it.position.x - ax, z = it.position.z - az; return { x, y: it.position.y - by, z, r: Math.hypot(x, z), h: heading(x, z) }; };
  const put = (it, x, y, z, yaw) => out.set(it.key, { x, y, z, yaw: norm(yaw), pitch: it.rotation?.pitch || 0, roll: it.rotation?.roll || 0 });
  const putPolar = (it, r, y, h, yaw) => put(it, r * Math.sin(h * Math.PI / 180), y, r * Math.cos(h * Math.PI / 180), yaw);
  const size = (it) => it.size || { x: 100, y: 100, z: 100 };
  // A module's length along a direction `off` degrees from its own forward (+z)
  const along = (it, off) => { const s = size(it), a = off * Math.PI / 180; return Math.abs(Math.cos(a)) * s.z + Math.abs(Math.sin(a)) * s.x; };

  const piers = items.filter(it => it.isPier);
  const docks = items.filter(isDockArea);
  const structure = items.filter(it => it.category === 'structure');
  // As many vertical structures under the column as the pattern has there; any others join the frame
  const allVertical = structure.filter(isVerticalStructure).sort((a, b) => rel(a).r - rel(b).r || rel(a).y - rel(b).y);
  const vertical = allVertical.slice(0, Math.max(1, (patterns?.helix?.verticalOffsets || []).length));
  const habs = items.filter(it => it.category === 'habitation');
  const prods = items.filter(it => it.category === 'production');
  const stores = items.filter(it => it.category === 'storage');
  const defense = items.filter(it => it.category === 'defense');
  const rest = items.filter(it => !it.isPier && !['docks', 'structure', 'habitation', 'production', 'storage', 'defense'].includes(it.category));

  // --- The base frame (y = 0) ---
  const hubDock = S.hubDock && docks.length ? [...docks].sort((a, b) => rel(a).r - rel(b).r)[0] : null;
  if (hubDock) put(hubDock, 0, 0, 0, hubDock.rotation?.yaw || 0);
  // (dock areas first, so they stay on the base level: the levels below are for structure)
  const byR = (a, b) => rel(a).r - rel(b).r || rel(a).h - rel(b).h;
  const frameDocks = docks.filter(d => d !== hubDock).sort(byR);
  const frameStructure = structure.filter(it => !vertical.includes(it)).sort(byR);
  const frame = S.present ? [...frameStructure, ...frameDocks].sort(byR) : [...frameDocks, ...frameStructure];
  const N = features.spokes ? Math.max(1, S.count) : 0;
  const spokeHeading = (j) => S.startHeading + j * S.angleStep;
  const nearestSpoke = (h) => ((Math.round(norm(h - S.startHeading) / S.angleStep) % N) + N) % N;
  const spokeEnd = new Array(Math.max(N, 1)).fill(0), spokeOuter = new Array(Math.max(N, 1)).fill(0);
  const yawFor = (it, h, offsets) => h + (offsets?.[it.macro] ?? 0);
  // c of the N spokes: spread evenly round the axis with point symmetry, else the first c in turn
  const spread = (c) => features.symmetry
    ? [...new Set([...Array(c).keys()].map(q => Math.round(q * N / c) % N))]
    : [...Array(Math.min(c, N)).keys()];
  // All N spokes, the evenly spread ones first (2 → opposite, 4 → a cross, ...)
  const balancedOrder = () => { const o = []; for (const c of [2, 4, 8, N]) for (const j of spread(Math.min(c, N))) if (!o.includes(j)) o.push(j); for (let j = 0; j < N; j++) if (!o.includes(j)) o.push(j); return o; };
  let frameOuter = 0, frameBottom = 0;
  // The frame stops short of maxRadius by the longest pier, so the piers past its ends fit too
  const longestPier = Math.max(0, ...piers.map(it => along(it, S.pierYawOffsets?.[it.macro] ?? 0)));
  const frameLimit = Math.max(S.radii[0] || 800, maxRadius - (piers.length ? longestPier + 300 + gap : 0));
  if (N > 0) {
    if (S.present) {
      // As in the blueprint, relative to the axis and the base level
      for (const it of frame) {
        const r = rel(it), j = nearestSpoke(r.h);
        put(it, r.x, r.y, r.z, it.rotation?.yaw || 0);
        spokeEnd[j] = Math.max(spokeEnd[j], r.r);
      }
    } else {
      // Ring after ring outward, one module per spoke; a last partial ring spread across the spokes.
      // Past maxRadius the spokes start again on a frame level further down (below the storage ring)
      const seq = (k) => (k < S.radii.length ? S.radii[k] : (S.radii[S.radii.length - 1] || 0) + (k - S.radii.length + 1) * S.step);
      // Each spoke goes out as far as its own modules need: one big module (a shipyard dock) moves
      // only its own spoke out, not the whole ring
      const frameTall = Math.max(0, ...frameStructure.map(it => size(it).y)) + gap;
      const storeHalf = Math.max(0, ...stores.map(it => size(it).y)) / 2;
      const hubClear = hubDock ? Math.max(size(hubDock).x, size(hubDock).z) / 2 : 0;
      const tang = (w) => (N > 1 ? (w + gap) / (2 * Math.sin(Math.PI / N)) : 0);
      let floor = 0;
      let spokeR = new Array(N).fill(0), spokeExt = new Array(N).fill(0);
      for (let k = 0, i = 0; i < frame.length; k++) {
        const ring = frame.slice(i, i + N);
        const slots = ring.length === N ? [...Array(N).keys()] : spread(ring.length);
        const off = (it) => S.yawOffsets?.[it.macro] ?? 0;
        const widthAt = new Map(ring.map((it, q) => [slots[q], along(it, off(it) + 90)]));
        const radii = (fl, sr, se) => ring.map((it, q) => {
          const j = slots[q], ext = along(it, off(it));
          const w = Math.max(widthAt.get(j), widthAt.get((j + 1) % N) || 0, widthAt.get((j + N - 1) % N) || 0);
          const inner = sr[j] ? sr[j] + (se[j] + ext) / 2 + gap : (fl === 0 && hubClear ? hubClear + ext / 2 + gap : 0);
          return Math.max(seq(k), inner, tang(w));
        });
        let rs = radii(floor, spokeR, spokeExt);
        if (k > 0 && ring.some((it, q) => rs[q] + along(it, off(it)) / 2 > frameLimit)) {
          floor++; k = 0;
          spokeR = new Array(N).fill(0); spokeExt = new Array(N).fill(0);
          rs = radii(floor, spokeR, spokeExt);
        }
        i += ring.length;
        // (the floors below: under the storage ring, as close as the frame's height allows)
        const y = floor === 0 ? 0 : -(G.drop + storeHalf + frameTall / 2 + gap + (floor - 1) * frameTall);
        frameBottom = Math.min(frameBottom, y - frameTall / 2);
        ring.forEach((it, q) => {
          const j = slots[q], ext = along(it, off(it));
          putPolar(it, rs[q], y, spokeHeading(j), yawFor(it, spokeHeading(j), S.yawOffsets));
          spokeR[j] = rs[q]; spokeExt[j] = ext;
          if (floor === 0) { spokeEnd[j] = rs[q]; spokeOuter[j] = rs[q] + ext / 2; }
        });
      }
    }
    frameOuter = Math.max(0, ...spokeEnd);
  } else if (frame.length) {
    // No spokes: one ring around the axis, wide enough for them all
    const ext = Math.max(...frame.map(it => Math.max(size(it).x, size(it).z)));
    const radius = Math.max(S.radii[0] || 800, frame.length * (ext + gap) / (2 * Math.PI));
    frame.forEach((it, q) => { const h = S.startHeading + q * 360 / frame.length; putPolar(it, radius, 0, h, h); });
    frameOuter = radius;
  }

  // --- The column: vertical structure, habitats (turned per level), production arms, spine storage ---
  // Levels go up from the base; no more of them than fit in maxHeight, so a big plan gets several
  // habitats per level (a small ring round the axis), and more arms (2 → 4 → 8, evenly spread) when
  // the arms would reach past maxRadius. Without the blueprint's own column, the levels are as far
  // apart as the tallest module needs.
  const twist = features.helix ? H.twist : 0;
  const baseArms = features.symmetry ? (H.armHeadings.length >= 2 ? H.armHeadings : [0, 180]) : [H.armHeadings[0] ?? 0];
  let vy = 0;
  [...vertical].sort((a, b) => rel(a).y - rel(b).y).forEach((it, i) => {
    const y = H.verticalOffsets[i] ?? (vy + size(it).y / 2 + gap);
    put(it, 0, y, 0, it.rotation?.yaw || 0);
    vy = y + size(it).y / 2;
  });
  const level10 = (it) => Math.round(rel(it).y / 10);
  const sortedHabs = [...habs].sort((a, b) => level10(a) - level10(b) || rel(a).r - rel(b).r);
  const sortedProds = [...prods].sort((a, b) => level10(a) - level10(b) || rel(a).r - rel(b).r);
  const sides = [...defense, ...rest].sort((a, b) => level10(a) - level10(b) || rel(a).r - rel(b).r);
  const tallest = Math.max(0, ...[...habs, ...prods, ...sides].map(it => size(it).y));
  const levelHeight = H.present ? H.levelHeight : Math.max(H.levelHeight, tallest + gap);
  const firstLevel = Math.max(H.firstLevel, vy + gap + (H.present ? 0 : tallest / 2));
  const storeTall = Math.max(0, ...stores.map(it => size(it).y));
  const below = Math.max(features.ring && stores.length ? G.drop + storeTall / 2 : 0, -frameBottom);
  const columnRoom = Math.max(firstLevel, maxHeight - below - tallest / 2);
  const maxLevels = Math.max(1, Math.floor((columnRoom - firstLevel) / levelHeight) + 1);
  // One try of the column with the arms multiplied by m: the poses and how far out they reach
  const layColumn = (m) => {
    const poses = new Map();
    const at = (it, x, y, z, yaw) => poses.set(it, { x, y, z, yaw });
    const atPolar = (it, r, y, h, yaw) => at(it, r * Math.sin(h * Math.PI / 180), y, r * Math.cos(h * Math.PI / 180), yaw);
    const armHeadings = [];
    for (let k = 0; k < m; k++) for (const a of baseArms) armHeadings.push(a + k * 360 / (baseArms.length * m));
    const arms = armHeadings.length;
    // Defense (and anything else) on arms of their own, halfway between the production arms
    const sorted = [...armHeadings].sort((a, b) => norm(a) - norm(b));
    const sideHeadings = arms >= 2 ? sorted.map((a, i) => a + ((norm(sorted[(i + 1) % arms] - a) + 360) % 360 || 360) / 2) : [armHeadings[0] + 180];
    const allArms = arms + (sides.length ? sideHeadings.length : 0);
    const wanted = Math.max(habs.length, Math.ceil(prods.length / Math.max(1, arms * H.perArm)), Math.ceil(sides.length / Math.max(1, sideHeadings.length * H.perArm)), prods.length || habs.length || sides.length ? 1 : 0);
    const levels = Math.min(wanted, maxLevels);
    const share = (n, i) => Math.ceil(n / levels) * i >= n ? 0 : Math.min(Math.ceil(n / levels), n - Math.ceil(n / levels) * i);
    let reach = 0, top = 0;
    // Lay modules along arms (headings relative to the level's yaw), the first clear of the hub
    // (edge) and of the arms beside it; each to the arm nearest its own blueprint heading
    const layArms = (list, headings, y, levelYaw, edge, yawOffset) => {
      const n = headings.length, cap = Math.ceil(list.length / n);
      const filled = new Array(n).fill(0), armR = new Array(n).fill(0), armExt = new Array(n).fill(0);
      for (const it of list) {
        const order = headings.map((ah, a) => [Math.abs(norm(rel(it).h - levelYaw - ah)), a]).sort((x, z) => x[0] - z[0]).map(([, a]) => a);
        const a = order.find(k => filled[k] < cap) ?? filled.indexOf(Math.min(...filled));
        filled[a]++;
        const ext = along(it, yawOffset), width = along(it, yawOffset + 90);
        // (a column from the blueprint keeps its own start when the module just touches the hub:
        // snapped end to end there, no gap)
        const hubClear = edge + ext / 2 + (H.present && H.armStart >= edge + ext / 2 - 1 ? 0 : gap);
        const first = Math.max(H.armStart, hubClear, allArms > 1 ? (width + gap) / (2 * Math.sin(Math.PI / allArms)) : 0);
        // the pattern's pitch when the module fits in it (modules snapped end to end), else its length
        const need = armR[a] ? (armExt[a] + ext) / 2 : 0;
        const r = armR[a] ? armR[a] + (need > H.armPitch + 1 ? need + gap : H.armPitch) : first;
        armR[a] = r; armExt[a] = ext;
        reach = Math.max(reach, r + ext / 2);
        const h = levelYaw + headings[a];
        atPolar(it, r, y, h, h + yawOffset);
      }
    };
    for (let i = 0, hi = 0, p = 0, d = 0; i < levels; i++) {
      const y = firstLevel + i * levelHeight;
      const levelYaw = H.baseYaw + i * twist;
      top = Math.max(top, y);
      const habsHere = sortedHabs.slice(hi, hi += share(habs.length, i));
      let edge = 0;
      if (habsHere.length === 1) { at(habsHere[0], 0, y, 0, levelYaw); edge = Math.max(size(habsHere[0]).x, size(habsHere[0]).z) / 2; }
      else if (habsHere.length > 1) {
        const ext = Math.max(...habsHere.map(it => Math.max(size(it).x, size(it).z)));
        const hubR = Math.max(ext + gap, habsHere.length * (ext + gap) / (2 * Math.PI));
        habsHere.forEach((it, q) => { const h = levelYaw + q * 360 / habsHere.length; atPolar(it, hubR, y, h, h); });
        edge = hubR + ext / 2;
      }
      layArms(sortedProds.slice(p, p += share(prods.length, i)), armHeadings, y, levelYaw, edge, H.prodYawOffset);
      layArms(sides.slice(d, d += share(sides.length, i)), sideHeadings, y, levelYaw, edge, 0);
    }
    return { poses, reach, top };
  };
  // (with a module's length to spare: overlaps found later slide outward)
  const longestArmModule = Math.max(0, ...[...prods, ...sides].map(it => Math.max(size(it).x, size(it).z)));
  const armRoom = maxRadius - longestArmModule;
  let best = null;
  for (const m of [1, 2, 3, 4, 6, 8, 12]) {
    const tryM = layColumn(m);
    if (!best || tryM.reach < best.reach) best = tryM;
    if (tryM.reach <= armRoom) { best = tryM; break; }
  }
  for (const [it, v] of best.poses) put(it, v.x, v.y, v.z, v.yaw);
  const top = best.top;
  // Storage: the ring below the base first (further rings outward when there are more), then the
  // column's spine between the levels (without the ring, on up the column as far as maxHeight),
  // then more rings below
  const sortedStores = [...stores].sort((a, b) => level10(a) - level10(b) || rel(a).r - rel(b).r || rel(a).h - rel(b).h);
  let si = 0;
  const storeRing = (k) => {
    const count = Math.min(sortedStores.length - si, Math.max(1, G.count) * (k + 1));
    const ringItems = sortedStores.slice(si, si += count);
    const ext = Math.max(0, ...ringItems.map(it => Math.max(size(it).x, size(it).z)));
    const radius = Math.max(G.radius + k * (ext * 1.5 + gap), ringItems.length * (ext + gap) / (2 * Math.PI));
    // Each in the free slot nearest its own heading
    const slotCount = Math.max(G.count * (k + 1), ringItems.length);
    const free = [...Array(slotCount).keys()].map(q => S.startHeading + q * 360 / slotCount);
    for (const it of ringItems) {
      const j = free.map((h, i) => [Math.abs(norm(h - rel(it).h)), i]).sort((a, b) => a[0] - b[0])[0][1];
      putPolar(it, radius, -G.drop, free.splice(j, 1)[0], it.rotation?.yaw || 0);
    }
  };
  if (features.ring && sortedStores.length) {
    if (G.centre) { const it = sortedStores[si++]; put(it, 0, -G.drop, 0, it.rotation?.yaw || 0); }
    storeRing(0);
  }
  // (between the levels every spineStep; above the top level, stacked)
  const columnTop = Math.max(top, firstLevel) + levelHeight / 2;
  // (without the blueprint's column the levels have no room between them: on top instead)
  for (let y = H.present ? firstLevel + H.spineStart : columnTop + levelHeight / 2; si < sortedStores.length;) {
    if (y > (features.ring ? columnTop : maxHeight)) break;
    const it = sortedStores[si++];
    put(it, 0, y, 0, it.rotation?.yaw || 0);
    const next = y + H.spineStep;
    y = next <= columnTop ? next : Math.max(y, columnTop) + Math.max(levelHeight, size(it).y + gap);
  }
  for (let k = features.ring ? 1 : 0; si < sortedStores.length; k++) storeRing(k);

  // --- Piers at the spoke ends (or around the outside without spokes) ---
  const reach = Math.max(frameOuter, ...[...out.values()].map(v => Math.hypot(v.x, v.z)));
  if (N > 0) {
    const taken = new Set();
    // the shortest spokes first, in opposite pairs (balanced, so 2 piers face each other)
    const half = Math.floor(N / 2);
    const order = S.present || N % 2 ? balancedOrder() : [...Array(half).keys()]
      .sort((a, b) => Math.max(spokeOuter[a], spokeOuter[a + half]) - Math.max(spokeOuter[b], spokeOuter[b + half]) || a - b)
      .flatMap(j => [j, j + half]);
    const sortedPiers = [...piers].sort((a, b) => rel(a).h - rel(b).h);
    sortedPiers.forEach((it, q) => {
      let j = S.present ? nearestSpoke(rel(it).h) : null;
      if (j === null || taken.has(j)) j = order.find(s => !taken.has(s)) ?? (q % N);
      const round = Math.floor(q / N);
      taken.add(j);
      const h = spokeHeading(j);
      const end = spokeEnd[j] || frameOuter;
      if (S.present) { const r = rel(it); put(it, r.x, r.y, r.z, it.rotation?.yaw || 0); return; }
      const pierAlong = along(it, S.pierYawOffsets?.[it.macro] ?? 0);
      const radius = Math.max(end + S.pierGap, (spokeOuter[j] || end) + pierAlong / 2 + gap) + round * (S.pierGap + pierAlong);
      putPolar(it, radius, 0, h, yawFor(it, h, S.pierYawOffsets));
    });
  } else {
    piers.forEach((it, q) => {
      const h = S.startHeading + q * 360 / piers.length;
      putPolar(it, reach + S.pierGap + Math.max(size(it).x, size(it).z) / 2, 0, h, yawFor(it, h, S.pierYawOffsets));
    });
  }

  // --- Last: what was not taken from the blueprint and still overlaps (axis-aligned boxes, as the
  // viewer checks them; a turned module's box is wider than the module) slides outward along its
  // own spoke or arm until clear, the innermost first ---
  const fromBlueprint = (it) => (S.present && (it.isPier || frame.includes(it) || it === hubDock)) ||
    (H.present && (it.category === 'habitation' || it.category === 'production' || sides.includes(it) || vertical.includes(it))) ||
    (G.present && it.category === 'storage');
  const box = (it, v) => {
    const sz = size(it), a = v.yaw * Math.PI / 180, c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a));
    const hx = (c * sz.x + sn * sz.z) / 2, hz = (sn * sz.x + c * sz.z) / 2, hy = sz.y / 2;
    return { minX: v.x - hx, maxX: v.x + hx, minY: v.y - hy, maxY: v.y + hy, minZ: v.z - hz, maxZ: v.z + hz };
  };
  const margin = Math.min(gap, 15);
  const hits = (a, b) => Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > -margin + 1e-6 && Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > 1e-6 && Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ) > -margin + 1e-6;
  for (const it of items) if (out.has(it.key)) out.get(it.key).flexible = !fromBlueprint(it);
  const placed = items.filter(it => out.has(it.key) && fromBlueprint(it)).map(it => box(it, out.get(it.key)));
  const movers = items.filter(it => out.has(it.key) && !fromBlueprint(it)).sort((a, b) => { const va = out.get(a.key), vb = out.get(b.key); return Math.hypot(va.x, va.z) - Math.hypot(vb.x, vb.z); });
  for (const it of movers) {
    const v = out.get(it.key);
    const r = Math.hypot(v.x, v.z);
    // outward from the axis; on the axis, up
    const u = r > 1 ? { x: v.x / r, y: 0, z: v.z / r } : { x: 0, y: 1, z: 0 };
    let b = box(it, v);
    for (let k = 0; k < 400; k++) {
      const hit = placed.find(o => hits(b, o));
      if (!hit) break;
      // the least slide along u that clears this box on some axis
      const need = [];
      if (Math.abs(u.x) > 1e-6) need.push(((u.x > 0 ? hit.maxX - b.minX : b.maxX - hit.minX) + margin) / Math.abs(u.x));
      if (Math.abs(u.z) > 1e-6) need.push(((u.z > 0 ? hit.maxZ - b.minZ : b.maxZ - hit.minZ) + margin) / Math.abs(u.z));
      if (Math.abs(u.y) > 1e-6) need.push((hit.maxY - b.minY + margin) / Math.abs(u.y));
      const t = Math.max(1, Math.min(...need));
      v.x += u.x * t; v.y += u.y * t; v.z += u.z * t;
      b = box(it, v);
    }
    placed.push(b);
  }
  return out;
}

/**
 * The rows layout (the linear pattern). With the rows in the blueprint, every module keeps its
 * blueprint pose (relative to the footprint's middle and the base level), unless fresh: then, as
 * without them, the rows are laid out anew, with the blueprint's measured values. A station of
 * rows along the pattern's direction: a spine layer at the base level (structure, then dock areas,
 * defense and the rest), production in layers above and below it, habitats above, storage at the
 * bottom. In each layer the modules go along rows a multiple of the step apart (the pattern's pitch,
 * or more when a module is longer), centred; a full row (as long as the plot allows) starts the next
 * one beside it, alternating sides; a full layer the next one further up or down. Piers at the
 * spine rows' ends, pointing out along the rows. Given a categoryOrder, the layers are one kind each,
 * stacked in that order from the bottom up, and the piers are past the ends of them all, at the
 * height of the docks' place in it.
 * @returns {Map} as placeStationPattern's
 */
function placeLinearRows(items, P, { gap = 50, maxRadius = 8000, fresh = false, categoryOrder = null } = {}) {
  const L = P.linear || clone(DEFAULT_STATION_PATTERN.linear);
  const out = new Map();
  const by = P.baseY || 0;
  const size = (it) => it.size || { x: 100, y: 100, z: 100 };
  const along = (it, off) => { const s = size(it), a = off * Math.PI / 180; return Math.abs(Math.cos(a)) * s.z + Math.abs(Math.sin(a)) * s.x; };
  if (L.present && !fresh && !categoryOrder) {
    const cx = L.centre?.x || 0, cz = L.centre?.z || 0;
    for (const it of items) out.set(it.key, { x: it.position.x - cx, y: it.position.y - by, z: it.position.z - cz, yaw: norm(yawOf(it)), pitch: it.rotation?.pitch || 0, roll: it.rotation?.roll || 0, flexible: false });
    return out;
  }
  const dir = L.direction ?? 90, step = Math.max(50, L.step || 400);
  const h = dir * Math.PI / 180, ux = Math.sin(h), uz = Math.cos(h);
  // (slide: which way this module gives way if it still overlaps: out across the rows, the middle
  // row up; slideOrder: the nearer the middle, the earlier it keeps its place)
  const put = (it, u, y, v, yaw, flexible = true) => out.set(it.key, {
    x: u * ux + v * uz, y, z: u * uz - v * ux, yaw: norm(yaw), pitch: it.rotation?.pitch || 0, roll: it.rotation?.roll || 0, flexible,
    slide: Math.abs(v) > 1 ? { x: Math.sign(v) * uz, y: 0, z: -Math.sign(v) * ux } : { x: 0, y: 1, z: 0 },
    slideOrder: Math.abs(v) + Math.abs(y) / 1000
  });
  const layerOf = (c) => L.layers?.[c] || L.layers?.structure || { above: null, below: null, pitch: step, yawOffset: -90 };
  const offOf = (it) => layerOf(it.category).yawOffset ?? -90;
  const uExt = (it) => along(it, offOf(it)), vExt = (it) => along(it, offOf(it) + 90);
  const tall = (list) => Math.max(0, ...list.map(it => size(it).y));
  const ceilStep = (d) => Math.ceil(d / step - 1e-6) * step;
  const uOf = (it) => it.position.x * ux + it.position.z * uz;
  const byGoods = (a, b) => (a.macro < b.macro ? -1 : a.macro > b.macro ? 1 : uOf(a) - uOf(b));

  // Piers lie with their long side along the rows, past the rows' ends: every layer stops short of
  // maxRadius by the longest pier, so nothing else is out there (their docking corridors stay clear)
  const piers = items.filter(it => it.isPier);
  // Each pier's mount (the module the plan connects it to) goes with it, as in the blueprint
  const mountOf = new Map();
  for (const pier of piers) {
    const m = items.find(it => !it.isPier && !mountOf.has(it.key) && ![...mountOf.values()].includes(it) &&
      ((pier.predecessor && it.index === pier.predecessor.index) || (it.predecessor && it.predecessor.index === pier.index)));
    if (m) mountOf.set(pier.key, m);
  }
  const mounts = new Set(mountOf.values());
  const pierOff = (it) => (size(it).z >= size(it).x ? 0 : 90);
  const pierLen = Math.max(0, ...piers.map(it => along(it, pierOff(it))));
  const room = Math.max(1000, maxRadius);
  const spineRoom = Math.max(1000, room - (piers.length ? pierLen + gap : 0));
  const prods = items.filter(it => it.category === 'production' && !mounts.has(it)).sort(byGoods);
  const upProds = L.layers?.production?.above != null || L.layers?.production?.below == null ? prods.slice(0, Math.ceil(prods.length / 2)) : [];
  const downProds = prods.filter(it => !upProds.includes(it));
  const spine = [
    ...items.filter(it => it.category === 'structure').sort((a, b) => uOf(a) - uOf(b)),
    ...items.filter(it => isDockArea(it)).sort(byGoods),
    ...items.filter(it => it.category === 'defense').sort(byGoods),
    ...items.filter(it => !it.isPier && !['structure', 'docks', 'production', 'habitation', 'storage', 'defense'].includes(it.category)).sort(byGoods)
  ].filter(it => !mounts.has(it));

  // Lay one layer's modules in rows; returns the sub-layers (each a list of rows of {it, u, v})
  const layRows = (list, half) => {
    const subs = [];
    let rows = [], row = [], rowSpan = 0;
    const closeRow = () => { if (row.length) rows.push({ row, span: rowSpan }); row = []; rowSpan = 0; };
    const vSlots = (rs) => {
      // centred across: 0, then alternating sides, each clear of the one inside it
      let plus = null, minus = null;
      return rs.map((r, i) => {
        const w = Math.max(...r.row.map(e => vExt(e.it)));
        let v;
        if (i === 0) { v = 0; plus = minus = { v: 0, w }; }
        else if (i % 2) { v = plus.v + (plus.w + w) / 2 + gap; plus = { v, w }; }
        else { v = minus.v - (minus.w + w) / 2 - gap; minus = { v, w }; }
        return { ...r, v, w };
      });
    };
    const fitsAcross = (rs) => vSlots(rs).every(r => Math.abs(r.v) + r.w / 2 <= room);
    for (const it of list) {
      const pitch = layerOf(it.category).pitch || step;
      const prev = row[row.length - 1];
      const u = prev ? prev.u + Math.max(pitch, ceilStep((uExt(prev.it) + uExt(it)) / 2 + gap)) : 0;
      if (prev && u + uExt(it) / 2 > 2 * half) {
        closeRow();
        if (!fitsAcross([...rows, { row: [{ it }], span: 0 }])) { subs.push(rows); rows = []; }
        row.push({ it, u: 0 }); rowSpan = uExt(it) / 2;
        continue;
      }
      row.push({ it, u }); rowSpan = u + uExt(it) / 2;
    }
    closeRow();
    if (rows.length) subs.push(rows);
    // centre each row along u (its first module's back edge to the last one's front edge)
    return subs.map(rs => vSlots(rs).map(r => { const lo = -uExt(r.row[0].it) / 2, shift = -(lo + r.span) / 2; return { ...r, row: r.row.map(e => ({ ...e, u: e.u + shift })) }; }));
  };

  // Stack the layers: up from the spine, then down from it
  const placeSub = (sub, y) => { for (const r of sub) for (const e of r.row) put(e.it, e.u, y, r.v, dir + offOf(e.it)); };
  const subTall = (sub) => tall(sub.flatMap(r => r.row.map(e => e.it)));
  let spineSubs, pierY = 0;
  if (categoryOrder) {
    spineSubs = [];
    let floor = 0, pierSet = false;
    const docksAt = categoryOrder.indexOf('docks');
    for (const { category, list } of inOrder(items.filter(it => !it.isPier && !mounts.has(it)), categoryOrder)) {
      list.sort(category === 'structure' ? (a, b) => uOf(a) - uOf(b) : byGoods);
      for (const sub of layRows(list, spineRoom)) {
        const t = subTall(sub), y = floor + t / 2, at = categoryOrder.indexOf(category);
        if (!pierSet && (at === -1 || at >= docksAt)) { pierY = category === 'docks' ? y : floor; pierSet = true; }
        placeSub(sub, y);
        // (the module's box where its origin was put, level)
        for (const { it } of sub.flatMap(r => r.row)) {
          const p = out.get(it.key), o = middle(it, p.yaw);
          Object.assign(p, { x: p.x - o.x, y: p.y - o.y, z: p.z - o.z, pitch: 0, roll: 0 });
        }
        spineSubs.push(sub);
        floor += t + gap;
      }
    }
    if (!pierSet) pierY = floor;
  } else {
    spineSubs = layRows(spine, spineRoom);
    const spineTall = tall(spine);
    let topY = 0, topTall = spineTall, botY = 0, botTall = spineTall;
    spineSubs.forEach((sub, i) => {
      const y = i === 0 ? 0 : topY + (topTall + tall(sub.flatMap(r => r.row.map(e => e.it)))) / 2 + gap;
      placeSub(sub, y);
      if (i > 0) { topY = y; topTall = tall(sub.flatMap(r => r.row.map(e => e.it))); }
    });
    const stack = (list, dy, upward) => {
      if (!list.length) return;
      for (const sub of layRows(list, spineRoom)) {
        const t = tall(sub.flatMap(r => r.row.map(e => e.it)));
        if (upward) {
          const want = dy != null ? Math.abs(dy) : 0;
          topY = Math.max(topY + (topTall + t) / 2 + gap, want); topTall = t;
          placeSub(sub, topY);
        } else {
          const want = dy != null ? -Math.abs(dy) : 0;
          botY = Math.min(botY - (botTall + t) / 2 - gap, want); botTall = t;
          placeSub(sub, botY);
        }
      }
    };
    stack(upProds, L.layers?.production?.above, true);
    const habs = items.filter(it => it.category === 'habitation' && !mounts.has(it)).sort(byGoods);
    // (each layer at least its pattern height over or under the spine, and clear of the one before)
    stack(habs, L.layers?.habitation?.above, true);
    stack(downProds, L.layers?.production?.below, false);
    stack(items.filter(it => it.category === 'storage' && !mounts.has(it)).sort(byGoods), null, false);
  }

  // Piers: past the spine's farthest row end on each side, pointing out along the rows; on each
  // side side by side across, centred (alternately on the two sides). A pier and its mount take
  // the room of both: the mount keeps its blueprint pose relative to the pier.
  const spineEnds = (sign) => Math.max(0, ...(categoryOrder ? spineSubs.flat() : spineSubs[0] || []).flatMap(r => r.row.map(e => sign * e.u + uExt(e.it) / 2)));
  const rad = Math.PI / 180;
  // a pier at yaw y (its mount turned with it): its parts' (u, v) extents around the pier's origin
  const pierParts = (it, yaw) => {
    const parts = [{ it, du: 0, dv: 0, yaw }];
    const m = mountOf.get(it.key);
    if (m) {
      const a = norm(yaw - yawOf(it)) * rad;
      const dx = m.position.x - it.position.x, dz = m.position.z - it.position.z;
      const rx = dx * Math.cos(a) + dz * Math.sin(a), rz = -dx * Math.sin(a) + dz * Math.cos(a);
      parts.push({ it: m, du: rx * ux + rz * uz, dv: rx * uz - rz * ux, dy: m.position.y - it.position.y, yaw: yawOf(m) + norm(yaw - yawOf(it)) });
    }
    const ext = parts.map(q => { const off = q.yaw - dir; const hu = along(q.it, off) / 2, hv = along(q.it, off + 90) / 2; return [q.du - hu, q.du + hu, q.dv - hv, q.dv + hv]; });
    return { parts, u0: Math.min(...ext.map(e => e[0])), u1: Math.max(...ext.map(e => e[1])), v0: Math.min(...ext.map(e => e[2])), v1: Math.max(...ext.map(e => e[3])) };
  };
  const sides = { 1: [], [-1]: [] };
  piers.forEach((it, i) => sides[i % 2 ? -1 : 1].push(it));
  for (const sign of [1, -1]) {
    const list = sides[sign].map(it => { const yaw = (sign > 0 ? dir : dir + 180) + pierOff(it); return { it, yaw, ...pierParts(it, yaw) }; });
    const total = list.reduce((t, q) => t + (q.v1 - q.v0), 0) + gap * Math.max(0, list.length - 1);
    let v = -total / 2;
    for (const q of list) {
      // the nearest edge (toward the rows) just clear of the farthest row end
      const u = sign > 0 ? spineEnds(1) + gap - q.u0 : -(spineEnds(-1) + gap) - q.u1;
      const pv = v - q.v0;
      for (const part of q.parts) { put(part.it, u + part.du, pierY + (part.dy || 0), pv + part.dv, part.yaw, false); out.get(part.it.key).pierSlot = true; }
      v += (q.v1 - q.v0) + gap;
    }
  }
  return out;
}
