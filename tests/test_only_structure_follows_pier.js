/**
 * Methane Miner: its pier is snapped to the liquid storage. Only structural modules follow a pier; the
 * storage stays with the station, wherever the docks go.
 */
import assert from 'node:assert';
import * as THREE from 'three';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const panel = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');
const { mountsOf } = await import('../packages/domain/src/services/spine-layout.js');
const log = console.log; console.log = () => {};

const make = (hub) => {
  const v = Object.create(StationViewer.prototype);
  const mods = [['pier_arg_harbor_04_macro', -960, 3, -393, null, [540, 150, 800]], [hub, -560, 3, -393, 1, [400, 400, 400]], ['dockarea_arg_m_station_02_hightech_macro', 40, 0, -393, 2, [400, 240, 400]],
    ['defence_arg_tube_01_macro', -560, 0, 607, 2, [300, 300, 800]], ['defence_arg_tube_01_macro', -560, 0, -1393, 2, [300, 300, 800]]];
  v.modulesGroup = new THREE.Group();
  v.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } };
  v.currentPlan = { modules: mods.map(([macro, x, y, z, pre], i) => ({ index: i + 1, macro, position: { x, y, z: -z }, rotation: { yaw: 0, pitch: 0, roll: 0 }, predecessor: pre ? { index: pre } : null })) };
  mods.forEach(([macro, x, y, z, , size], i) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(...size)); m.position.set(x, y, z);
    Object.assign(m.userData, { index: i + 1, macro, size, originalPosition: m.position.clone(), originalRotation: { yaw: 0, pitch: 0, roll: 0 } });
    v.modulesGroup.add(m);
  });
  v.getModuleWorldBoundingBox = (m) => { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m); };
  v.getModuleInitialSize = (m) => new THREE.Vector3(...m.userData.size);
  v.updatePlotBoxViolations = v.renderScene = v.highlightLayer = v.fitCameraToStation = () => {};
  return v;
};
const run = (v, vertical, ...more) => {
  panel.clearActionableElements(); panel.setBlueprintModeActive(false, {}); panel.setDocksVerticalOrientation(vertical, {});
  panel.addActionableElement('layers', 0); for (const [id, k] of more) panel.addActionableElement(id, k);
  v.processDecorators();
};
const v = make('storage_arg_l_liquid_01_macro'), [pier, storage] = v.modulesGroup.children;
assert.ok(panel.isPierMount(storage, pier, v), 'as in the blueprint, the storage may touch its pier');
assert.ok(!panel.followsPier(storage, pier, v), 'but does not follow it');
let at = null;
for (const vertical of ['top', 'center', 'bottom']) {
  run(v, vertical);
  assert.ok(!v.heldDocks.has(storage), `${vertical}: the storage is not held with the docks`);
  at ??= storage.position.clone();
  assert.ok(storage.position.distanceTo(at) < 0.01, `${vertical}: the Docks setting does not move the storage`);
  assert.ok(!panel.isPierMount(storage, pier, v), 'apart, the pier\'s zones count for it');
  for (const c of panel.getPierProngCorridors(pier, panel.getPlotBoundingBox(v.currentPlotConfig), v)) {
    const b = v.getModuleWorldBoundingBox(storage);
    assert.ok(!['x', 'y', 'z'].every(k => Math.min(b.max[k], c.max[k]) - Math.max(b.min[k], c.min[k]) > 1), 'clear of the pier and its lanes');
  }
}
run(v, 'top', ['spinal-tap', 0]);
assert.ok(storage.position.distanceTo(pier.position) > 1000, 'a pattern has the storage');

const w = make('struct_arg_cross_01_macro'), [pier2, cross] = w.modulesGroup.children;
for (const vertical of ['top', 'bottom']) {
  run(w, vertical);
  assert.ok(Math.abs(cross.position.distanceTo(pier2.position) - 400) < 1 && w.heldDocks.has(cross), `${vertical}: a cross still follows its pier`);
}
const item = (index, category, isPier, pre) => ({ index, category, isPier, predecessor: pre ? { index: pre } : null });
const p1 = item(1, 'docks', true), p2 = item(3, 'docks', true), s = item(2, 'storage', false, 1), c = item(4, 'structure', false, 3);
assert.deepStrictEqual([...mountsOf([p1, p2], [p1, s, p2, c])], [[p2, c]], 'the same in the patterns');
console.log = log;
console.log('[SUCCESS] Only structural modules follow a pier');
