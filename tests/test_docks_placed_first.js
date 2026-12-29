/**
 * Docks in the Layers: the docks are placed first, by their own settings, and no other decorator moves
 * them; the others arrange the rest around the docks and their piers' lanes.
 */
import assert from 'node:assert';
import * as THREE from 'three';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const panel = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');
const quiet = console.log; console.log = () => {};

const SIZE = { pier: [800, 400, 6200], dock: [1200, 240, 800], prod: [700, 400, 1200], hab: [400, 1600, 600], storage: [800, 480, 1600], struct: [400, 400, 400] };
const MACROS = ['pier_arg_harbor_03_macro', 'dockarea_arg_m_02_tradestation_01_macro', 'dockarea_arg_m_station_01_lowtech_macro', ...Array(6).fill('prod_gen_hullparts_macro'), ...Array(4).fill('prod_gen_microchips_macro'), ...Array(2).fill('hab_arg_l_01_macro'), ...Array(3).fill('storage_arg_l_solid_01_macro'), ...Array(4).fill('struct_arg_cross_01_macro')];
const isDock = (m) => /^(pier|dockarea)/.test(m.userData.macro);
const make = () => {
  const v = Object.create(StationViewer.prototype);
  v.modulesGroup = new THREE.Group();
  v.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } };
  v.currentPlan = { modules: MACROS.map((macro, index) => ({ index, macro, position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 }, predecessor: null })) };
  MACROS.forEach((macro, index) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(...SIZE[Object.keys(SIZE).find(k => macro.startsWith(k))]));
    m.position.set((index % 5) * 1500 - 3000, Math.floor(index / 5) * 900 - 1000, (index % 3) * 1800 - 1800);
    Object.assign(m.userData, { index, macro, originalPosition: m.position.clone(), originalRotation: { yaw: 0, pitch: 0, roll: 0 } });
    v.modulesGroup.add(m);
  });
  v.getModuleWorldBoundingBox = (m) => { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m); };
  v.getModuleInitialSize = (m) => new THREE.Vector3(...SIZE[Object.keys(SIZE).find(k => m.userData.macro.startsWith(k))]);
  v.updatePlotBoxViolations = () => {}; v.renderScene = () => {}; v.highlightLayer = () => {}; v.fitCameraToStation = () => {};
  return v;
};
const v = make(), all = () => v.modulesGroup.children;
const pose = (m) => [...m.position.toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 100) / 100 + 0);
const docksAt = () => JSON.stringify(all().filter(isDock).map(pose));
const layer = (name) => { const have = panel.getActiveActionableElements().filter(e => e.decoratorId === 'layers').map(e => e.category); return [...have, ...panel.LAYER_CATEGORIES.map(c => c.toLowerCase()).filter(c => !have.includes(c))].indexOf(name); };
const list = (...items) => {
  panel.clearActionableElements(); panel.setBlueprintModeActive(false, {});
  for (const [id, k] of items) panel.addActionableElement(id, id === 'layers' ? layer(k) : k);
};
const over = (a, b) => ['x', 'y', 'z'].every(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > 1);
const check = (what) => {
  const pb = panel.getPlotBoundingBox(v.currentPlotConfig), docks = all().filter(isDock), rest = all().filter(m => !isDock(m));
  for (const m of rest) {
    const b = v.getModuleWorldBoundingBox(m);
    assert.ok(b.min.x >= pb.minX - 1 && b.max.x <= pb.maxX + 1 && b.min.y >= pb.minY - 1 && b.max.y <= pb.maxY + 1 && b.min.z >= pb.minZ - 1 && b.max.z <= pb.maxZ + 1, `${what}: ${m.userData.macro} in the plot`);
    for (const d of docks) assert.ok(!over(b, v.getModuleWorldBoundingBox(d)), `${what}: ${m.userData.macro} off ${d.userData.macro}`);
    for (const lane of panel.getPierProngCorridors(docks[0], pb, v)) assert.ok(!over(b, lane), `${what}: ${m.userData.macro} out of the lane`);
  }
};

const A = { origin: 0, ground: 1, center: 2, mirror: 3 };
const others = [['station-pattern', 0], ['row-pattern', 0], ['row-pattern', 1], ['spinal-tap', 0], ['spinal-tap', 1], ['module-levels', 0], ...Object.values(A).map(k => ['alignment-anchor', k])];
for (const vertical of ['top', 'center', 'bottom']) {
  panel.setDocksVerticalOrientation(vertical, {});
  list(['layers', 'docks']); v.processDecorators();
  const first = docksAt(); check(`${vertical}, Docks alone`);
  const y = all().filter(isDock).map(m => v.getModuleWorldBoundingBox(m)), pb = panel.getPlotBoundingBox(v.currentPlotConfig);
  if (vertical === 'top') assert.ok(y.every(b => Math.abs(b.max.y - pb.maxY) < 1), 'by the docks\' own setting');
  if (vertical === 'bottom') assert.ok(y.every(b => Math.abs(b.min.y - pb.minY) < 1));
  for (const o of others) {
    list(['layers', 'docks'], o); v.processDecorators();
    assert.strictEqual(docksAt(), first, `${vertical}: ${o} below Docks does not move them`); check(`${vertical}, Docks then ${o}`);
    const card = panel.getActiveActionableElements()[0].id;
    panel.moveActionableElement(card, 1); v.processDecorators();
    assert.strictEqual(docksAt(), first, `${vertical}: nor above`); check(`${vertical}, ${o} then Docks`);
  }
  for (const a of Object.values(A)) {
    list(['layers', 'docks'], ['spinal-tap', 0], ['alignment-anchor', a]); v.processDecorators();
    assert.strictEqual(docksAt(), first, `${vertical}: an anchor below a pattern moves only the rest`); check(`${vertical}, spine and anchor ${a}`);
  }
  list(['layers', 'docks'], ['layers', 'storage'], ['row-pattern', 1]); v.processDecorators();
  assert.strictEqual(docksAt(), first, 'nor another layer'); check(`${vertical}, Docks and Storage`);
}
// An anchor still moves the rest
panel.setDocksVerticalOrientation('top', {});
const lowest = () => Math.min(...all().filter(m => !isDock(m)).map(m => v.getModuleWorldBoundingBox(m).min.y));
list(['layers', 'docks'], ['row-pattern', 1]); v.processDecorators(); const before = lowest();
panel.addActionableElement('alignment-anchor', A.ground); v.processDecorators();
assert.ok(lowest() < before - 100 && Math.abs(lowest() + 10000) < 1, 'the rest goes to the ground');

// Perimeter options are the docks' own too
panel.setDocksPerimeterSelections(['spread'], {});
list(['layers', 'docks']); v.processDecorators(); const spread = docksAt();
list(['layers', 'docks'], ['module-levels', 0], ['alignment-anchor', A.origin]); v.processDecorators();
assert.strictEqual(docksAt(), spread, 'Spread docks stay spread'); check('spread');
panel.setDocksPerimeterSelections([], {});

// Without Docks in the Layers the pattern arranges them as before; in Blueprint mode nothing is held
list(['layers', 'storage'], ['spinal-tap', 0]); v.processDecorators(); assert.strictEqual(v.heldDocks, null);
list(['layers', 'docks']); v.processDecorators(); assert.ok(v.heldDocks.size >= 3);
panel.setBlueprintModeActive(true, v); assert.strictEqual(v.heldDocks, null, 'Blueprint: as the blueprint has them');
assert.ok(all().every(m => m.position.distanceTo(m.userData.originalPosition) < 0.01));
// A change of the setting places the rest around the docks' new places
panel.setBlueprintModeActive(false, {}); list(['layers', 'docks'], ['spinal-tap', 0]); v.processDecorators();
const top = docksAt(); panel.setDocksVerticalOrientation('bottom', v); assert.notStrictEqual(docksAt(), top); check('changed to bottom');
console.log = quiet;
console.log('[SUCCESS] Docks in the Layers are placed first, and stay');
