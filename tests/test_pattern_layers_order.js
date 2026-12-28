/**
 * With the Layers decorator above it, every pattern layout (Radial, Row, Spinal Tap) puts the kinds of
 * module one above the other in the Layers order, the first at the bottom.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import { parseConstructionPlan } from '../packages/adapter-xml/src/index.js';
import { getModuleCategory, isPierHarbor } from '../packages/catalog/src/modules.js';
import { placeStationPattern, detectStationPatterns } from '../packages/domain/src/services/station-pattern.js';

const SIZE = { production: { x: 300, y: 300, z: 1000 }, habitation: { x: 1200, y: 400, z: 1200 }, structure: { x: 400, y: 100, z: 100 }, storage: { x: 400, y: 400, z: 400 }, docks: { x: 600, y: 300, z: 600 } };
const planOf = (file) => parseConstructionPlan(fs.readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8')).modules.map(m => {
  const category = getModuleCategory(m.macro), isPier = isPierHarbor(m.macro);
  return { ...m, key: m.index, category, isPier, size: isPier ? { x: 800, y: 400, z: 2400 } : SIZE[category] || { x: 300, y: 300, z: 300 }, centre: { x: 20, y: 30, z: -40 } };
});
const linked = (a, b) => (a.isPier || b.isPier) && (a.predecessor?.index === b.index || b.predecessor?.index === a.index);
const LAYOUTS = {
  'Radial (all four)': { spokes: true, helix: true, symmetry: true, ring: true }, 'Spokes only': { spokes: true }, 'Ring only': { ring: true }, 'Symmetry only': { symmetry: true },
  'Linear Rows': { linear: true }, 'Fresh Rows': { linearFresh: true }, 'Upright Spine': { spineUpright: true }, 'Lying Spine': { spineLying: true }
};
const ORDERS = [
  ['docks', 'storage', 'production', 'habitation', 'defense', 'structure'],
  ['habitation', 'structure', 'defense', 'docks', 'production', 'storage']
];
const boxOf = (it, v) => {
  const a = v.yaw * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), q = it.size, o = it.centre;
  const m = { x: v.x + o.x * c + o.z * s, y: v.y + o.y, z: v.z - o.x * s + o.z * c };
  const h = { x: (Math.abs(c) * q.x + Math.abs(s) * q.z) / 2, y: q.y / 2, z: (Math.abs(s) * q.x + Math.abs(c) * q.z) / 2 };
  return { it, m, lo: { x: m.x - h.x, y: m.y - h.y, z: m.z - h.z }, hi: { x: m.x + h.x, y: m.y + h.y, z: m.z + h.z } };
};
const fixtures = fs.readdirSync(new URL('./fixtures/', import.meta.url)).filter(f => /A600_2|PROD ?MAX|A390_3/i.test(f));
assert.ok(fixtures.length >= 3);
for (const file of fixtures) {
  const items = planOf(file), patterns = detectStationPatterns(items);
  const mounts = new Set(items.filter(it => !it.isPier && items.some(p => p.isPier && linked(p, it))));
  for (const [name, features] of Object.entries(LAYOUTS)) for (const categoryOrder of ORDERS) {
    const what = `${file}, ${name}, ${categoryOrder[0]} first`;
    const r = placeStationPattern(items, patterns, features, { maxRadius: 9500, maxHeight: 19000, categoryOrder });
    assert.strictEqual(r.size, items.length, `${what}: every module placed once`);
    const B = items.map(it => boxOf(it, r.get(it.key)));
    const axis = features.spineLying ? 'x' : 'y';
    // (a spine is made of structure all along it)
    const spine = (b) => (features.spineLying || features.spineUpright) && b.it.category === 'structure' && ['x', 'y', 'z'].filter(k => k !== axis).every(k => Math.abs(b.m[k]) < 1);
    let below = -Infinity, before = null;
    for (const cat of categoryOrder) {
      const kind = B.filter(b => b.it.category === cat && !b.it.isPier && !mounts.has(b.it) && !spine(b));
      if (!kind.length) continue;
      assert.ok(Math.min(...kind.map(b => b.lo[axis])) >= below - 1, `${what}: ${cat} above ${before}`);
      below = Math.max(...kind.map(b => b.hi[axis])); before = cat;
    }
    const over = [];
    for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) if (!linked(items[i], items[j]) && !(mounts.has(items[i]) || mounts.has(items[j])) && ['x', 'y', 'z'].every(k => Math.min(B[i].hi[k], B[j].hi[k]) - Math.max(B[i].lo[k], B[j].lo[k]) > 1)) over.push([items[i].index, items[j].index]);
    assert.deepStrictEqual(over.slice(0, 5), [], `${what}: nothing overlaps`);
    const reach = Math.max(...B.flatMap(b => ['x', 'z'].flatMap(k => [-b.lo[k], b.hi[k]]))), height = Math.max(...B.map(b => b.hi.y)) - Math.min(...B.map(b => b.lo.y));
    assert.ok(reach <= 9900 && height <= 19001, `${what}: fits (reach ${Math.round(reach)}, height ${Math.round(height)})`);
  }
  console.log(`  ✓ ${file}: ${Object.keys(LAYOUTS).length} layouts follow the order`);
}
// Small and odd stations
for (const list of [[], ['structure'], ['docks'], ['docks', 'docks', 'other']]) for (const features of Object.values(LAYOUTS)) for (const pier of [false, true]) {
  const items = list.map((category, i) => ({ index: i, key: i, macro: `${category}_macro`, category, isPier: pier && category === 'docks', size: { x: 500, y: 300, z: 900 }, position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } }));
  const r = placeStationPattern(items, null, features, { categoryOrder: ORDERS[0] });
  assert.ok(r.size === items.length && [...r.values()].every(v => [v.x, v.y, v.z, v.yaw].every(Number.isFinite)), `small stations: ${list} ${JSON.stringify(features)}`);
}
console.log('[SUCCESS] Pattern layouts follow the Layers order');
