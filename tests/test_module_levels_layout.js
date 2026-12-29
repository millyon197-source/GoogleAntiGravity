/**
 * Module Levels: one type of module per level around an upright spine of struct_arg_cross_01 through the
 * middle, every module joined to it, connection point to connection point, by an arm of crosses.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import { parseConstructionPlan } from '../packages/adapter-xml/src/index.js';
import { getModuleCategory, isPierHarbor } from '../packages/catalog/src/modules.js';
import { placeStationPattern } from '../packages/domain/src/services/station-pattern.js';

// (a browser's storage, for the saved list)
const store = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } });
const { DEFAULT_DISPLAY_VALUES, isPatternDecorator, stationPatternLayoutOf, loadDisplayPanelConfig, addActionableElement, clearActionableElements, getActiveActionableElements, loadActionableElements } = await import('../src/module-display-panel.js');

const F = { moduleLevels: true }, OPT = { maxHeight: 19900, maxRadius: 9500 };
const isCross = (it) => /^struct_arg_cross_01/.test(it.macro);
const v3 = ([x, y, z]) => ({ x, y, z });
const spin = (p, yaw) => { const a = yaw * Math.PI / 180, c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a)); return { x: p.x * c + p.z * s, y: p.y, z: -p.x * s + p.z * c }; };
const plus = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
/** A box (from the module's origin, unturned) where the pose puts it. */
const boxAt = (lo, hi, v) => {
  const p = plus(spin(lo, v.yaw), v), q = plus(spin(hi, v.yaw), v);
  return { lo: { x: Math.min(p.x, q.x), y: p.y, z: Math.min(p.z, q.z) }, hi: { x: Math.max(p.x, q.x), y: q.y, z: Math.max(p.z, q.z) } };
};
const boxOf = (it, v) => {
  const o = it.centre, h = it.size;
  return { it, v, ...boxAt({ x: o.x - h.x / 2, y: o.y - h.y / 2, z: o.z - h.z / 2 }, { x: o.x + h.x / 2, y: o.y + h.y / 2, z: o.z + h.z / 2 }, v) };
};
const meets = (a, b, slack = 9) => ['x', 'y', 'z'].every(k => Math.min(a.hi[k], b.hi[k]) - Math.max(a.lo[k], b.lo[k]) > slack);
const SHAPES = JSON.parse(fs.readFileSync(new URL('./fixtures/module-shapes.json', import.meta.url), 'utf8'));
const CROSS_SNAPS = SHAPES.struct_arg_cross_01.snaps;
let n = 0;
const shaped = (macro, more) => {
  const s = SHAPES[macro.replace(/_macro$/, '')] || { size: [400, 400, 400], centre: [0, 0, 0], snaps: [] };
  return { macro, category: getModuleCategory(macro) || 'structure', isPier: isPierHarbor(macro), size: v3(s.size), centre: v3(s.centre), snaps: s.snaps.map(q => ({ position: v3(q), normal: v3(q.slice(3)) })), ...more };
};
const mk = (name, y = 0, more = {}) => shaped(`${name}_macro`, { index: ++n, key: n, position: { x: 0, y, z: 0 }, rotation: { yaw: 90, pitch: 0, roll: 90 }, ...more });
const cross = (more) => mk('struct_arg_cross_01', 0, more);
/** The station with every place of a cross filled, with crosses added for those it lacks. */
const filled = (items, opt = OPT) => {
  const missing = placeStationPattern(items, null, F, opt).info.missing;
  const all = [...items, ...Array.from({ length: missing }, () => cross({ added: true }))];
  return { all, r: placeStationPattern(all, null, F, opt) };
};

/** Everything the layout promises, for a station with all its crosses. */
function check(all, r, what, { maxHeight, maxRadius } = OPT) {
  assert.strictEqual(r.size, all.length, `${what}: every module placed`);
  assert.strictEqual(r.info.unplaced, 0, `${what}: none left over`);
  const B = all.map(it => boxOf(it, r.get(it.key))), crosses = B.filter(b => isCross(b.it)), others = B.filter(b => !isCross(b.it));
  // The middle cross, and the spine: a whole column of crosses, and nothing else in it
  const at = new Map(crosses.map(b => [`${b.v.x},${b.v.y},${b.v.z}`, b]));
  assert.strictEqual(at.size, crosses.length, `${what}: one cross per place`);
  assert.ok(at.has('0,0,0'), `${what}: a cross at the bounding centre`);
  const spine = crosses.filter(b => b.v.x === 0 && b.v.z === 0).map(b => b.v.y).sort((a, b) => a - b);
  spine.forEach((y, i) => assert.strictEqual(y, spine[0] + 400 * i, `${what}: the spine has no gap`));
  for (const b of others) assert.ok(!meets(b, { lo: { x: -200, y: -1e6, z: -200 }, hi: { x: 200, y: 1e6, z: 200 } }), `${what}: ${b.it.macro} keeps out of the spine`);
  // All the crosses are joined into one
  const seen = new Set(['0,0,0']), queue = [[0, 0, 0]];
  for (const [x, y, z] of queue) for (const [dx, dy, dz] of CROSS_SNAPS) {
    const c = [x + 2 * dx, y + 2 * dy, z + 2 * dz], k = c.join();
    if (at.has(k) && !seen.has(k)) { seen.add(k); queue.push(c); }
  }
  assert.strictEqual(seen.size, crosses.length, `${what}: every cross joined to the spine`);
  // Each module is joined to a cross of its own in an arm, point to point and face to face
  const used = new Set();
  for (const b of others) {
    if (!b.it.snaps.length) continue;
    const joined = b.it.snaps.map(s => ({ p: plus(spin(s.position, b.v.yaw), b.v), n: spin(s.normal, b.v.yaw) }))
      .map(({ p, n: d }) => at.get(`${Math.round(p.x + 200 * d.x) + 0},${Math.round(p.y + 200 * d.y) + 0},${Math.round(p.z + 200 * d.z) + 0}`))
      .filter(c => c && (c.v.x || c.v.z));
    const own = joined.find(c => !used.has(c));
    assert.ok(own, `${what}: ${b.it.macro} is joined to a cross of its own`);
    used.add(own);
  }
  // Nothing overlaps, or is out of the room, or in a pier's lane
  for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) assert.ok(!meets(B[i], B[j]), `${what}: ${B[i].it.macro} clear of ${B[j].it.macro}`);
  for (const b of B) assert.ok(b.lo.y >= -maxHeight / 2 - 2 && b.hi.y <= maxHeight / 2 + 2 && ['x', 'z'].every(k => b.lo[k] >= -maxRadius - 2 && b.hi[k] <= maxRadius + 2), `${what}: ${b.it.macro} in the room`);
  for (const p of others) for (const l of p.it.lanes || []) { const lane = boxAt(l.min, l.max, p.v); for (const b of B) assert.ok(b === p || !meets(lane, b, 0.1), `${what}: ${b.it.macro} out of ${p.it.macro}'s lane`); }
  return { others, crosses };
}
/** The level (its arms' height) of each type. */
const levelsOf = (r) => { const m = new Map(); for (const l of r.info.levels) m.set(l.macro, [...(m.get(l.macro) || []), l.y]); return m; };

// --- A small station: a level per type, clear above each other, in the blueprint's order ---
{
  const items = [mk('prod_gen_water', 500), mk('storage_arg_l_container_01', 2000), mk('prod_gen_hullparts', 1000), mk('prod_gen_hullparts', 1200), mk('hab_arg_l_01', 1500), cross()];
  const { all, r } = filled(items), { others } = check(all, r, 'small');
  assert.strictEqual(r.info.mode, 'stacked');
  const order = ['prod_gen_water', 'prod_gen_hullparts', 'hab_arg_l_01', 'storage_arg_l_container_01'].map(m => others.filter(b => b.it.macro.startsWith(m)));
  for (let i = 1; i < order.length; i++) assert.ok(Math.min(...order[i].map(b => b.lo.y)) >= Math.max(...order[i - 1].map(b => b.hi.y)) - 9, 'above the level before it');
  assert.strictEqual(order[1][0].v.y, order[1][1].v.y, 'one type, one level');
}
console.log('  ✓ a level per type in the blueprint\'s order, each module joined to the spine by an arm');

// --- Adding crosses is a choice: without it nothing is added, and nothing else is anywhere else ---
{
  const items = [mk('prod_gen_water', 500), mk('prod_gen_spices', 900), mk('prod_gen_microchips', 1400), cross(), cross(), cross()];
  const before = placeStationPattern(items, null, F, OPT);
  assert.strictEqual(before.size, items.length);
  assert.ok(before.info.missing > 0); assert.strictEqual(before.info.missing, before.info.crosses - 3);
  const own = items.slice(3).map(it => before.get(it.key));
  assert.deepStrictEqual([own[0].x, own[0].y, own[0].z], [0, 0, 0], 'the station\'s first cross at the bounding centre');
  assert.ok(own.every(p => p.x === 0 && p.z === 0 && Math.abs(p.y) <= 400), 'the others on in the spine');
  const { all, r } = filled(items);
  for (const it of items) assert.deepStrictEqual(r.get(it.key), before.get(it.key), 'adding crosses moves nothing');
  const more = [...all, cross({ added: true })], again = placeStationPattern(more, null, F, OPT);
  assert.strictEqual(again.has(more.at(-1).key), false, 'one too many: no place');
}
// --- More crosses than places: they carry on from the spine, joined ---
{
  const items = [mk('prod_gen_water', 500), mk('prod_gen_spices', 900), ...Array.from({ length: 60 }, () => cross())];
  const r = placeStationPattern(items, null, F, OPT);
  assert.strictEqual(r.info.missing, 0);
  check(items, r, 'crosses to spare');
}
console.log('  ✓ added crosses are optional and move nothing; crosses to spare carry the spine on');

// --- Too tall to stack: the levels interlock, each still at a height of its own ---
{
  const kinds = Object.keys(SHAPES).filter(k => k.startsWith('prod_')), items = kinds.map((k, i) => mk(k, i * 500));
  const { all, r } = filled(items); check(all, r, 'every production module');
  assert.strictEqual(r.info.mode, 'interlocked');
  const levels = kinds.map(k => levelsOf(r).get(`${k}_macro`));
  assert.ok(levels.every(l => l.length === 1));
  for (let i = 1; i < levels.length; i++) assert.ok(levels[i][0] > levels[i - 1][0], 'in the blueprint\'s order');
}
// --- Piers: at the top, their lanes clear ---
const laneOut = [{ min: { x: -40000, y: -2000, z: -5000 }, max: { x: -593, y: 2000, z: 5000 } }];
{
  const items = [mk('pier_arg_harbor_03', 100, { lanes: laneOut }), mk('pier_arg_harbor_03', 0, { lanes: laneOut }), ...Array.from({ length: 6 }, () => mk('storage_arg_l_container_01', 900)), ...Array.from({ length: 9 }, () => mk('prod_gen_wheat', 300)), mk('prod_gen_water', 500)];
  const { all, r } = filled(items); check(all, r, 'piers');
  assert.strictEqual(r.info.blockedPiers, 0);
  assert.strictEqual(r.info.levels[0].macro, 'pier_arg_harbor_03_macro');
}
console.log('  ✓ many types interlock around the spine; pier lanes stay clear');

// --- Real stations ---
for (const file of ['A390_3 TURRENT COMPONENTS.xml', 'A600_2 ENERGY CELL.xml', 'Prod Max.xml']) {
  const items = parseConstructionPlan(fs.readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8')).modules.map(m => shaped(m.macro, { ...m, key: m.index, lanes: /harbor_03/.test(m.macro) ? laneOut : undefined }));
  const { all, r } = filled(items); check(all, r, file);
  if (r.info.mode !== 'shared') {
    const at = new Map();
    for (const l of r.info.levels) { assert.ok(!at.has(l.y) || at.get(l.y) === l.macro, `${file}: ${l.macro} has its level to itself`); at.set(l.y, l.macro); }
  }
  console.log(`  ✓ ${file}: ${r.info.levels.length} levels (${r.info.mode}), ${r.info.crosses} crosses, ${r.info.spine} of them in the spine, ${r.info.missing} added`);
}
for (const list of [[], [cross()], [cross(), cross(), cross()], [mk('pier_arg_harbor_03')], [mk('something_unknown')]]) {
  const r = placeStationPattern(list, null, F, OPT);
  assert.ok(r.size === list.length && [...r.values()].every(v => [v.x, v.y, v.z, v.yaw].every(Number.isFinite)), 'small and odd stations');
}

// --- The decorators: Cross Spine, a layout, and Add Structures, which goes with any ---
for (const [id, name, element, layout] of [['cross-spine', 'Cross Spine', 'levels-cross', true], ['missing-crosses', 'Add Structures', 'levels-fill', false]]) {
  const row = DEFAULT_DISPLAY_VALUES.find(v => v.id === id);
  assert.strictEqual(row?.name, name);
  assert.strictEqual(isPatternDecorator(id), layout, 'whether it is a layout, which replaces the others');
  assert.deepStrictEqual(row.checkboxes.map(c => [c.id, c.name, c.checked]), [[element, name, false]]);
}
const listed = () => getActiveActionableElements().map(e => e.elementId);
clearActionableElements();
addActionableElement('missing-crosses', 0); addActionableElement('cross-spine', 0);
assert.deepStrictEqual(listed(), ['levels-fill', 'levels-cross'], 'both together');
addActionableElement('spinal-tap', 0); assert.deepStrictEqual(listed(), ['levels-fill', 'spine-upright'], 'another layout leaves Add Structures');
addActionableElement('cross-spine', 0);
const [fill, spine] = getActiveActionableElements();
// What was saved when they were Module Levels' two elements, or when it was Add Missing Crosses, becomes theirs
const old = (e, k) => ({ ...e, id: `module-levels:${e.elementId}`, decoratorId: 'module-levels', decoratorName: 'Module Levels', elementIndex: k });
const load = (list) => { store.set('x4_actionable_decorator_elements', JSON.stringify(list)); return loadActionableElements(); };
assert.deepStrictEqual(load([old(spine, 0), old(fill, 1)]), [spine, fill]);
assert.deepStrictEqual(load([{ ...fill, decoratorName: 'Add Missing Crosses', elementName: 'Add Missing Crosses' }]), [fill]);
const saved = (list) => { store.set('x4_module_display_panel_config', JSON.stringify(list)); return loadDisplayPanelConfig(); };
const palette = saved([...DEFAULT_DISPLAY_VALUES.filter(v => v.id !== 'cross-spine').map(v => (v.id === 'missing-crosses' ? { ...v, name: 'Add Missing Crosses', checkboxes: v.checkboxes.map(c => ({ ...c, name: 'Add Missing Crosses' })) } : v)), { id: 'module-levels', name: 'Module Levels', checkboxes: [{ id: 'levels-cross', name: 'Cross Spine' }] }]);
assert.deepStrictEqual(palette.map(v => v.id).sort(), DEFAULT_DISPLAY_VALUES.map(v => v.id).sort(), 'and so does the palette');
const row = palette.find(v => v.id === 'missing-crosses');
assert.deepStrictEqual([row.name, row.checkboxes[0].name], ['Add Structures', 'Add Structures']);
clearActionableElements();
console.log('[SUCCESS] Cross Spine and Add Structures');
