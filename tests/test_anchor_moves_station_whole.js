/** An Alignment Anchor moves the station as one piece: no module changes its place among the others, or turns. */
import assert from 'node:assert';
import * as THREE from 'three';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const panel = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');
const log = console.log; console.log = () => {};

const v = Object.create(StationViewer.prototype);
v.modulesGroup = new THREE.Group(); v.currentPlan = { modules: [] };
v.currentPlotConfig = { enabled: true, x: { plus: 12, minus: 8 }, y: { plus: 10, minus: 6 }, z: { plus: 10, minus: 10 } };
['pier_arg_harbor_03_macro', 'dockarea_arg_m_station_01_lowtech_macro', 'prod_gen_hullparts_macro', 'hab_arg_l_01_macro', 'storage_arg_l_liquid_01_macro', 'struct_arg_cross_01_macro'].forEach((macro, index) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(500, 400, 600));
  m.position.set(index * 450 + 1000, index % 2 * 500 + 700, index * 200 - 900); // (some touch or overlap, which is left so)
  Object.assign(m.userData, { index, macro, originalPosition: m.position.clone(), originalRotation: { yaw: index * 90, pitch: 0, roll: 0 } });
  v.modulesGroup.add(m); v.currentPlan.modules.push({ index, macro, position: { x: 0, y: 0, z: 0 }, rotation: {} });
});
v.getModuleWorldBoundingBox = (m) => { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m); };
v.getModuleInitialSize = () => new THREE.Vector3(500, 400, 600);
v.updatePlotBoxViolations = v.renderScene = v.highlightModulesByFilter = v.fitCameraToStation = () => {};
const mods = v.modulesGroup.children;
const shape = (ms = mods) => JSON.stringify(ms.map(m => [...m.position.clone().sub(ms[0].position).toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 10) + 0)));
const box = (ms = mods) => ms.reduce((b, m) => b.union(v.getModuleWorldBoundingBox(m)), new THREE.Box3());
const middle = () => box().getCenter(new THREE.Vector3());
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1, `${what}: ${a} is ${b}`);
const A = { origin: 0, ground: 1, center: 2, mirror: 3, compact: 4 };
const pb = panel.getPlotBoundingBox(v.currentPlotConfig);
const reached = {
  origin: () => { const c = middle(); near(c.x, 0, 'x'); near(c.y, 0, 'y'); near(c.z, 0, 'z'); },
  center: () => { const c = middle(); near(c.x, pb.centerX, 'x'); near(c.y, pb.centerY, 'y'); near(c.z, pb.centerZ, 'z'); },
  ground: () => near(box().min.y, pb.minY, 'the floor'), mirror: () => near(box().min.x, pb.minX, 'the -X side')
};
reached.compact = reached.center;

panel.clearActionableElements(); panel.setBlueprintModeActive(true, v);
const blueprint = shape();
panel.setBlueprintModeActive(false, v);
for (const [name, k] of [...Object.entries(A), ...Object.entries(A).reverse()]) {
  const before = middle();
  panel.addActionableElement('alignment-anchor', k);
  assert.strictEqual(shape(), blueprint, `${name}: the blueprint's arrangement`); reached[name]();
  if (name === 'ground') assert.ok(Math.abs(middle().x - before.x) < 1 && Math.abs(middle().z - before.z) < 1, 'only down');
  if (name === 'mirror') assert.ok(Math.abs(middle().y - before.y) < 1 && Math.abs(middle().z - before.z) < 1, 'only sideways');
  v.processDecorators(); assert.strictEqual(shape(), blueprint); reached[name]();
}
// The arrangement a pattern or the Layers made is kept the same way
for (const [id, k] of [['row-pattern', 1], ['spinal-tap', 0], ['layers', 1]]) {
  panel.clearActionableElements(); panel.addActionableElement(id, k); const laid = shape();
  assert.notStrictEqual(laid, blueprint);
  for (const [name, a] of Object.entries(A)) { panel.addActionableElement('alignment-anchor', a); assert.strictEqual(shape(), laid, `${id}, ${name}`); reached[name](); }
  panel.removeActionableElement(panel.getActiveActionableElements().find(e => e.decoratorId === id).id);
  assert.strictEqual(shape(), laid, `${id} taken out: only the anchor is left, the modules stay so`);
}
// Docks in the Layers stay by their own settings; the rest moves as one
panel.clearActionableElements(); panel.setBlueprintModeActive(true, v); panel.setBlueprintModeActive(false, v);
panel.addActionableElement('layers', 0);
const docks = mods.filter(panel.isDockOrPierModule), rest = mods.filter(m => !docks.includes(m)), d = shape(docks), at = docks[0].position.clone(), r = shape(rest);
for (const [name, a] of Object.entries(A)) {
  panel.addActionableElement('alignment-anchor', a);
  assert.ok(shape(docks) === d && docks[0].position.distanceTo(at) < 0.01, `${name}: the docks stay`); assert.strictEqual(shape(rest), r, `${name}: the rest as one`);
}
console.log = log;
console.log('[SUCCESS] Anchors move the station as one piece');
