/**
 * Layers above a pattern layout: the kinds the Layers list are stacked in its order (placeLayersBlock),
 * and the pattern arranges only the other kinds, exactly as if the station had no more than those.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import * as THREE from 'three';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const { parseConstructionPlan } = await import('../packages/adapter-xml/src/index.js');
const { getModuleCategory, isPierHarbor } = await import('../packages/catalog/src/modules.js');
const { placeLayersBlock, splitByLayers } = await import('../packages/domain/src/services/layers-block.js');

const SIZE = { production: { x: 300, y: 300, z: 1000 }, habitation: { x: 1200, y: 400, z: 1200 }, structure: { x: 400, y: 100, z: 100 }, storage: { x: 400, y: 400, z: 400 }, docks: { x: 600, y: 300, z: 600 } };
const planOf = (file) => parseConstructionPlan(fs.readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8')).modules.map(m => {
  const category = getModuleCategory(m.macro), isPier = isPierHarbor(m.macro);
  return { ...m, key: m.index, category, isPier, size: isPier ? { x: 800, y: 400, z: 2400 } : SIZE[category] || { x: 300, y: 300, z: 300 }, centre: { x: 20, y: 30, z: -40 } };
});
const linked = (a, b) => (a.isPier || b.isPier) && (a.predecessor?.index === b.index || b.predecessor?.index === a.index);
const boxOf = (it, v) => {
  const a = v.yaw * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), q = it.size, o = it.centre;
  const m = { x: v.x + o.x * c + o.z * s, y: v.y + o.y, z: v.z - o.x * s + o.z * c };
  const h = { x: (Math.abs(c) * q.x + Math.abs(s) * q.z) / 2, y: q.y / 2, z: (Math.abs(s) * q.x + Math.abs(c) * q.z) / 2 };
  return { it, lo: { x: m.x - h.x, y: m.y - h.y, z: m.z - h.z }, hi: { x: m.x + h.x, y: m.y + h.y, z: m.z + h.z } };
};
const fixtures = fs.readdirSync(new URL('./fixtures/', import.meta.url)).filter(f => /A600_2|PROD ?MAX|A390_3/i.test(f));
assert.ok(fixtures.length >= 3);
for (const file of fixtures) for (const order of [['production'], ['docks', 'storage'], ['habitation', 'docks', 'production', 'storage', 'defense']]) {
  const what = `${file}, ${order}`, items = planOf(file);
  const { listed, rest } = splitByLayers(items, order);
  assert.strictEqual(listed.length + rest.length, items.length);
  const pierOf = (it) => items.find(p => p.isPier && !it.isPier && linked(p, it));
  assert.ok(rest.every(it => !order.includes(it.category) || pierOf(it)), `${what}: the pattern gets no listed kind`);
  assert.ok(listed.every(it => order.includes(it.category) || pierOf(it)), `${what}: and Layers only those (and piers' mounts)`);
  const { poses } = placeLayersBlock(listed, { categoryOrder: order, maxRadius: 9500 });
  assert.strictEqual(poses.size, listed.length, `${what}: every one placed`);
  const B = listed.map(it => boxOf(it, poses.get(it.key))), isMount = (it) => !!pierOf(it);
  let below = -Infinity;
  for (const cat of order) {
    const kind = B.filter(b => b.it.category === cat && !b.it.isPier && !isMount(b.it));
    if (!kind.length) continue;
    assert.ok(Math.min(...kind.map(b => b.lo.y)) >= below - 1, `${what}: ${cat} above the one before`);
    below = Math.max(...kind.map(b => b.hi.y));
  }
  for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) if (!linked(B[i].it, B[j].it) && !isMount(B[i].it) && !isMount(B[j].it)) {
    assert.ok(!['x', 'y', 'z'].every(k => Math.min(B[i].hi[k], B[j].hi[k]) - Math.max(B[i].lo[k], B[j].lo[k]) > 1), `${what}: #${B[i].it.index} and #${B[j].it.index} apart`);
  }
  assert.ok(B.every(b => ['x', 'z'].every(k => b.lo[k] >= -9800 && b.hi[k] <= 9800)), `${what}: fits`);
}
console.log('  ✓ the listed kinds are stacked in order, apart, piers with their mounts');
assert.strictEqual(placeLayersBlock([], { categoryOrder: ['docks'] }).poses.size, 0);

// The viewer: the pattern lays out only the rest
const panel = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');
const make = () => {
  const v = Object.create(StationViewer.prototype);
  v.modulesGroup = new THREE.Group();
  v.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } };
  v.currentPlan = { modules: [] };
  ['prod_gen_hullparts_macro', 'prod_gen_hullparts_macro', 'storage_arg_l_solid_01_macro', 'struct_arg_cross_01_macro', 'struct_arg_cross_01_macro', 'hab_arg_l_01_macro', 'hab_arg_l_01_macro'].forEach((macro, index) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(500, 400, 600));
    m.position.set(index * 900, 0, 0);
    Object.assign(m.userData, { index, macro, originalPosition: m.position.clone(), originalRotation: { yaw: 0, pitch: 0, roll: 0 } });
    v.modulesGroup.add(m);
  });
  v.getModuleWorldBoundingBox = (m) => { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m); };
  v.getModuleInitialSize = () => new THREE.Vector3(500, 400, 600);
  let seen = null;
  v.layStationPattern = function (items, ...rest) { seen = items.map(it => it.category); return StationViewer.prototype.layStationPattern.call(this, items, ...rest); };
  return { v, seen: () => seen };
};
const cat = (m) => getModuleCategory(m.userData.macro);
const cb = (name) => panel.getLayerPlacementCategoryOrder().indexOf(name);
for (const [id, k] of [['station-pattern', 0], ['row-pattern', 1], ['spinal-tap', 0], ['spinal-tap', 1]]) {
  panel.clearActionableElements(); panel.setBlueprintModeActive(false, {});
  panel.addActionableElement(id, k); panel.addActionableElement('layers', cb('storage')); panel.addActionableElement('layers', cb('production'));
  const order = panel.getListedLayerCategories();
  assert.strictEqual(order.length, 2);
  const { v, seen } = make();
  assert.ok(v.placeStationPatternLayout());
  assert.ok(seen().length > 0 && seen().every(c => !order.includes(c)), `${id}: the pattern sees none of ${order}`);
  const box = (f) => v.modulesGroup.children.filter(f).map(m => v.getModuleWorldBoundingBox(m));
  const top = Math.max(...box(m => order.includes(cat(m))).map(b => b.max.y)), bottom = Math.min(...box(m => !order.includes(cat(m))).map(b => b.min.y));
  assert.ok(bottom >= top + 99, `${id}: the pattern on top of the Layers' kinds`);
  assert.ok(Math.max(...box(m => cat(m) === order[0]).map(b => b.max.y)) <= Math.min(...box(m => cat(m) === order[1]).map(b => b.min.y)), 'in the Layers order');
  panel.moveActionableElement('layers:' + panel.getActiveActionableElements()[0].category, 1);
  assert.ok(!panel.layersSteerPattern());
  v.placeStationPatternLayout();
  assert.strictEqual(seen().length, 7, `${id}: with Layers below it, the pattern takes them all`);
}
console.log('  ✓ the pattern arranges only the kinds not in the Layers, above them');
panel.clearActionableElements();
console.log('[SUCCESS] Layers with a pattern layout');
