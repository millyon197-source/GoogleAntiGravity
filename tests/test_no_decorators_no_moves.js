/** Without active decorators no module moves, whatever is done to Blueprint, the plot or the list. */
import assert from 'node:assert';
import * as THREE from 'three';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const panel = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');
const log = console.log; console.log = () => {};

const v = Object.create(StationViewer.prototype);
v.scene = new THREE.Scene(); v.modulesGroup = new THREE.Group(); v.currentPlan = { modules: [] };
v.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } };
['pier_arg_harbor_03_macro', 'prod_gen_hullparts_macro', 'hab_arg_l_01_macro', 'storage_arg_l_liquid_01_macro', 'struct_arg_cross_01_macro'].forEach((macro, index) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(500, 400, 600));
  m.position.set(index * 300, index * 100, 0); m.rotation.y = index / 3; // (they overlap: nothing sorts that out either)
  Object.assign(m.userData, { index, macro, originalPosition: m.position.clone(), originalRotation: { yaw: 0, pitch: 0, roll: 0 } });
  v.modulesGroup.add(m); v.currentPlan.modules.push({ index, macro, position: { x: 0, y: 0, z: 0 }, rotation: {} });
});
v.getModuleWorldBoundingBox = (m) => { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m); };
v.getModuleInitialSize = () => new THREE.Vector3(500, 400, 600);
v.updatePlotBoxViolations = v.renderScene = v.highlightModulesByFilter = v.fitCameraToStation = v.applyPlotBoxVisibility = () => {};
const pose = () => JSON.stringify(v.modulesGroup.children.map(m => [...m.position.toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 1000))));
const still = (what, change) => { const before = pose(); change(); assert.strictEqual(pose(), before, `${what}: no module moves`); };

panel.clearActionableElements(); panel.setBlueprintModeActive(true, v);
still('Blueprint unticked', () => panel.setBlueprintModeActive(false, v));
const all = () => {
  still('processed', () => v.processDecorators());
  still('a layer order', () => v.applyLayersBehavior('docks', 'Docks-1'));
  still('an order of layout', () => v.applyOrderOfLayoutBehavior('order-cluster', 'category clusters'));
  still('a smaller plot', () => v.updatePlotBox({ enabled: true, x: { plus: 1, minus: 0 }, y: { plus: 1, minus: 0 }, z: { plus: 1, minus: 0 } }));
  still('a bigger plot', () => v.updatePlotBox({ enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } }));
};
all();
// Each decorator still lays the station out, and the modules stay so when the last one is taken out
for (const [id, k] of [['layers', 0], ['alignment-anchor', 1], ['station-pattern', 0], ['row-pattern', 1], ['spinal-tap', 0], ['cross-spine', 0]]) {
  const before = pose();
  panel.addActionableElement(id, k); assert.notStrictEqual(pose(), before, `${id} lays the station out`);
  still(`${id} removed`, () => panel.removeActionableElement(panel.getActiveActionableElements()[0].id));
  assert.strictEqual(panel.getActiveActionableElements().length, 0); all();
  still('Blueprint unticked', () => panel.setBlueprintModeActive(false, v));
}
panel.setBlueprintModeActive(true, v);
assert.ok(v.modulesGroup.children.every(m => m.position.distanceTo(m.userData.originalPosition) < 0.01), 'Blueprint brings the blueprint back');
console.log = log;
console.log('[SUCCESS] No decorators, no moves');
