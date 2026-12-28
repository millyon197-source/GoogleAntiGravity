/**
 * Module Levels: one type of module per level, in the blueprint's order from the bottom up, with the
 * station's cross structures as the separators between the levels and within them.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import { parseConstructionPlan } from '../packages/adapter-xml/src/index.js';
import { getModuleCategory, isPierHarbor } from '../packages/catalog/src/modules.js';
import { placeStationPattern } from '../packages/domain/src/services/station-pattern.js';
import { DEFAULT_DISPLAY_VALUES, isPatternDecorator, stationPatternLayoutOf } from '../src/module-display-panel.js';

const F = { moduleLevels: true }, OPT = { maxHeight: 19000, maxRadius: 9500 };
const isCross = (it) => /^struct_[a-z]+_cross_01/.test(it.macro);
const boxOf = (it, v) => {
  const a = v.yaw * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), q = it.size, o = it.centre;
  const m = { x: v.x + o.x * c + o.z * s, y: v.y + o.y, z: v.z - o.x * s + o.z * c };
  const h = { x: (Math.abs(c) * q.x + Math.abs(s) * q.z) / 2, y: q.y / 2, z: (Math.abs(s) * q.x + Math.abs(c) * q.z) / 2 };
  return { it, m, lo: { x: m.x - h.x, y: m.y - h.y, z: m.z - h.z }, hi: { x: m.x + h.x, y: m.y + h.y, z: m.z + h.z } };
};
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.5, `${what}: ${a} is ${b}`);
const boxes = (items, r) => items.map(it => boxOf(it, r.get(it.key)));
const overlaps = (B) => { let n = 0; for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) if (['x', 'y', 'z'].every(k => Math.min(B[i].hi[k], B[j].hi[k]) - Math.max(B[i].lo[k], B[j].lo[k]) > 1)) n++; return n; };
let n = 0;
const mk = (macro, y, size, more = {}) => ({ index: ++n, key: n, macro, category: getModuleCategory(macro) || 'structure', isPier: false, size, centre: { x: 15, y: -20, z: 30 }, position: { x: 0, y, z: 0 }, rotation: { yaw: 90, pitch: 0, roll: 90 }, ...more });
const cross = () => mk('struct_arg_cross_01_macro', 0, { x: 400, y: 400, z: 400 });

// --- A small tower: three types, two of one, with crosses to spare for one place within a level ---
{
  const items = [
    mk('prod_gen_water_macro', 500, { x: 700, y: 380, z: 1500 }), mk('struct_arg_base_02_macro', -900, { x: 400, y: 150, z: 800 }),
    mk('prod_gen_hullparts_macro', 2000, { x: 400, y: 300, z: 1200 }), mk('prod_gen_hullparts_macro', 2400, { x: 400, y: 300, z: 1200 }), cross(), cross(), cross()
  ];
  const r = placeStationPattern(items, null, F, OPT), B = boxes(items, r), of = (m) => B.filter(b => b.it.macro.includes(m));
  assert.strictEqual(r.size, items.length);
  const [base] = of('base_02'), [water] = of('water'), hull = of('hullparts'), sep = of('cross');
  near(water.lo.y - base.hi.y, 400, 'one cross between the levels'); near(hull[0].lo.y - water.hi.y, 400, 'and the next');
  near(hull[0].m.y, hull[1].m.y, 'one type, one level');
  assert.ok(sep.some(b => Math.abs(b.lo.y - base.hi.y) < 0.5 && Math.abs(b.hi.y - water.lo.y) < 0.5), 'a cross touches the levels below and above it');
  assert.ok(sep.some(b => Math.abs(b.lo.y - water.hi.y) < 0.5 && Math.abs(b.hi.y - hull[0].lo.y) < 0.5));
  const k = Math.abs(hull[0].m.x - hull[1].m.x) > 1 ? 'x' : 'z', [a, b] = hull.sort((p, q) => p.m[k] - q.m[k]);
  near(b.lo[k] - a.hi[k], 400, 'side by side: a cross apart');
  assert.ok(sep.some(s => Math.abs(s.lo[k] - a.hi[k]) < 0.5 && Math.abs(s.hi[k] - b.lo[k]) < 0.5), 'the third cross between the two of one level');
  assert.strictEqual(overlaps(B), 0);
  assert.deepStrictEqual(r.info.separators, { used: 2, gaps: 2 });
}
console.log('  ✓ one type per level, crosses between the levels, then within them');

// --- Too few crosses: the gaps stay, none is added. Too many: levels of their own at the bottom ---
{
  const three = () => [0, 1, 2].map(i => mk(`prod_gen_${['water', 'spices', 'microchips'][i]}_macro`, i * 1000, { x: 700, y: 400, z: 1500 }));
  const few = three(), B = boxes(few, placeStationPattern(few, null, F, OPT)).sort((a, b) => a.m.y - b.m.y);
  near(B[1].lo.y - B[0].hi.y, 400, 'an open gap, still a cross high');
  const many = [...three(), ...Array.from({ length: 12 }, cross)], r = placeStationPattern(many, null, F, OPT), M = boxes(many, r);
  assert.strictEqual(overlaps(M), 0);
  const lowest = Math.min(...M.map(b => b.lo.y)), bottom = M.filter(b => Math.abs(b.lo.y - lowest) < 1);
  assert.ok(bottom.length > 1 && bottom.every(b => isCross(b.it)), 'the crosses left over at the bottom');
  assert.strictEqual(r.info.separators.used, r.info.separators.gaps, 'every gap has its cross');
}
// --- Crosses added for the missing ones: in the open gaps, and nothing else moves ---
{
  const items = [...[0, 1, 2, 3].map(i => mk(`prod_gen_${['water', 'spices', 'microchips', 'hullparts'][i]}_macro`, i * 1000, { x: 700, y: 400, z: 1500 })), cross()];
  const before = placeStationPattern(items, null, F, OPT);
  assert.strictEqual(before.info.missing, 2, 'three gaps, one cross');
  const extra = [0, 1, 2].map(() => ({ ...cross(), added: true })), all = [...items, ...extra], r = placeStationPattern(all, null, F, OPT);
  for (const it of items) assert.deepStrictEqual(r.get(it.key), before.get(it.key));
  assert.strictEqual(r.info.missing, 2); assert.strictEqual(r.has(extra[2].key), false, 'one too many: no place');
  const B = boxes(all.slice(0, -1), r), levels = B.filter(b => !isCross(b.it)).sort((a, b) => a.m.y - b.m.y);
  assert.strictEqual(overlaps(B), 0);
  for (let i = 1; i < levels.length; i++) assert.ok(B.some(b => isCross(b.it) && Math.abs(b.lo.y - levels[i - 1].hi.y) < 0.5 && Math.abs(b.hi.y - levels[i].lo.y) < 0.5), 'a cross in every gap');
}
// --- The separator: the station's struct_arg_cross_01, between the levels it is between in the blueprint ---
{
  const at = (i, y) => mk(`prod_gen_${['water', 'spices', 'microchips', 'hullparts', 'graphene'][i]}_macro`, y, { x: 700, y: 400, z: 1500 });
  const five = () => [0, 1, 2, 3, 4].map(i => at(i, i * 1000));
  const between = (B, sep) => { const s = B.find(b => b.it === sep), on = (y, side) => B.find(b => b !== s && Math.abs(b[side].y - y) < 0.5 && Math.abs(b.m.x - s.m.x) < 400)?.it.macro; return [on(s.lo.y, 'hi'), on(s.hi.y, 'lo')]; };
  const own = { ...cross(), position: { x: 0, y: 2400, z: 0 } }, other = { ...cross(), macro: 'struct_ter_cross_01_macro', index: 0 };
  const items = [...five(), other, own], r = placeStationPattern(items, null, F, OPT);
  assert.strictEqual(r.info.separator, own.key, 'the Argon cross, not another'); assert.strictEqual(r.info.needsSeparator, false);
  assert.deepStrictEqual(between(boxes(items, r), own), ['prod_gen_microchips_macro', 'prod_gen_hullparts_macro']);
  // None: a new one is asked for; at the origin it stands where the plot has room for the levels around it
  const none = five();
  assert.strictEqual(placeStationPattern(none, null, F, OPT).info.needsSeparator, true);
  const added = { ...cross(), added: true, separator: true }, with1 = [...none, added];
  const roomy = placeStationPattern(with1, null, F, { ...OPT, room: { x: [-9e3, 9e3], y: [-9e3, 9e3], z: [-9e3, 9e3] } });
  assert.strictEqual(roomy.info.separator, added.key); assert.strictEqual(roomy.info.needsSeparator, false);
  const low = placeStationPattern(with1, null, F, { ...OPT, room: { x: [-9e3, 9e3], y: [-700, 9e3], z: [-9e3, 9e3] } });
  assert.deepStrictEqual(between(boxes(with1, low), added), ['prod_gen_water_macro', 'prod_gen_spices_macro'], 'little room below the origin: the lowest gap');
  // Levels closer together than a cross: the separator's gap is a whole one
  const tall = [...Array.from({ length: 90 }, (_, i) => mk(`prod_gen_type${String(i).padStart(2, '0')}_macro`, i * 1000, { x: 5000, y: 1000, z: 9000 })), { ...cross(), position: { x: 0, y: 7500, z: 0 } }];
  const t = placeStationPattern(tall, null, F, OPT), T = boxes(tall, t);
  assert.ok(t.info.gap < 400, 'the gaps are small'); assert.strictEqual(overlaps(T), 0);
  assert.deepStrictEqual(between(T, tall[90]), ['prod_gen_type07_macro', 'prod_gen_type08_macro']);
}
// --- More than the plot holds: still a separator; an origin off the levels' middle: they get smaller for it ---
{
  const huge = [...Array.from({ length: 150 }, (_, i) => mk(`prod_gen_type${String(i).padStart(3, '0')}_macro`, i * 1000, { x: 5000, y: 1000, z: 9000 })), { ...cross(), position: { x: 0, y: 7500, z: 0 } }];
  const h = placeStationPattern(huge, null, F, OPT), s = boxOf(huge[150], h.get(huge[150].key));
  assert.ok(huge.slice(0, 150).some(it => Math.abs(boxOf(it, h.get(it.key)).hi.y - s.lo.y) < 0.5), 'the separator stands on a level');
  // (four side by side, an even number: the axis is not in their middle)
  const wide = [...Array.from({ length: 16 }, () => mk('prod_gen_water_macro', 0, { x: 1000, y: 400, z: 4400 })), mk('prod_gen_spices_macro', 1000, { x: 700, y: 400, z: 1500 }), { ...cross(), added: true, separator: true }];
  const w = placeStationPattern(wide, null, F, { ...OPT, room: { x: [-9500, 9500], y: [-9500, 9500], z: [-9500, 9500] } }), W = boxes(wide, w), x = W.at(-1).m;
  for (const k of ['x', 'z']) assert.ok(Math.max(...W.map(b => b.hi[k])) - x[k] <= 9500.5 && x[k] - Math.min(...W.map(b => b.lo[k])) <= 9500.5, 'the station fits with the separator at the origin');
}
// --- Thin modules side by side: a cross between them sticks out, and stays clear of those in the gaps ---
{
  const thin = (m, y) => mk(m, y, { x: 300, y: 150, z: 300 });
  const items = [thin('prod_gen_water_macro', 0), ...[1, 2, 3, 4].map(() => thin('prod_gen_spices_macro', 500)), thin('prod_gen_microchips_macro', 900), ...Array.from({ length: 9 }, cross)];
  const r = placeStationPattern(items, null, F, OPT);
  assert.strictEqual(r.size, items.length); assert.strictEqual(overlaps(boxes(items, r)), 0, 'the crosses clear of each other');
}
// --- Too tall for one tower: the next one beside it ---
{
  const items = Array.from({ length: 20 }, (_, i) => mk(`prod_gen_type${String(i).padStart(2, '0')}_macro`, i * 1000, { x: 700, y: 1000, z: 1500 }));
  const r = placeStationPattern(items, null, F, OPT), B = boxes(items, r);
  assert.strictEqual(r.info.towers, 2); assert.strictEqual(overlaps(B), 0);
  assert.ok(Math.max(...B.map(b => b.hi.y)) - Math.min(...B.map(b => b.lo.y)) <= 19001);
  const xs = [...new Set(B.map(b => Math.round(b.m.x)))].sort((a, b) => a - b);
  assert.strictEqual(xs.length, 2); near(xs[1] - xs[0], 1100, 'a cross between the towers');
}
console.log('  ✓ missing crosses leave open gaps, spare ones a base; a tall stack goes on in a second tower');

// --- Real stations: everything placed, one type per level, nothing overlapping, in the plot ---
const SIZE = { production: { x: 700, y: 400, z: 1200 }, habitation: { x: 415, y: 1600, z: 570 }, structure: { x: 400, y: 150, z: 300 }, storage: { x: 800, y: 480, z: 1600 }, docks: { x: 1200, y: 300, z: 800 } };
for (const file of ['A390_3 TURRENT COMPONENTS.xml', 'A600_2 ENERGY CELL.xml', 'Prod Max.xml']) {
  const items = parseConstructionPlan(fs.readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8')).modules.map(m => {
    const category = getModuleCategory(m.macro), isPier = isPierHarbor(m.macro);
    return { ...m, key: m.index, category, isPier, centre: { x: 0, y: 0, z: 0 }, size: isCross(m) ? { x: 400, y: 400, z: 400 } : isPier ? { x: 800, y: 400, z: 2400 } : SIZE[category] || { x: 400, y: 200, z: 400 } };
  });
  const r = placeStationPattern(items, null, F, OPT);
  assert.strictEqual(r.size, items.length, `${file}: every module placed once`);
  const linked = (a, b) => a.predecessor?.index === b.index || b.predecessor?.index === a.index;
  const mounts = new Set(items.filter(it => !it.isPier && items.some(p => p.isPier && linked(p, it))));
  const B = boxes(items, r).filter(b => !b.it.isPier && !mounts.has(b.it));
  assert.strictEqual(overlaps(B), 0, `${file}: nothing overlaps`);
  const levels = new Map();
  for (const b of B.filter(q => !isCross(q.it))) { const at = `${b.it.macro}`; levels.set(at, [...(levels.get(at) || []), b]); }
  for (const [macro, of] of levels) for (const b of of) assert.ok(!B.some(o => !isCross(o.it) && o.it.macro !== macro && Math.abs(o.m.x - b.m.x) < 1 && Math.abs(o.m.z - b.m.z) < 1 && Math.abs(o.m.y - b.m.y) < 50), `${file}: ${macro} has its level to itself`);
  console.log(`  ✓ ${file}: ${r.info.levels} levels in ${r.info.towers} tower(s), ${r.info.separators.used} of ${r.info.separators.gaps} gaps with a cross, gap ${r.info.gap}/${r.info.sideGap} m`);
}
for (const list of [[], [cross()], [cross(), cross(), cross()], [mk('pier_arg_harbor_03_macro', 0, { x: 800, y: 400, z: 6000 }, { isPier: true, category: 'docks' })]]) {
  const r = placeStationPattern(list, null, F, OPT);
  assert.ok(r.size === list.length && [...r.values()].every(v => [v.x, v.y, v.z, v.yaw].every(Number.isFinite)), 'small and odd stations');
}

// --- The decorator ---
const row = DEFAULT_DISPLAY_VALUES.find(v => v.id === 'module-levels');
assert.strictEqual(row?.name, 'Module Levels');
assert.ok(isPatternDecorator('module-levels'));
assert.deepStrictEqual(row.checkboxes.map(c => c.name), ['Cross Separated', 'Add Missing Crosses']);
assert.ok(row.checkboxes.every(c => !c.checked), 'adding crosses is a choice');
assert.strictEqual(stationPatternLayoutOf('levels-fill'), stationPatternLayoutOf('levels-cross'), 'the two go together');
assert.strictEqual(stationPatternLayoutOf('levels-cross'), 'levels', 'a layout of its own: it replaces the other patterns');
console.log('[SUCCESS] Module Levels');
