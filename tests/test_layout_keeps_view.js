/** Adding, removing or reordering the Layout panel's decorators lays the station out but never moves the view. */
import assert from 'node:assert';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const panel = await import('../src/module-display-panel.js');
const log = console.log; console.log = () => {};

let fits = 0, runs = 0;
const viewer = { processDecorators() { runs++; }, applyDisplayPlacementBehavior() { runs++; }, applyLayoutBehavior() {}, highlightLayer() {}, renderScene() {}, fitCameraToStation() { fits++; } };
panel.clearActionableElements();
panel.setBlueprintModeActive(true, viewer);
fits = 0;
const still = (what, change) => { const before = runs; change(); assert.ok(runs > before, `${what}: laid out`); assert.strictEqual(fits, 0, `${what}: the view stays`); };

still('a pattern added in Blueprint mode', () => panel.addActionableElement('spinal-tap', 0));
assert.ok(!panel.isBlueprintModeActive());
for (const { id, checkboxes } of panel.DEFAULT_DISPLAY_VALUES) checkboxes.forEach((_, k) => still(`${id} ${k} added`, () => panel.addActionableElement(id, k)));
const ids = () => panel.getActiveActionableElements().map(e => e.id);
still('a card moved', () => panel.moveActionableElement(ids()[0], 1));
still('a card dragged', () => panel.reorderActionableElement(ids().at(-1), 0));
still('a layer dragged', () => panel.reorderLayerPosition(panel.getActiveActionableElements().filter(e => e.decoratorId === 'layers').at(-1).id, 1));
still('a whole decorator removed', () => panel.removeDecoratorFromPipeline('layers'));
while (ids().length) still(`${ids()[0]} removed`, () => panel.removeActionableElement(ids()[0]));
console.log = log;
console.log('[SUCCESS] Layout changes keep the view');
