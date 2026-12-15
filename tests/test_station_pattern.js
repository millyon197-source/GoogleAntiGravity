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
  assert.ok(/not in the blueprint/.test(describeStationPatterns(q).spokes), 'the label says so');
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

// --- 6. The Station Pattern decorator in the Layout panel ---
{
  const store = {};
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
  const panel = await import('../src/module-display-panel.js');
  const dec = panel.DEFAULT_DISPLAY_VALUES.find(v => v.id === 'station-pattern');
  assert.deepStrictEqual(dec.checkboxes.map(c => c.name), ['Radial Spokes', 'Helical Twist', 'Point Symmetry', 'Below-Dock Ring']);
  assert.deepStrictEqual(dec.checkboxes.map(c => panel.stationPatternKeyOf(c.behaviorKey)), ['spokes', 'helix', 'symmetry', 'ring']);
  // A configuration stored before the decorator existed gets it
  store.x4_module_display_panel_config = JSON.stringify(panel.DEFAULT_DISPLAY_VALUES.filter(v => v.id !== 'station-pattern'));
  assert.ok(panel.loadDisplayPanelConfig().some(v => v.id === 'station-pattern'), 'an old stored configuration gains the decorator');
  // The pattern elements combine; a Layout Mode element and a pattern element replace each other
  panel.clearActionableElements();
  panel.addActionableElement('station-pattern', 0);
  panel.addActionableElement('station-pattern', 1);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.elementId), ['pattern-spokes', 'pattern-helix'], 'patterns combine');
  panel.addActionableElement('layout-mode', 0);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.decoratorId), ['layout-mode'], 'a Layout Mode element replaces the patterns');
  panel.addActionableElement('station-pattern', 3);
  assert.deepStrictEqual(panel.getActiveActionableElements().map(e => e.elementId), ['pattern-ring'], 'a pattern replaces the Layout Mode element');
  // The element's label comes from the viewer's patterns
  const viewer = { getStationPatterns: () => p };
  assert.deepStrictEqual(panel.getStationPatternDetail('pattern-ring', viewer), { present: true, text: describeStationPatterns(p).ring });
  panel.clearActionableElements();
}
console.log('  ✓ Station Pattern decorator: four elements that combine, one layout at a time with Layout Mode, labels from the blueprint');

console.log('✓ Verified: station patterns detected from the blueprint and laid out from them.');
