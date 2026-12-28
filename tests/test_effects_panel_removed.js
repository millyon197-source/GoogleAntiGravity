/** Selected Module Details has no Effects panel; the toolbar's Bloom checkbox stays. */
import assert from 'node:assert';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { StationViewer } from '../src/viewer.js';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const { document } = new JSDOM(read('index.html')).window;
const body = document.querySelector('#details-card .details-scroll-body');
assert.ok(body, 'Selected Module Details is there');
assert.strictEqual(document.querySelector('[id*="det-effects"], [id*="bloom-strength"], [id*="emissive-intensity"]'), null, 'no Effects panel');
assert.strictEqual(document.getElementById('det-components-section'), null, 'nor the Module Components pill');
assert.ok(body.querySelector('#det-dim') && body.querySelector('#det-resources-container'), 'the details around it stay');
assert.ok(![...body.querySelectorAll('hr')].some(h => h.nextElementSibling?.tagName === 'HR'), 'no doubled divider');
for (const f of ['src/main.js', 'src/viewer.js', 'src/style.css']) {
  assert.ok(!/det-effect|cyber-slider|bloom-strength|emissive-intensity|x4_bloom_strength|x4_emissive_intensity/.test(read(f)), `${f} has none of its code`);
}
for (const name of ['setBloomParams', 'getBloomStrength', 'getEmissiveIntensity', 'setEmissiveIntensity']) assert.strictEqual(StationViewer.prototype[name], undefined, `${name} is gone`);
assert.ok(document.getElementById('toggle-bloom') && typeof StationViewer.prototype.setBloomEnabled === 'function', 'the Bloom checkbox stays');
console.log('[SUCCESS] The Effects panel is gone; Bloom stays');
