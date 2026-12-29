/** The Layout panel shows the plot size in whole km, also when the plot divides its 20 km at a fraction. */
import assert from 'node:assert';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
const { wholePlotAxis } = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');

assert.deepStrictEqual(wholePlotAxis({ plus: 10, minus: 10 }), { plus: 10, minus: 10, total: 20 });
assert.deepStrictEqual(wholePlotAxis({ plus: 10.1, minus: 9.9 }), { plus: 10, minus: 10, total: 20 });
for (let i = 0; i <= 2000; i++) for (const total of [20, 7, 1]) {
  const plus = total * i / 2000, axis = { plus, minus: total - plus }, w = wholePlotAxis(axis);
  assert.ok([w.plus, w.minus, w.total].every(n => Number.isInteger(n) && n >= 0) && w.plus + w.minus === total && Math.abs(w.plus - plus) <= 0.5 + 1e-9, `${plus}`);
}
// The size shown beside the pointer while the plot is resized
const hud = { style: {}, classList: { remove() {}, add() {} } };
globalThis.document = { getElementById: () => hud };
StationViewer.prototype.showFloatingPlotSize.call({}, 20.000000000000004, 12.9, 7);
assert.strictEqual(hud.textContent, 'X: 20, Y: 13, Z: 7');
console.log('[SUCCESS] Plot size is shown in whole km');
