/**
 * Spinal Tap: a central spine with the modules branching off it on ribs, upright or lying; and its
 * decorator, which replaces one of that name made by hand with "+ Value".
 */
import assert from 'node:assert';
import fs from 'node:fs';
import { parseConstructionPlan } from '../packages/adapter-xml/src/index.js';
import { getModuleCategory, isPierHarbor } from '../packages/catalog/src/modules.js';
import { placeStationPattern } from '../packages/domain/src/services/station-pattern.js';

console.log('[*] Testing the Spinal Tap layout...');
const SIZE = { production: { x: 300, y: 300, z: 1000 }, habitation: { x: 1200, y: 400, z: 1200 }, structure: { x: 400, y: 100, z: 100 }, storage: { x: 400, y: 400, z: 400 }, docks: { x: 600, y: 300, z: 600 } };
const planOf = (file) => parseConstructionPlan(fs.readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8')).modules.map(m => {
  const category = getModuleCategory(m.macro), isPier = isPierHarbor(m.macro);
  return { ...m, key: m.index, category, isPier, size: isPier ? { x: 800, y: 400, z: 2400 } : SIZE[category] || { x: 300, y: 300, z: 300 } };
});
const norm = (a) => { let d = ((a % 360) + 360) % 360; if (d > 180) d -= 360; return d; };
const linked = (a, b) => (a.isPier || b.isPier) && (a.predecessor?.index === b.index || b.predecessor?.index === a.index);

const fixtures = fs.readdirSync(new URL('./fixtures/', import.meta.url)).filter(f => /A600_2|PROD ?MAX|A390_3/i.test(f));
assert.ok(fixtures.length >= 3, `fixtures: ${fixtures}`);
for (const file of fixtures) {
  const items = planOf(file);
  for (const lying of [false, true]) {
    const name = `${file}, ${lying ? 'lying' : 'upright'}`;
    const r = placeStationPattern(items, null, lying ? { spineLying: true } : { spineUpright: true }, { maxRadius: 9500, maxHeight: 19000 });
    assert.strictEqual(r.size, items.length, `${name}: every module placed once`);
    const B = items.map(it => { const v = r.get(it.key), q = it.size, a = v.yaw * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a)); const h = { x: (c * q.x + s * q.z) / 2, y: q.y / 2, z: (s * q.x + c * q.z) / 2 }; return { lo: { x: v.x - h.x, y: v.y - h.y, z: v.z - h.z }, hi: { x: v.x + h.x, y: v.y + h.y, z: v.z + h.z } }; });
    const over = [];
    for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) if (!linked(items[i], items[j]) && ['x', 'y', 'z'].every(k => Math.min(B[i].hi[k], B[j].hi[k]) - Math.max(B[i].lo[k], B[j].lo[k]) > 1)) over.push([items[i].index, items[j].index]);
    assert.deepStrictEqual(over.slice(0, 5), [], `${name}: nothing overlaps but a pier and its mount`);
    const reach = Math.max(...B.flatMap(b => ['x', 'z'].flatMap(k => [-b.lo[k], b.hi[k]])));
    const height = Math.max(...B.map(b => b.hi.y)) - Math.min(...B.map(b => b.lo.y));
    assert.ok(reach <= 9501 && height <= 19001, `${name}: fits a 20 km plot (reach ${Math.round(reach)}, height ${Math.round(height)})`);
    // The spine: structure on the axis, over most of the station's length
    const [A, ...across] = lying ? ['x', 'z', 'y'] : ['y', 'x', 'z'];
    const pose = (it) => r.get(it.key);
    const onAxis = items.filter(it => across.every(k => Math.abs(pose(it)[k]) < 1));
    assert.ok(onAxis.length > 0 && onAxis.every(it => it.category === 'structure'), `${name}: the spine is structure`);
    // Every other module on a rib: off the axis in one direction only
    const mounts = new Set(items.filter(it => it.category === 'structure' && items.some(q => q.isPier && linked(q, it))));
    const ribs = items.filter(it => !onAxis.includes(it) && !mounts.has(it));
    assert.ok(ribs.every(it => across.filter(k => Math.abs(pose(it)[k]) > 1).length === 1), `${name}: the rest branches straight off it`);
    const sides = new Set(ribs.map(it => across.map(k => Math.sign(Math.round(pose(it)[k]))).join()));
    assert.strictEqual(sides.size, 4, `${name}: on four sides`);
    // Piers horizontal, pointing outward, no module further out on their level
    for (const p of items.filter(it => it.isPier)) {
      const v = pose(p), k = across.find(q => Math.abs(v[q]) > 1);
      assert.notStrictEqual(k, 'y', `${name}: no pier above or below a lying spine`);
      assert.ok(Math.abs(norm(v.yaw - (k === 'x' ? 90 : 0) - (v[k] < 0 ? 180 : 0))) < 0.5, `${name}: pier #${p.index} points outward`);
      const i = items.indexOf(p);
      assert.ok(!B.some((b, j) => j !== i && Math.min(b.hi[A], B[i].hi[A]) - Math.max(b.lo[A], B[i].lo[A]) > 1 && Math.sign(v[k]) * (r.get(items[j].key)[k] - v[k]) > 1 && ['x', 'y', 'z'].filter(q => q !== k).every(q => Math.min(b.hi[q], B[i].hi[q]) - Math.max(b.lo[q], B[i].lo[q]) > 1)), `${name}: nothing in front of pier #${p.index}`);
      const mt = items.find(q => mounts.has(q) && linked(p, q));
      if (mt) {
        const d = (f) => Math.hypot(f(mt).x - f(p).x, f(mt).y - f(p).y, f(mt).z - f(p).z);
        const first = items.filter(q => q.isPier && linked(q, mt));
        if (first.length === 1) assert.ok(Math.abs(d(pose) - d(it => it.position)) < 1, `${name}: its mount goes with it`);
      }
    }
    console.log(`  ✓ ${name}: ${items.length} modules, spine of ${onAxis.length}, reach ${Math.round(reach)} m, height ${Math.round(height)} m`);
  }
}
// Small and odd stations: no structure, one module, only piers
const mk = (index, category, isPier = false) => ({ index, key: index, macro: `${category}_x_macro`, category, isPier, size: isPier ? { x: 800, y: 400, z: 2400 } : SIZE[category], position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } });
for (const list of [[], [mk(1, 'structure')], [mk(1, 'docks')], [mk(1, 'docks', true), mk(2, 'docks', true)], [mk(1, 'docks'), mk(2, 'docks'), mk(3, 'docks', true)]]) {
  for (const f of [{ spineUpright: true }, { spineLying: true }]) {
    const r = placeStationPattern(list, null, f);
    assert.strictEqual(r.size, list.length);
    assert.ok([...r.values()].every(v => [v.x, v.y, v.z, v.yaw].every(Number.isFinite)));
  }
}

// A model whose box is off its origin is centred by its box
{
  const list = [...Array(6)].map((_, i) => ({ ...mk(i + 1, 'production'), centre: { x: 30, y: 190, z: -200 } }));
  for (const f of [{ spineUpright: true }, { spineLying: true }]) {
    const plain = placeStationPattern(list.map(({ centre, ...it }) => it), null, f), r = placeStationPattern(list, null, f);
    for (const it of list) {
      const v = r.get(it.key), w = plain.get(it.key), a = v.yaw * Math.PI / 180;
      const box = { x: v.x + 30 * Math.cos(a) - 200 * Math.sin(a), y: v.y + 190, z: v.z - 30 * Math.sin(a) - 200 * Math.cos(a) };
      assert.ok(Math.hypot(box.x - w.x, box.y - w.y, box.z - w.z) < 1, 'the box goes where a centred model would');
    }
  }
}
// Upright, the piers are at the spine's ends, 2 km (half a docking lane) from the nearest other module
{
  const items = planOf('A600_2 ENERGY CELL.xml'), r = placeStationPattern(items, null, { spineUpright: true }, { maxRadius: 9500, maxHeight: 19000 });
  const piers = items.filter(it => it.isPier), ribs = items.filter(it => !it.isPier && !piers.some(p => linked(p, it)) && Math.abs(r.get(it.key).x) + Math.abs(r.get(it.key).z) > 1);
  for (const p of piers) assert.ok(ribs.every(it => Math.abs(r.get(it.key).y - r.get(p.key).y) - it.size.y / 2 >= 1999), `pier #${p.index}: lane clear`);
}

// A pier the blueprint has upside down or on its side is levelled, its mount turned with it: the
// mount's pose relative to the pier is the blueprint's
{
  const THREE = await import('three');
  const { computeModuleGroupRotation } = await import('../packages/adapter-three/src/math/rotation-math.js');
  const matrix = (pos, rot) => new THREE.Matrix4().compose(new THREE.Vector3(pos.x, pos.y, -pos.z), new THREE.Quaternion().setFromEuler(computeModuleGroupRotation(rot.yaw, rot.pitch, rot.roll)), new THREE.Vector3(1, 1, 1));
  for (const [yaw, pitch, roll] of [[0, 0, 0], [-90, 0, 180], [30, 0, 90], [0, 0, -90], [135, 20, 60]]) {
    const pier = { ...mk(1, 'docks', true), position: { x: 500, y: 100, z: -900 }, rotation: { yaw, pitch, roll }, predecessor: { index: 2 } };
    const mount = { ...mk(2, 'structure'), position: { x: 900, y: 300, z: -500 }, rotation: { yaw: 45, pitch: 0, roll: 180 } };
    for (const f of [{ spineUpright: true }, { spineLying: true }]) {
      const r = placeStationPattern([pier, mount, mk(3, 'structure')], null, f), v = r.get(1), w = r.get(2);
      assert.deepStrictEqual([v.pitch, v.roll], [0, 0], 'the pier is level');
      const was = matrix(pier.position, pier.rotation).invert().multiply(matrix(mount.position, mount.rotation)), is = matrix(v, v).invert().multiply(matrix(w, w));
      assert.ok(was.elements.every((x, i) => Math.abs(x - is.elements[i]) < 0.01), `mount kept with a pier at ${yaw}/${pitch}/${roll}`);
    }
  }
}

// The decorator
const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const panel = await import('../src/module-display-panel.js');
const tap = panel.DEFAULT_DISPLAY_VALUES.find(v => v.id === 'spinal-tap');
assert.deepStrictEqual([tap.name, ...tap.checkboxes.map(c => c.name)], ['Spinal Tap', 'Upright Spine', 'Lying Spine']);
assert.strictEqual(panel.getStationPatternDetail('spine-upright', { getStationPatterns: () => ({}) }), null, 'no blueprint tag: it takes nothing from the blueprint');
panel.addActionableElement('row-pattern', 0);
panel.addActionableElement('spinal-tap', 0);
const active = () => panel.getActiveActionableElements().map(e => e.elementId);
assert.deepStrictEqual(active(), ['spine-upright'], 'it replaces the rows');
panel.addActionableElement('spinal-tap', 1);
assert.deepStrictEqual(active(), ['spine-lying'], 'one spine at a time');
panel.addActionableElement('station-pattern', 0);
assert.deepStrictEqual(active(), ['pattern-spokes'], 'and a radial pattern replaces it');
// One made by hand becomes the built-in one; other decorators made by hand stay
const custom = (id, name) => ({ id, name, checkboxes: [{ id: `${id}-opt-1`, name: 'Default State', isDefault: true, checked: true, behaviorKey: 'default' }] });
store.x4_module_display_panel_config = JSON.stringify([...panel.DEFAULT_DISPLAY_VALUES.filter(v => v.id !== 'spinal-tap'), custom('val-custom-1', 'Spinal Tap'), custom('val-custom-2', 'Mine')]);
const names = panel.loadDisplayPanelConfig().map(v => v.name);
assert.strictEqual(names.filter(n => n === 'Spinal Tap').length, 1, 'one Spinal Tap');
assert.ok(names.includes('Mine') && panel.loadDisplayPanelConfig().find(v => v.name === 'Spinal Tap').id === 'spinal-tap');
store[panel.ACTIONABLE_ELEMENTS_STORAGE_KEY] = JSON.stringify([{ id: 'val-custom-1:o', decoratorId: 'val-custom-1', decoratorName: 'Spinal Tap', elementId: 'o', elementName: 'Default State' }, { id: 'val-custom-2:o', decoratorId: 'val-custom-2', decoratorName: 'Mine', elementId: 'o', elementName: 'Default State' }]);
assert.deepStrictEqual(panel.loadActionableElements().map(e => e.id), ['spinal-tap:spine-upright', 'val-custom-2:o']);
console.log('  ✓ the decorator: one layout at a time; a Spinal Tap made by hand becomes the built-in one');

console.log('\n[SUCCESS] Spinal Tap');
