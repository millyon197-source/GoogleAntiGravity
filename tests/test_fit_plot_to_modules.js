/**
 * Fit Plot (right-click on the gizmo's centre diamond): the plot BB contains every module. A station
 * that fits in the 20 km limit but not on whole km (Naked - Entire Stack: y -18,130 to 1,450 m) gets
 * the 20 km divided at a fraction of a km instead of losing its lowest module.
 */
import assert from 'node:assert';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body></body>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.DOMParser = dom.window.DOMParser;
globalThis.XMLSerializer = dom.window.XMLSerializer;
const storage = {};
globalThis.localStorage = {
  getItem: (k) => storage[k] ?? null,
  setItem: (k, v) => { storage[k] = String(v); },
  removeItem: (k) => { delete storage[k]; },
  clear: () => { for (const k of Object.keys(storage)) delete storage[k]; }
};

const THREE = await import('three');
const { StationViewer } = await import('../src/viewer.js');
const panel = await import('../src/module-display-panel.js');

const { PlotBounds } = await import('../packages/domain/src/value-objects/plot-bounds.js');

console.log('[*] Testing Fit Plot contains every module...');

// 1. The axis fit
const fit = (p, m) => { const f = PlotBounds.fitAxis(p, m); return [f.plus, f.minus, f.fits]; };
assert.deepStrictEqual(fit(1957.7, 2917.1), [2, 3, true], 'whole km where they fit');
assert.deepStrictEqual(fit(10000.4, 10000.4), [10, 10, true], 'half a metre may stick out');
assert.deepStrictEqual(fit(1449.7, 18129.5), [1.5, 18.5, true], 'past 20 whole km: divided at a tenth');
assert.deepStrictEqual(fit(18129.5, 1449.7), [18.2, 1.8, true], 'also the other way round');
assert.deepStrictEqual(fit(-500, 200), [0, 1, true], 'all on one side');
assert.deepStrictEqual(fit(-500, -500), [1, 0, true], 'at least 1 km');
assert.deepStrictEqual(fit(5500, 15500), [6, 14, false], 'longer than 20 km cannot fit');
for (let i = 0; i <= 2000; i++) {
  const p = i * 10 + 0.37, m = 20000 - p; // exactly 20 km, wherever the origin is
  const f = PlotBounds.fitAxis(p, m), n = PlotBounds.normalizeAxis(f);
  assert.ok(f.fits && f.plus * 1000 >= p - 0.51 && f.minus * 1000 >= m - 0.51 && f.plus + f.minus <= 20 + 1e-9, `20 km at ${p}`);
  assert.ok(Math.abs(n.plus - f.plus) < 1e-9 && Math.abs(n.minus - f.minus) < 1e-9, 'kept by normalizeAxis');
}
console.log('  ✓ whole km where they fit, else a fraction, never past 20 km');

// 2. The viewer: modules at the ends of Naked - Entire Stack, one hidden module far off
const v = Object.create(StationViewer.prototype);
v.modulesGroup = new THREE.Group();
v.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } };
v.renderScene = v.fitCameraToStation = v.restoreFullPlanGrid = v.updatePlotBoxViolations = v.showFloatingPlotSize = v.hideFloatingPlotSize = () => {};
v.updatePlotBox = (cfg) => { v.currentPlotConfig = cfg; };
const moves = [];
v.onMoveCommitted = (m) => moves.push(m);
const add = (index, y) => {
  const g = new THREE.Group();
  g.userData = { index, macro: 'struct_arg_base_02_macro' };
  g.add(new THREE.Mesh(new THREE.BoxGeometry(400, 155, 400), new THREE.MeshStandardMaterial()));
  g.children[0].name = 'part_main-lod0';
  g.position.set(1062, y, -10);
  v.modulesGroup.add(g);
  return g;
};
add(1, 1372.2); add(2, -8000); add(33, -18052);
add(4, 30000).visible = false;
panel.setBlueprintModeActive(true, v);
v.fitPlotBBToModules();
if (v.floatingHudTimeout) clearTimeout(v.floatingHudTimeout);
assert.deepStrictEqual(v.currentPlotConfig.y, { plus: 1.5, minus: 18.5 });
assert.deepStrictEqual(v.modulesGroup.children.filter(m => m.visible && v.isModuleOutsidePlot(m)).map(m => m.userData.index), [], 'no module outside');
assert.strictEqual(v.checkPlotBoundViolations(), false);
assert.deepStrictEqual([moves[0]?.operation, moves[0]?.toConfig.y], ['diamond_fit', { plus: 1.5, minus: 18.5 }], 'in the Undo list');
assert.deepStrictEqual(panel.loadPlotConfig().y, { plus: 1.5, minus: 18.5 }, 'saved and loaded as it is');
console.log('  ✓ the lowest module of a 19.6 km station is inside');

// 3. On load only the axes a module sticks out of change
panel.initModuleDisplayPanel(v);
const grow = (cfg) => { v.currentPlotConfig = cfg; const changed = v.growPlotToModules(); return [changed, changed ? panel.loadPlotConfig() : cfg]; };
const ten = { plus: 10, minus: 10 };
assert.deepStrictEqual(grow({ enabled: true, x: ten, z: ten, y: ten }), [true, { enabled: true, x: ten, z: ten, y: { plus: 1.5, minus: 18.5 } }], 'the default plot: Y refitted, X and Z kept');
assert.deepStrictEqual(grow({ enabled: true, x: ten, z: ten, y: { plus: 2, minus: 18 } })[1].y, { plus: 1.5, minus: 18.5 }, 'a plot saved by the old Fit Plot');
assert.strictEqual(grow({ enabled: true, x: ten, z: ten, y: { plus: 1.5, minus: 18.5 } })[0], false, 'a plot that contains the station is kept');
assert.strictEqual(grow({ enabled: false, x: ten, z: ten, y: ten })[0], false, 'a plot switched off stays off');
console.log('  ✓ on load, the plot grows on the axes a module sticks out of');

console.log('\n[SUCCESS] Fit Plot contains every module');
