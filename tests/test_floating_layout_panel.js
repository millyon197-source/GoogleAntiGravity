/**
 * The Layout panel floats: its header drags it anywhere in the window, its edges and corners resize
 * it, it never leaves the window, and its place and size are kept.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM(fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), { url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.CustomEvent = window.CustomEvent;
Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true });
const size = (w, h) => { window.innerWidth = w; window.innerHeight = h; };
size(1600, 900);

const { keepInWindow, keepPopupInWindow, resizeRect } = await import('../src/app/floating-panel.js');
const mod = await import('../src/module-display-panel.js');

console.log('[*] Testing the floating Layout panel...');

// 1. The rectangles
const WIN = { width: 1000, height: 800 }, MIN = { width: 300, height: 150 };
assert.deepStrictEqual(keepInWindow({ left: -50, top: 900, width: 400, height: 200 }, WIN, 0), { left: 0, top: 600, width: 400, height: 200 });
assert.deepStrictEqual(keepInWindow({ left: 10, top: 10, width: 4000, height: 2000 }, WIN, 0), { left: 0, top: 0, width: 1000, height: 800 }, 'no bigger than the window');
const R = { left: 200, top: 200, width: 400, height: 300 };
assert.deepStrictEqual(resizeRect(R, 'se', 50, 40, WIN, MIN, 0), { left: 200, top: 200, width: 450, height: 340 });
assert.deepStrictEqual(resizeRect(R, 'nw', -50, -40, WIN, MIN, 0), { left: 150, top: 160, width: 450, height: 340 });
assert.deepStrictEqual(resizeRect(R, 'nw', 999, 999, WIN, MIN, 0), { left: 300, top: 350, width: 300, height: 150 }, 'not below the minimum, the far corner stays');
assert.deepStrictEqual(resizeRect(R, 'se', 9999, 9999, WIN, MIN, 0), { left: 200, top: 200, width: 800, height: 600 }, 'not past the window');
assert.deepStrictEqual(resizeRect(R, 'e', 50, 40, WIN, MIN, 0), { left: 200, top: 200, width: 450, height: 300 }, 'a side moves one way only');
const popup = (left) => { const el = { style: {}, getBoundingClientRect: () => ({ left, top: 60, width: 530, height: 166 }) }; keepPopupInWindow(el, 0); return el.style.marginLeft; };
assert.deepStrictEqual([popup(-25), popup(500), popup(1200)], ['25px', '0px', '-130px'], 'the Plot dropdown is shifted inside the window');
console.log('  ✓ kept in the window, never below the minimum size');

// 2. The panel (jsdom lays nothing out: its rectangle comes from its styles, 400 px high on auto)
const panel = document.getElementById('module-display-panel'), header = document.getElementById('display-panel-header');
const num = (v, d) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
panel.getBoundingClientRect = () => { const s = panel.style, left = num(s.left, 0), top = num(s.top, 0), width = num(s.width, 660), height = Math.min(num(s.height, 400), num(s.maxHeight, 1e9)); return { left, top, width, height, right: left + width, bottom: top + height }; };
document.getElementById('viewport-panel').getBoundingClientRect = () => ({ left: 300, top: 60, width: 1000, height: 800 });
mod.initModuleDisplayPanel(null);
const toggle = document.getElementById('btn-toggle-display-panel');
const rect = () => { const r = panel.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
const fire = (el, type, x, y) => { const e = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }); el.dispatchEvent(e); };
const drag = (el, dx, dy) => { fire(el, 'pointerdown', 500, 100); fire(el, 'pointermove', 500 + dx, 100 + dy); fire(el, 'pointerup', 500 + dx, 100 + dy); };
const saved = () => JSON.parse(localStorage.getItem(mod.PANEL_POSITION_STORAGE_KEY));

toggle.click();
assert.deepStrictEqual(rect(), [470, 124, 660, 400], 'opens at the top middle of the 3D viewport');
drag(header, -5000, 5000);
assert.deepStrictEqual(rect(), [6, 494, 660, 400], 'dragged to the bottom left corner of the window, over the sidebar');
drag(header, 5000, -5000);
assert.deepStrictEqual(rect(), [934, 6, 660, 400], 'and to the top right');
drag(header, -300, 100);
drag(panel.querySelector('.resize-se'), 100, 150);
assert.deepStrictEqual(rect(), [634, 106, 760, 550], 'resized by its corner');
assert.deepStrictEqual(saved(), { left: 634, top: 106, width: 760, height: 550 }, 'and kept');
drag(panel.querySelector('.resize-w'), -100, 77);
assert.deepStrictEqual(rect(), [534, 106, 860, 550], 'and by a side');

// The header's own controls do not drag it, and a click moves nothing
drag(document.getElementById('btn-add-display-value'), 200, 200);
drag(document.querySelector('#layout-plot-pill-slot > *'), 200, 200);
drag(header, 1, 1);
assert.deepStrictEqual(rect(), [534, 106, 860, 550]);

// Closed and opened again, it is where it was; in a smaller window it is moved in, and back after
toggle.click(); assert.strictEqual(panel.style.display, 'none');
toggle.click(); assert.deepStrictEqual(rect(), [534, 106, 860, 550], 'opens where it was left');
size(800, 500); window.dispatchEvent(new window.Event('resize'));
assert.deepStrictEqual(rect(), [6, 6, 788, 488], 'inside a smaller window');
size(1600, 900); window.dispatchEvent(new window.Event('resize'));
assert.deepStrictEqual(rect(), [534, 106, 860, 550], 'and back in the larger one');

fire(header, 'dblclick', 500, 100);
assert.deepStrictEqual(rect(), [470, 124, 660, 400], 'a double-click puts it back');
assert.strictEqual(saved(), null);
// A side handle alone leaves the height to the contents
drag(panel.querySelector('.resize-e'), 50, 0);
assert.deepStrictEqual(saved(), { left: 470, top: 124, width: 710, height: null });
console.log('  ✓ dragged, resized, kept, put back; its controls still work');

// 3. It stays open while the rest of the app is used, until it is closed
const open = () => panel.style.display !== 'none' && toggle.classList.contains('active');
const search = document.getElementById('module-search');
for (const el of [document.getElementById('canvas-container'), document.getElementById('left-sidebar'), search]) {
  for (const type of ['pointerdown', 'pointerup', 'click']) fire(el, type, 10, 10);
}
document.getElementById('btn-add-display-value').focus();
search.focus();
await new Promise(r => setTimeout(r, 40));
assert.ok(open(), 'clicks and focus elsewhere leave it open');
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
assert.ok(!open(), 'Escape closes it');
toggle.click(); assert.ok(open());
document.getElementById('btn-close-display-panel').click();
assert.ok(!open(), 'so does its close button');
console.log('  ✓ stays open until closed');

console.log('\n[SUCCESS] The Layout panel floats');
process.exit(0);
