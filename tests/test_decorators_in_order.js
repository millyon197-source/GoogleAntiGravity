/**
 * The Layout panel's Actionable Decorators are processed in the order the panel shows them, each on
 * the result of the ones above it; every change to the list processes it again.
 */
import assert from 'node:assert';
import * as THREE from 'three';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const panel = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');
const L = { docks: 0, storage: 1 }, A = { origin: 0, ground: 1, center: 2, mirror: 3 };
const add = (id, k) => panel.addActionableElement(id, k);
const cards = () => panel.getDecoratorSteps().map(s => s.decoratorId + (s.decoratorId === 'layers' ? `(${s.elements.map(e => e.category).join()})` : ''));
const reset = () => { panel.clearActionableElements(); panel.setBlueprintModeActive(false, {}); };

// --- 1. The order: one step per card, layers together ---
reset();
add('layers', L.docks); add('alignment-anchor', A.ground);
add('layers', panel.getLayerPlacementCategoryOrder().indexOf('storage'));
add('spinal-tap', 0);
assert.deepStrictEqual(cards(), ['layers(docks,storage)', 'alignment-anchor', 'spinal-tap'], 'as shown: a later layer joins the Layers card');
const layerId = panel.getActiveActionableElements()[0].id;
panel.moveActionableElement(layerId, 1);
assert.deepStrictEqual(cards(), ['alignment-anchor', 'layers(docks,storage)', 'spinal-tap'], 'the Layers card moves whole');
panel.moveActionableElement(panel.getActiveActionableElements().at(-1).id, -1);
assert.deepStrictEqual(cards(), ['alignment-anchor', 'spinal-tap', 'layers(docks,storage)'], 'another card moves past all of it');
panel.reorderActionableElement('layers', 0);
assert.deepStrictEqual(cards(), ['layers(docks,storage)', 'alignment-anchor', 'spinal-tap'], 'and it can be dragged up');
panel.reorderActionableElement('layers', 2);
assert.deepStrictEqual(cards(), ['alignment-anchor', 'layers(docks,storage)', 'spinal-tap'], 'and down');
panel.reorderActionableElement('layers', panel.getActiveActionableElements().length);
assert.deepStrictEqual(cards(), ['alignment-anchor', 'spinal-tap', 'layers(docks,storage)'], 'and to the end');
console.log('  ✓ one step per card, top to bottom; the Layers card moves as one');

// --- 2. What the viewer runs for a list ---
const viewerWith = () => {
  const v = Object.create(StationViewer.prototype), ran = [];
  v.modulesGroup = new THREE.Group(); v.modulesGroup.add(new THREE.Group());
  v.applyLayoutBehavior = (key) => { ran.push(key); v.lastLayoutArgs = { key }; };
  v.anchorStation = (key) => ran.push(`move:${key}`);
  v.restoreBlueprintRotations = () => ran.push('unturn');
  v.highlightLayer = () => {}; v.fitCameraToStation = () => {}; v.renderScene = () => {};
  return { v, ran, run: () => { ran.length = 0; v.processDecorators(); return ran.join(' '); } };
};
const list = (...items) => { reset(); for (const [id, k] of items) add(id, k); };
const { v, run } = viewerWith();
list(['layers', 0]); assert.strictEqual(run(), 'clusters');
list(['layers', 0], ['alignment-anchor', A.ground]); assert.strictEqual(run(), 'clusters move:align-ground');
list(['alignment-anchor', A.ground], ['layers', 0]); assert.strictEqual(run(), 'clusters move:align-ground', 'the anchor counts on either side of the Layers');
list(['alignment-anchor', A.ground], ['spinal-tap', 0]); assert.strictEqual(run(), 'pattern', 'the layout below the anchor replaces it');
list(['spinal-tap', 0], ['alignment-anchor', A.ground]); assert.strictEqual(run(), 'pattern move:align-ground', 'the anchor below the layout moves it');
list(['alignment-anchor', A.center]); assert.strictEqual(run(), 'move:align-center', 'an anchor alone moves the station as it stands');
panel.setBlueprintModeActive(true, {}); assert.strictEqual(run(), '', 'Blueprint skips them all');
console.log('  ✓ each decorator works on the result of the ones above it');

// --- 2b. A pattern follows the Layers above it, not below ---
list(['layers', 0], ['spinal-tap', 0]); assert.ok(panel.layersSteerPattern(), 'Layers above the pattern steers it');
const layersCardId = panel.getActiveActionableElements()[0].id;
panel.moveActionableElement(layersCardId, 1); assert.ok(!panel.layersSteerPattern(), 'moved below: no longer');
panel.moveActionableElement(layersCardId, -1); assert.ok(panel.layersSteerPattern(), 'moved back above');
list(['station-pattern', 0], ['layers', 0], ['station-pattern', 1]); assert.ok(panel.layersSteerPattern(), 'the Radial Pattern is laid out at its last card');
list(['layers', 0]); assert.ok(!panel.layersSteerPattern());
list(['spinal-tap', 0]); assert.ok(!panel.layersSteerPattern());
// A new Layers card goes in above the pattern (its first card); one already there stays where it is
list(['alignment-anchor', A.ground], ['station-pattern', 0], ['station-pattern', 1], ['layers', L.docks]);
assert.deepStrictEqual(cards(), ['alignment-anchor', 'layers(docks)', 'station-pattern', 'station-pattern'], 'above the pattern');
list(['spinal-tap', 0], ['layers', L.docks]);
panel.moveActionableElement(panel.getActiveActionableElements()[0].id, 1);
assert.deepStrictEqual(cards(), ['spinal-tap', 'layers(docks)']);
add('layers', L.docks); assert.deepStrictEqual(cards(), ['spinal-tap', 'layers(docks)'], 'the same layer again: the card stays');
add('layers', L.storage); assert.deepStrictEqual(cards(), ['spinal-tap', 'layers(docks,storage)'], 'another layer joins it there');
list(['alignment-anchor', A.ground], ['layers', L.docks]); assert.deepStrictEqual(cards(), ['alignment-anchor', 'layers(docks)'], 'no pattern: at the end');
// A Layers card with members stays on its side of the pattern, whichever pattern is picked next
list(['spinal-tap', 0], ['layers', L.docks], ['alignment-anchor', A.ground]);
panel.moveActionableElement(panel.getActiveActionableElements()[0].id, 1);
for (const [id, k, now] of [['row-pattern', 0, ['row-pattern']], ['station-pattern', 0, ['station-pattern']], ['station-pattern', 1, ['station-pattern', 'station-pattern']], ['spinal-tap', 1, ['spinal-tap']]]) {
  add(id, k);
  assert.deepStrictEqual(cards(), [...now, 'layers(docks)', 'alignment-anchor'], `${id} ${k}: Layers stays below it`);
}
list(['layers', L.docks], ['alignment-anchor', A.ground], ['spinal-tap', 0]);
for (const [id, k] of [['row-pattern', 0], ['station-pattern', 0], ['spinal-tap', 0]]) {
  add(id, k);
  assert.deepStrictEqual(cards(), ['layers(docks)', 'alignment-anchor', id], `${id}: Layers stays above it`);
}
console.log('  ✓ a pattern follows the Layers card above it only, where a new one goes');

// --- 3. Every change to the list processes it ---
{
  list(['spinal-tap', 0], ['alignment-anchor', A.ground]);
  let runs = 0;
  const w = { processDecorators: () => { runs++; }, highlightLayer() {}, fitCameraToStation() {}, applyDisplayPlacementBehavior: () => assert.fail('not one on its own') };
  const did = (what, f) => { const n = runs; f(); assert.strictEqual(runs, n + 1, `${what} processes the list once`); };
  did('a decorator applied', () => panel.applyModuleDisplayBehavior('alignment-anchor', 'Ground Floor', 'align-ground', w));
  did('a reorder', () => panel.applyModuleDisplayBehavior('layers', '', 'layer-reorder', w));
  panel.setBlueprintModeActive(true, {});
  did('Blueprint unticked', () => panel.setBlueprintModeActive(false, { ...w, applyLayoutBehavior() {} }));
}

// --- 4. anchorStation: the station as one piece, inside the plot ---
{
  const s = Object.create(StationViewer.prototype);
  s.modulesGroup = new THREE.Group(); s.updatePlotBoxViolations = () => {};
  s.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 12, minus: 8 }, z: { plus: 10, minus: 10 } };
  const at = [[1000, 2000, 3000], [2000, 4000, 3000]];
  at.forEach(p => { const m = new THREE.Group(); m.position.set(...p); s.modulesGroup.add(m); });
  s.getModuleWorldBoundingBox = (m) => new THREE.Box3().setFromCenterAndSize(m.position, new THREE.Vector3(200, 200, 200));
  const pos = () => s.modulesGroup.children.map(m => m.position.toArray());
  s.anchorStation('align-ground');
  assert.deepStrictEqual(pos(), [[1000, -7900, 3000], [2000, -5900, 3000]], 'Ground Floor: down to the floor, nothing sideways');
  s.anchorStation('align-origin');
  assert.deepStrictEqual(pos(), [[-500, -1000, 0], [500, 1000, 0]], 'Origin');
  s.anchorStation('align-center');
  assert.deepStrictEqual(pos(), [[-500, 1000, 0], [500, 3000, 0]], 'Bounding Center: the plot\'s middle');
  s.anchorStation('align-x-mirror');
  assert.deepStrictEqual(pos(), [[-9900, 1000, 0], [-8900, 3000, 0]], 'X-Reflection: the -X side');
  s.currentPlotConfig = { ...s.currentPlotConfig, y: { plus: 10, minus: 0 } };
  s.anchorStation('align-origin');
  assert.ok(pos().every(p => p[1] >= 100 - 1e-6), 'never out of the plot');
}
console.log('  ✓ below a pattern layout, an anchor moves the station as one piece');
reset();
console.log('\n[SUCCESS] Actionable Decorators in order');
