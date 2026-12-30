/** Cross Spine and Add Structures in the Decorator Palette and the pipeline, also as saved before. */
import assert from 'node:assert';

const store = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } });
const { DEFAULT_DISPLAY_VALUES, isPatternDecorator, loadDisplayPanelConfig, addActionableElement, clearActionableElements, getActiveActionableElements, loadActionableElements } = await import('../src/module-display-panel.js');

// --- The decorators: Cross Spine and Add Structures, which go with any layout ---
for (const [id, name, element, layout] of [['cross-spine', 'Cross Spine', 'levels-cross', false], ['missing-crosses', 'Add Structures', 'levels-fill', false]]) {
  const row = DEFAULT_DISPLAY_VALUES.find(v => v.id === id);
  assert.strictEqual(row?.name, name);
  assert.strictEqual(isPatternDecorator(id), layout, 'whether it is a layout, which replaces the others');
  assert.deepStrictEqual(row.checkboxes.map(c => [c.id, c.name, c.checked]), [[element, name, false]]);
}
const listed = () => getActiveActionableElements().map(e => e.elementId);
clearActionableElements();
addActionableElement('missing-crosses', 0); addActionableElement('cross-spine', 0);
assert.deepStrictEqual(listed(), ['levels-fill', 'levels-cross'], 'both together');
addActionableElement('spinal-tap', 0); addActionableElement('row-pattern', 0);
assert.deepStrictEqual(listed(), ['levels-fill', 'levels-cross', 'pattern-linear'], 'a layout replaces a layout, not these');
const [fill, spine] = getActiveActionableElements();
// What was saved when they were Module Levels' two elements, or when it was Add Missing Crosses, becomes theirs
const old = (e, k) => ({ ...e, id: `module-levels:${e.elementId}`, decoratorId: 'module-levels', decoratorName: 'Module Levels', elementIndex: k });
const load = (list) => { store.set('x4_actionable_decorator_elements', JSON.stringify(list)); return loadActionableElements(); };
assert.deepStrictEqual(load([old(spine, 0), old(fill, 1)]), [spine, fill]);
assert.deepStrictEqual(load([{ ...fill, decoratorName: 'Add Missing Crosses', elementName: 'Add Missing Crosses' }]), [fill]);
const saved = (list) => { store.set('x4_module_display_panel_config', JSON.stringify(list)); return loadDisplayPanelConfig(); };
const palette = saved([...DEFAULT_DISPLAY_VALUES.filter(v => v.id !== 'cross-spine').map(v => (v.id === 'missing-crosses' ? { ...v, name: 'Add Missing Crosses', checkboxes: v.checkboxes.map(c => ({ ...c, name: 'Add Missing Crosses' })) } : v)), { id: 'module-levels', name: 'Module Levels', checkboxes: [{ id: 'levels-cross', name: 'Cross Spine' }] }]);
assert.deepStrictEqual(palette.map(v => v.id).sort(), DEFAULT_DISPLAY_VALUES.map(v => v.id).sort(), 'and so does the palette');
const row = palette.find(v => v.id === 'missing-crosses');
assert.deepStrictEqual([row.name, row.checkboxes[0].name], ['Add Structures', 'Add Structures']);
clearActionableElements();
console.log('[SUCCESS] Cross Spine and Add Structures');
