import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseConstructionPlan } from '../packages/adapter-xml/src/index.js';
import { getModuleCategory, isPierHarbor } from '../packages/catalog/src/modules.js';
import { detectStationPatterns, describeStationPatterns, placeStationPattern, DEFAULT_STATION_PATTERN } from '../packages/domain/src/services/station-pattern.js';

console.log('--- Station Pattern: detection from a blueprint, and the layout from the patterns ---');

const here = path.dirname(fileURLToPath(import.meta.url));
const planOf = (file, size = { x: 100, y: 100, z: 100 }) => parseConstructionPlan(fs.readFileSync(path.join(here, 'fixtures', file), 'utf8')).modules
  .map(m => ({ ...m, key: m.index, category: getModuleCategory(m.macro), isPier: isPierHarbor(m.macro), size }));
const norm = (a) => { let d = ((a % 360) + 360) % 360; if (d > 180) d -= 360; return d; };
const ALL = { spokes: true, helix: true, symmetry: true, ring: true };

// --- 1. A600's patterns, measured from its blueprint ---
const A600 = planOf('A600_2 ENERGY CELL.xml');
const p = detectStationPatterns(A600);
assert.deepStrictEqual(p.axis, { x: 2175.3, z: 97.9 }, 'the axis is the habitats\' column');
assert.strictEqual(p.baseY, -5800, 'the base level is where the docks and structure are');
assert.ok(p.spokes.present, 'A600 has radial spokes');
assert.strictEqual(p.spokes.count, 8);
assert.strictEqual(p.spokes.angleStep, 45);
assert.strictEqual(p.spokes.step, 800, 'a spoke module every 800 m');
assert.strictEqual(p.spokes.pierGap, 600, 'the piers 600 m past the spoke ends');
assert.ok(p.spokes.hubDock, 'a dock area at the hub');
assert.ok(p.helix.present, 'A600 has the helical twist');
assert.strictEqual(p.helix.levels, 17);
assert.strictEqual(p.helix.levelHeight, 400);
assert.strictEqual(p.helix.twist, 5, '5° further per level');
assert.strictEqual(p.helix.arms, 2);
assert.strictEqual(p.helix.perArm, 5);
assert.strictEqual(p.helix.armStart, 1300);
assert.strictEqual(p.helix.armPitch, 1000);
assert.deepStrictEqual([...p.helix.armHeadings].sort((a, b) => a - b), [0, 180], 'two arms, opposite');
assert.ok(p.symmetry.present, 'A600 has point symmetry');
assert.strictEqual(p.symmetry.order, 2, 'a half turn, not a quarter turn');
assert.deepStrictEqual(p.symmetry.outliers, [269], 'dock area #269 has no partner');
assert.ok(p.ring.present, 'A600 has storage in a ring below the docks');
assert.strictEqual(p.ring.drop, 1000);
assert.strictEqual(p.ring.radius, 1400);
assert.strictEqual(p.ring.count, 8);
assert.ok(p.ring.centre, 'and one under the hub');
const labels = describeStationPatterns(p);
assert.ok(/8 spokes, 45° apart/.test(labels.spokes) && /5° per level/.test(labels.helix) && /#269/.test(labels.symmetry) && /ring of 8 at 1400 m/.test(labels.ring), 'the labels say what was found');
console.log('  ✓ A600: 8 spokes at 45°, a 17-level column turning 5° per level with 2 arms of 5, a half-turn symmetry, a ring of 9 storage below');

// --- 2. All four patterns rebuild A600 as it was (relative to the axis and the base level) ---
const relOf = (m) => ({ x: m.position.x - p.axis.x, y: m.position.y - p.baseY, z: m.position.z - p.axis.z, yaw: m.rotation.yaw });
const same = (o, r) => Math.hypot(o.x - r.x, o.y - r.y, o.z - r.z) < 5 && Math.abs(norm(o.yaw - r.yaw)) < 0.5;
const all = placeStationPattern(A600, p, ALL);
assert.strictEqual(all.size, A600.length, 'every module placed');
const wrong = A600.filter(m => !same(all.get(m.index), relOf(m))).map(m => m.index);
assert.deepStrictEqual(wrong, [], 'every module where the blueprint has it');
// and with A600's real sizes (1 km production snapped end to end against a 1.2 km habitat), at a
// 10 km plot's reach
const realSize = (m) => m.category === 'production' ? { x: 1000, y: 300, z: 300 } : m.category === 'habitation' ? { x: 1200, y: 400, z: 1200 } : { x: 100, y: 100, z: 100 };
const A600real = A600.map(m => ({ ...m, size: realSize(m) }));
const real = placeStationPattern(A600real, p, ALL, { maxRadius: 9500, maxHeight: 19000 });
assert.deepStrictEqual(A600real.filter(m => !same(real.get(m.index), relOf(m))).map(m => m.index), [], 'every module where the blueprint has it, at real sizes');
console.log('  ✓ Spokes + Twist + Symmetry + Ring rebuild all 269 A600 modules in their blueprint pose (also at real sizes)');

// --- 3. Each pattern changes only its own part ---
const changed = (f) => { const o = placeStationPattern(A600, p, { ...ALL, ...f }); const c = {}; for (const m of A600) if (!same(o.get(m.index), relOf(m))) c[m.category] = (c[m.category] || 0) + 1; return { o, c }; };
{
  const { o, c } = changed({ helix: false });
  assert.deepStrictEqual(Object.keys(c).sort(), ['habitation', 'production'], 'without the twist only the column and its arms change');
  const habYaws = new Set(A600.filter(m => m.category === 'habitation').map(m => Math.round(o.get(m.index).yaw)));
  assert.strictEqual(habYaws.size, 1, 'every level faces the same way');
}
{
  const { o, c } = changed({ symmetry: false });
  assert.deepStrictEqual(Object.keys(c), ['production'], 'without symmetry only the arms change');
  const levelHeadings = new Map();
  for (const m of A600.filter(x => x.category === 'production')) {
    const v = o.get(m.index), k = Math.round(v.y);
    (levelHeadings.get(k) || levelHeadings.set(k, new Set()).get(k)).add(Math.round(Math.atan2(v.x, v.z) * 180 / Math.PI));
  }
  assert.ok([...levelHeadings.values()].every(s => s.size === 1), 'one arm per level');
}
{
  const { o, c } = changed({ ring: false });
  assert.deepStrictEqual(Object.keys(c), ['storage'], 'without the ring only storage changes');
  assert.ok(A600.filter(m => m.category === 'storage').every(m => o.get(m.index).y > 0), 'no storage below the docks');
}
{
  const { o, c } = changed({ spokes: false });
  assert.deepStrictEqual(Object.keys(c).sort(), ['docks', 'structure'], 'without spokes only the base frame and piers change');
  const frame = A600.filter(m => m.category === 'structure' && !/vertical/.test(m.macro)).map(m => Math.round(Math.hypot(o.get(m.index).x, o.get(m.index).z)));
  assert.strictEqual(new Set(frame).size, 1, 'the frame is one ring round the axis');
}
console.log('  ✓ Turning a pattern off changes only its part: twist → column, symmetry → arms, ring → storage, spokes → frame and piers');

// --- 4. A plan without the patterns: detected as absent, laid out with A600's values ---
{
  const plan = planOf('A390_3 TURRENT COMPONENTS.xml', { x: 400, y: 300, z: 600 });
  const q = detectStationPatterns(plan);
  assert.ok(!q.spokes.present && !q.helix.present && !q.ring.present, 'A390 has no spokes, twist or ring');
  assert.strictEqual(q.spokes.count, DEFAULT_STATION_PATTERN.spokes.count, 'A600\'s values where the blueprint lacks a pattern');
  assert.strictEqual(q.helix.twist, DEFAULT_STATION_PATTERN.helix.twist);
  assert.ok(/^not seen/.test(describeStationPatterns(q).spokes), 'the label says so');
assert.ok(Object.values(describeStationPatterns(q)).every(t => !/^not/.test(t) || /^not seen \(uses /.test(t)), 'every missing pattern reads "not seen"');
  const o = placeStationPattern(plan, q, ALL);
  assert.strictEqual(o.size, plan.length, 'every module placed');
  const spots = new Set([...o.values()].map(v => `${Math.round(v.x)},${Math.round(v.y)},${Math.round(v.z)}`));
  assert.strictEqual(spots.size, plan.length, 'no two modules on one spot');
  const habs = plan.filter(m => m.category === 'habitation').map(m => o.get(m.index));
  assert.ok(habs.every(v => Math.hypot(v.x, v.z) < 1), 'habitats on the axis');
  const piers = plan.filter(m => m.isPier).map(m => o.get(m.index));
  const hd = (v) => Math.atan2(v.x, v.z) * 180 / Math.PI;
  for (const pv of piers) {
    const onSpoke = plan.filter(m => m.category === 'structure').map(m => o.get(m.index)).filter(v => Math.abs(v.y) < 1 && Math.abs(norm(hd(v) - hd(pv))) < 1);
    assert.ok(onSpoke.every(v => Math.hypot(v.x, v.z) < Math.hypot(pv.x, pv.z)), 'each pier past the end of its spoke');
  }
}
console.log('  ✓ A plan without the patterns: found absent, laid out with A600\'s values, every module on its own spot');

// --- 5. A big plan stays inside the room it is given ---
{
  const plan = planOf('ebi trading station.xml', { x: 300, y: 200, z: 300 });
  const o = placeStationPattern(plan, detectStationPatterns(plan), ALL, { maxHeight: 9000, maxRadius: 7000 });
  const ys = [...o.values()].map(v => v.y);
  assert.ok(Math.max(...ys) <= 9000 + 1, `the column no taller than maxHeight (${Math.round(Math.max(...ys))})`);
  const big = planOf('Planar - Paranid.xml', { x: 300, y: 200, z: 300 });
  const ob = placeStationPattern(big, detectStationPatterns(big), ALL, { maxHeight: 16000, maxRadius: 7000 });
  const frame = big.filter(m => m.category === 'structure').map(m => ob.get(m.index));
  assert.ok(frame.every(v => Math.hypot(v.x, v.z) <= 7000 + 300), 'the frame no wider than maxRadius (it continues on a level below)');
  assert.ok(new Set(frame.map(v => Math.round(v.y))).size > 1, 'several frame levels');
}
console.log('  ✓ Big plans: the column stops at maxHeight, the frame at maxRadius');

// --- 6. Linear rows: Prod Max's, found and rebuilt; A600 (no rows) laid out as rows ---
{
  const PM = planOf('Prod Max.xml');
  const pm = detectStationPatterns(PM);
  const L = pm.linear;
  assert.ok(L.present, 'Prod Max is built in rows');
  assert.strictEqual(L.direction, 90, 'along the blueprint\'s X axis');
  assert.strictEqual(L.step, 400, 'copies 400 m apart');
  assert.ok(L.inRows / L.total >= 0.5 && L.rows >= 30, 'most modules in rows');
  assert.strictEqual(L.layers.habitation.above, 1000, 'habitats 1 km over the spine');
  assert.strictEqual(L.layers.production.pitch, 800, 'production every 800 m');
  assert.ok(/in \d+ rows, every 400 m/.test(describeStationPatterns(pm).linear), 'the label says what was found');
  // with the rows in the blueprint, every module keeps its pose (relative to the footprint's middle)
  const o = placeStationPattern(PM, pm, { linear: true });
  const moved = PM.filter(m => { const v = o.get(m.index); return Math.hypot(v.x - (m.position.x - L.centre.x), v.y - (m.position.y - pm.baseY), v.z - (m.position.z - L.centre.z)) > 1 || Math.abs(norm(v.yaw - m.rotation.yaw)) > 0.5; });
  assert.deepStrictEqual(moved.map(m => m.index), [], 'Prod Max rebuilt as it was');
  // Fresh Rows: Prod Max laid out anew, with its own direction, step and layers
  {
    const sz = { production: { x: 300, y: 300, z: 1000 }, habitation: { x: 1200, y: 400, z: 1200 }, structure: { x: 400, y: 100, z: 100 }, storage: { x: 400, y: 400, z: 400 }, docks: { x: 600, y: 300, z: 600 } };
    const items = PM.map(m => ({ ...m, size: m.isPier ? { x: 800, y: 400, z: 6400 } : sz[m.category] || { x: 300, y: 300, z: 300 } }));
    const f = placeStationPattern(items, pm, { linearFresh: true }, { maxRadius: 9500 });
    assert.strictEqual(f.size, items.length, 'every module placed');
    const kept = items.filter(m => { const v = f.get(m.index); return Math.hypot(v.x - (m.position.x - L.centre.x), v.z - (m.position.z - L.centre.z)) < 1; });
    assert.ok(kept.length < items.length / 20, 'laid out anew, not as the blueprint has it');
    const B = items.map(it => { const v = f.get(it.key), q = it.size, a = v.yaw * Math.PI / 180, c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a)); const hx = (c * q.x + sn * q.z) / 2, hz = (sn * q.x + c * q.z) / 2; return [v.x - hx, v.x + hx, v.y - q.y / 2, v.y + q.y / 2, v.z - hz, v.z + hz]; });
    const linked = (a, b) => (a.isPier || b.isPier) && (a.predecessor?.index === b.index || b.predecessor?.index === a.index);
    let ov = 0;
    for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) { const a = B[i], b = B[j]; if (!linked(items[i], items[j]) && Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 1 && Math.min(a[3], b[3]) - Math.max(a[2], b[2]) > 1 && Math.min(a[5], b[5]) - Math.max(a[4], b[4]) > 1) ov++; }
    assert.strictEqual(ov, 0, 'nothing overlaps but a pier and its mount');
    assert.ok(B.every(b => Math.max(Math.abs(b[0]), Math.abs(b[1]), Math.abs(b[4]), Math.abs(b[5])) <= 9500 + 1), 'within maxRadius');
    const ys = (c) => new Set(items.filter(m => m.category === c && !m.isPier).map(m => Math.round(f.get(m.key).y)));
    assert.ok(ys('habitation').has(1000) && ys('production').has(600) && ys('production').has(-600), 'Prod Max\'s layers: habitats 1 km over the spine, production 600 m above and below');
    // the rows run along X (Prod Max's direction): a production row shares one z
    const prodRows = new Map();
    for (const m of items.filter(q => q.category === 'production')) { const v = f.get(m.key); const k = `${Math.round(v.y)}|${Math.round(v.z)}`; prodRows.set(k, (prodRows.get(k) || 0) + 1); }
    assert.ok(Math.max(...prodRows.values()) >= 8, 'production in rows along X');
  }
  // the radial patterns are not Prod Max's; A600's rows are not there
  assert.ok(!pm.spokes.present && !pm.helix.present && !pm.ring.present, 'Prod Max has no radial pattern');
  assert.ok(!p.linear.present, 'A600 is not built in rows');
  assert.strictEqual(p.linear.direction, 90, 'so the rows layout uses the defaults');
  // A600 laid out in rows (real-ish sizes): rows along the direction, every module once, no overlaps
  const sz = { production: { x: 300, y: 300, z: 1000 }, habitation: { x: 1200, y: 400, z: 1200 }, structure: { x: 400, y: 100, z: 100 }, storage: { x: 400, y: 400, z: 400 }, docks: { x: 600, y: 300, z: 600 } };
  const items = A600.map(m => ({ ...m, size: m.isPier ? { x: 400, y: 300, z: 2000 } : sz[m.category] || { x: 300, y: 300, z: 300 } }));
  const r = placeStationPattern(items, p, { linear: true, spokes: true, helix: true }, { maxRadius: 9500 });
  assert.strictEqual(r.size, items.length, 'every module placed');
  const box = (it) => { const v = r.get(it.key), q = it.size, a = v.yaw * Math.PI / 180, c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a)); const hx = (c * q.x + sn * q.z) / 2, hz = (sn * q.x + c * q.z) / 2; return [v.x - hx, v.x + hx, v.y - q.y / 2, v.y + q.y / 2, v.z - hz, v.z + hz]; };
  const B = items.map(box);
  let ov = 0;
  for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) { const a = B[i], b = B[j]; if (Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 1 && Math.min(a[3], b[3]) - Math.max(a[2], b[2]) > 1 && Math.min(a[5], b[5]) - Math.max(a[4], b[4]) > 1) ov++; }
  assert.strictEqual(ov, 0, 'no two modules overlap');
  assert.ok(B.every(b => Math.max(Math.abs(b[0]), Math.abs(b[1]), Math.abs(b[4]), Math.abs(b[5])) <= 9500 + 1), 'within maxRadius');
  const at = (c) => items.filter(m => m.category === c).map(m => r.get(m.key));
  assert.ok(at('structure').some(v => v.y === 0) && at('habitation').every(v => v.y >= 1000) && at('storage').every(v => v.y < 0), 'a spine at the base, habitats above, storage below');
  const prodRows = new Set(at('production').map(v => `${Math.round(v.y)}|${Math.round(v.z)}`));
  assert.ok(prodRows.size < at('production').length / 10, 'production in a few long rows');
  // piers past the spine ends, each with its mount (the module the plan connects it to) as in the blueprint
  const pierIdx = new Set(items.filter(m => m.isPier).map(m => m.index));
  const mountsOf = items.filter(m => !m.isPier && (pierIdx.has(m.predecessor?.index) || items.some(q => q.isPier && q.predecessor?.index === m.index)));
  assert.ok(mountsOf.length > 0, 'A600\'s piers have mounts');
  const spineX = Math.max(...items.filter(m => m.category === 'structure' && !mountsOf.includes(m)).map(m => r.get(m.key)).filter(v => v.y === 0).map(v => Math.abs(v.x)));
  assert.ok(items.filter(m => m.isPier).every(m => Math.abs(r.get(m.key).x) > spineX), 'piers past the spine ends');
  for (const mt of mountsOf) {
    const pier = items.find(q => q.isPier && (q.predecessor?.index === mt.index || mt.predecessor?.index === q.index));
    const a0 = Math.hypot(mt.position.x - pier.position.x, mt.position.y - pier.position.y, mt.position.z - pier.position.z);
    const vm = r.get(mt.key), vp = r.get(pier.key);
    assert.ok(Math.abs(Math.hypot(vm.x - vp.x, vm.y - vp.y, vm.z - vp.z) - a0) < 1, 'a mount stays as far from its pier as in the blueprint');
    assert.ok(Math.abs(norm((vm.yaw - vp.yaw) - (mt.rotation.yaw - pier.rotation.yaw))) < 0.5, 'and turned with it');
  }
}
{
  // Two modules make a row: pairs on their own floors, 400 or 800 m apart, are rows; single modules are not
  const mod = (index, x, y, z) => ({ index, key: index, macro: 'prod_gen_graphene_macro', category: 'production', isPier: false, position: { x, y, z }, rotation: { yaw: 0, pitch: 0, roll: 0 } });
  const pairs = [mod(1, 0, 0, 0), mod(2, 0, 0, 400), mod(3, 900, -800, 0), mod(4, 900, -800, 800), mod(5, 300, -1600, 0), mod(6, 300, -1600, 400)];
  const l2 = detectStationPatterns(pairs).linear;
  assert.ok(l2.present && l2.rows === 3 && l2.inRows === 6, 'rows of two count');
  assert.strictEqual(l2.direction, 0, 'along z');
  assert.strictEqual(l2.step, 400);
  // the heights are the defaults here (no spine to measure them from), so the label leaves them out
  assert.deepStrictEqual([l2.layers.production.above, l2.layers.production.below], [600, -600], 'default heights');
  assert.strictEqual(describeStationPatterns({ ...p, linear: l2 }).linear, '6 of 6 modules in 3 rows, every 400 m');
  // The direction is the one with the most modules in rows, not the most aligned pairs: one row of 8
  // along z has 28 pairs, but the six rows of two along x hold 12 modules
  const mixed = [...Array(8)].map((_, i) => mod(i + 1, 0, 0, i * 400));
  for (let i = 0; i < 6; i++) mixed.push(mod(9 + 2 * i, 0, -800 * (i + 1), 0), mod(10 + 2 * i, 800, -800 * (i + 1), 0));
  const lm = detectStationPatterns(mixed).linear;
  assert.ok(lm.present && lm.direction === 90 && lm.rows === 6 && lm.inRows === 12, 'the direction with the most modules in rows');
  const singles = pairs.filter(m => m.index % 2);
  assert.ok(!detectStationPatterns(singles).linear.present, 'one module is no row');
  // ... and plans that are not built in rows still are not
  assert.ok(!p.linear.present && !detectStationPatterns(planOf('A390_3 TURRENT COMPONENTS.xml')).linear.present, 'A600 and A390 are still not row-built');
}
console.log('  ✓ Linear rows: Prod Max found in rows along X every 400 m, rebuilt as it was or (Fresh Rows) as new rows; A600 laid out as rows without overlaps');

// --- 7. The Radial Pattern and Row Pattern decorators in the Layout panel ---
{
  const store = {};
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
  const panel = await import('../src/module-display-panel.js');
  const dec = panel.DEFAULT_DISPLAY_VALUES.find(v => v.id === 'station-pattern');
  assert.strictEqual(dec.name, 'Radial Pattern', 'the radial decorator is named Radial Pattern');
  assert.deepStrictEqual(dec.checkboxes.map(c => c.name), ['Radial Spokes', 'Helical Twist', 'Point Symmetry', 'Below-Dock Ring']);
  assert.deepStrictEqual(dec.checkboxes.map(c => panel.stationPatternKeyOf(c.behaviorKey)), ['spokes', 'helix', 'symmetry', 'ring']);
  const rows = panel.DEFAULT_DISPLAY_VALUES.find(v => v.id === 'row-pattern');
  assert.deepStrictEqual(rows.checkboxes.map(c => c.name), ['Linear Rows', 'Fresh Rows']);
  assert.deepStrictEqual(rows.checkboxes.map(c => panel.stationPatternKeyOf(c.behaviorKey)), ['linear', 'linear']);
  // A configuration stored before the decorators existed gets them
  store.x4_module_display_panel_config = JSON.stringify(panel.DEFAULT_DISPLAY_VALUES.filter(v => !panel.isPatternDecorator(v.id)));
  assert.ok(panel.PATTERN_DECORATORS.every(id => panel.loadDisplayPanelConfig().some(v => v.id === id)), 'an old stored configuration gains both decorators');
  // ... and one stored while the row elements were in Station Pattern has them in Row Pattern only,
  // and the decorator renamed
  const old = JSON.parse(JSON.stringify(panel.DEFAULT_DISPLAY_VALUES.filter(v => v.id !== 'row-pattern')));
  old.find(v => v.id === 'station-pattern').checkboxes.push(...JSON.parse(JSON.stringify(rows.checkboxes)));
  old.find(v => v.id === 'station-pattern').name = 'Station Pattern';
  store.x4_module_display_panel_config = JSON.stringify(old);
  const loaded = panel.loadDisplayPanelConfig();
  assert.deepStrictEqual(loaded.find(v => v.id === 'station-pattern').checkboxes.map(c => c.id), dec.checkboxes.map(c => c.id), 'the row elements leave Station Pattern');
  assert.strictEqual(loaded.find(v => v.id === 'station-pattern').name, 'Radial Pattern', 'a stored Station Pattern is renamed Radial Pattern');
  assert.deepStrictEqual(loaded.find(v => v.id === 'row-pattern').checkboxes.map(c => c.id), ['pattern-linear', 'pattern-linear-fresh'], 'and are in Row Pattern');
  // The radial elements combine; a Layout Mode element and a pattern element replace each other
  panel.clearActionableElements();
  panel.addActionableElement('station-pattern', 0);
  panel.addActionableElement('station-pattern', 1);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.elementId), ['pattern-spokes', 'pattern-helix'], 'patterns combine');
  panel.addActionableElement('layout-mode', 0);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.decoratorId), ['layout-mode'], 'a Layout Mode element replaces the patterns');
  panel.addActionableElement('station-pattern', 3);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.elementId), ['pattern-ring'], 'a pattern replaces the Layout Mode element');
  // A row element and the radial patterns replace each other; so do the two row elements
  panel.addActionableElement('row-pattern', 0);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.elementId), ['pattern-linear'], 'Linear Rows replaces the radial patterns');
  panel.addActionableElement('station-pattern', 0);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.elementId), ['pattern-spokes'], 'a radial pattern replaces Linear Rows');
  panel.addActionableElement('row-pattern', 1);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.elementId), ['pattern-linear-fresh'], 'Fresh Rows replaces the radial patterns');
  panel.addActionableElement('row-pattern', 0);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.elementId), ['pattern-linear'], 'and Linear Rows replaces Fresh Rows');
  panel.addActionableElement('layout-mode', 0);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.decoratorId), ['layout-mode'], 'a Layout Mode element replaces a row element');
  // The elements' labels come from the viewer's patterns
  const viewer = { getStationPatterns: () => p };
  assert.deepStrictEqual(panel.getStationPatternDetail('pattern-ring', viewer), { present: true, text: describeStationPatterns(p).ring, defaultsFrom: 'A600' });
  assert.strictEqual(panel.getStationPatternDetail('pattern-linear-fresh', viewer).defaultsFrom, 'Prod Max', 'rows a blueprint lacks take Prod Max\'s values');
  panel.clearActionableElements();
}
console.log('  ✓ Radial Pattern decorator (the radial four, combining) and Row Pattern (Linear Rows, Fresh Rows): one layout at a time, labels from the blueprint ("not seen" where it lacks one)');

console.log('✓ Verified: station patterns detected from the blueprint and laid out from them.');
