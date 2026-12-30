/** Add Structures joins the modules with new crosses where they stand: none is moved or turned. */
import assert from 'node:assert';
import * as THREE from 'three';
import { placeCrossSpine, placeJoiningCrosses } from '../packages/domain/src/services/joining-crosses.js';

const K = ['x', 'y', 'z'], v3 = (x, y, z) => ({ x, y, z });
const cube = (p, h = 300, more = {}) => ({
  key: p, box: { min: v3(p.x - h, p.y - h, p.z - h), max: v3(p.x + h, p.y + h, p.z + h) },
  snaps: K.flatMap(k => [-1, 1].map(s => ({ position: { ...p, [k]: p[k] + h * s }, normal: { ...v3(0, 0, 0), [k]: s } }))), ...more
});
const ROOM = { min: v3(-8000, -8000, -8000), max: v3(8000, 8000, 8000) };
const same = (a, b, off = 10) => K.every(k => Math.abs(a[k] - b[k]) < off);
const over = (a, b, slack) => K.every(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > slack);
// (crosses of a fitted arm, step: each up to that much off the next; exact at the module as any)
// (and flush: a cross against the hull of a module that has no room for one at its connection points)
const against = (a, b) => K.some(k => (Math.abs(a.box.max[k] - b.box.min[k]) < 10 || Math.abs(b.box.max[k] - a.box.min[k]) < 10) && K.every(q => q === k || Math.min(a.box.max[q], b.box.max[q]) - Math.max(a.box.min[q], b.box.min[q]) > 50));
const meet = (a, b) => (a.flush && b.step === undefined && against(a, b)) || (b.flush && a.step === undefined && against(a, b)) || a.snaps.some(s => b.snaps.some(t => same(s.position, t.position, a.step !== undefined && b.step !== undefined ? 10 + Math.max(a.step, b.step) : 10) && K.reduce((n, k) => n + s.normal[k] * t.normal[k], 0) < -0.9));
/** The things joined to each other, as a number for each. */
const groups = (all) => {
  const g = all.map(() => -1);
  all.forEach((_, i) => { if (g[i] >= 0) return; g[i] = i; for (const a of (function* () { const q = [i]; for (const x of q) { yield x; all.forEach((m, j) => { if (g[j] < 0 && meet(all[x], m)) { g[j] = i; q.push(j); } }); } })()) void a; });
  return g;
};
/** No cross hangs loose: each has two connections or more, and each chain joins modules that were separate. */
function attached(mods, crosses, what) {
  const was = groups(mods), chain = groups(crosses);
  crosses.forEach((c, i) => {
    assert.ok([...mods, ...crosses].filter(m => m !== c && meet(c, m)).length >= 2, `${what}: every cross goes on at two sides`);
    const ends = new Set(mods.flatMap((m, j) => (crosses.some((d, k) => chain[k] === chain[i] && meet(d, m)) ? [was[j]] : [])));
    assert.ok(ends.size >= 2, `${what}: every chain joins two separate parts`);
  });
  return new Set(groups([...mods, ...crosses]).slice(0, mods.length)).size;
}
/** Clear of all, in the room, attached; and how many separate parts are left. */
function check(mods, r, what, left) {
  const before = JSON.stringify(mods), on = (p) => K.every(k => Math.abs((p[k] - r.places[0][k]) / 400 - Math.round((p[k] - r.places[0][k]) / 400)) < 1e-6);
  const C = r.places.map(p => cube(p, 200, { step: on(p) ? 0 : r.shift || 0, flush: r.hull > 0 }));
  C.forEach((c, i) => {
    for (const m of mods) { assert.ok(!over(c.box, m.box, 9), `${what}: clear of the modules`); for (const l of m.lanes || []) assert.ok(!over(c.box, l, 0.5), `${what}: out of the lanes`); }
    for (const d of C.slice(i + 1)) assert.ok(!over(c.box, d.box, 1 + Math.max(c.step, d.step)), `${what}: clear of each other`);
    assert.ok(K.every(k => c.box.min[k] >= ROOM.min[k] - 1 && c.box.max[k] <= ROOM.max[k] + 1), `${what}: in the plot`);
  });
  assert.strictEqual(attached(mods, C, what), r.left, `${what}: the parts left`);
  if (left !== undefined) assert.strictEqual(r.left, left, what);
  assert.strictEqual(JSON.stringify(mods), before);
}
{
  const row = [cube(v3(0, 0, 0)), cube(v3(1400, 0, 0))], r = placeJoiningCrosses(row, ROOM);
  assert.deepStrictEqual(r.places.map(p => [p.x, p.y, p.z]).sort((a, b) => a[0] - b[0]), [[500, 0, 0], [900, 0, 0]], 'the shortest chain');
  check(row, r, 'two', 1);
  const joined = placeJoiningCrosses([cube(v3(0, 0, 0)), cube(v3(600, 0, 0))], ROOM);
  assert.deepStrictEqual(joined, { places: [], parts: 1, left: 1 }, 'joined already: nothing to add');
  for (const none of [[], [cube(v3(0, 0, 0))]]) assert.strictEqual(placeJoiningCrosses(none, ROOM).places.length, 0);
  // Off every grid of the other's: no chain could end at both, so there is none
  const odd = [cube(v3(0, 0, 0)), cube(v3(1430, 70, 110))], no = placeJoiningCrosses(odd, ROOM);
  assert.deepStrictEqual(no, { places: [], parts: 2, left: 2 }, 'nothing that ends short of a module');
  // Two pairs, each on a grid of its own: each joined on its own
  const pairs = [...row, cube(v3(130, 3070, 50)), cube(v3(1530, 3070, 50))];
  const two = placeJoiningCrosses(pairs, ROOM); check(pairs, two, 'two grids', 2); assert.strictEqual(two.places.length, 4);
  // One without connection points is joined to nothing
  const bare = [...row, { key: 'bare', box: { min: v3(-300, 1700, -300), max: v3(300, 2300, 300) }, snaps: [] }];
  check(bare, placeJoiningCrosses(bare, ROOM), 'no connection points', 2);
  // A wall and a lane between them: the chain goes round
  const wall = { key: 'wall', box: { min: v3(1200, -900, -900), max: v3(1600, 900, 900) }, snaps: [] };
  const three = [cube(v3(0, 0, 0)), wall, cube(v3(3000, 0, 0), 300, { lanes: [{ min: v3(1900, 300, -900), max: v3(3700, 6000, 900) }] })];
  check(three, placeJoiningCrosses(three, ROOM), 'a wall', 2);
  // Shut in: no way to it
  const shut = [cube(v3(0, 0, 0)), cube(v3(3000, 0, 0), 300, { lanes: [{ min: v3(1500, -1500, -1500), max: v3(4500, 1500, 1500) }] })];
  assert.deepStrictEqual(placeJoiningCrosses(shut, ROOM), { places: [], parts: 2, left: 2 });
  // ... which does not keep others from being joined
  const beside = [...shut, cube(v3(0, 4000, 0)), cube(v3(1400, 4000, 0))];
  check(beside, placeJoiningCrosses(beside, ROOM), 'one shut in', 2);
  // A connection point that faces into its own module gets no cross in there
  const inward = [cube(v3(0, 0, 0)), cube(v3(2000, 0, 0))];
  for (const m of inward) for (const s of m.snaps) for (const k of K) s.normal[k] = -s.normal[k] || 0;
  assert.strictEqual(placeJoiningCrosses(inward, ROOM).places.length, 0);
  const many = [], mixed = [];
  for (let i = 0; i < 40; i++) {
    many.push(cube(v3((i * 7 % 9 - 4) * 1600, (i * 5 % 7 - 3) * 2000, (i % 5 - 2) * 2400)));
    const d = i % 4 * 70; mixed.push(cube(v3((i * 7 % 9 - 4) * 1600 + d, (i * 5 % 7 - 3) * 2000 + d, (i % 5 - 2) * 2400)));
  }
  check(many, placeJoiningCrosses(many, ROOM), 'forty', 1);
  const mix = placeJoiningCrosses(mixed, ROOM); check(mixed, mix, 'forty on four grids'); assert.ok(mix.left < mix.parts);
}
{
  // The spine: at the middle, unbroken, all else hanging on it; and no module moved
  const spined = (mods, what, left) => {
    const r = placeCrossSpine(mods, ROOM), S = [...r.places.slice(0, r.spine), ...r.used.map(i => mods[i].key)].sort((a, b) => a.y - b.y);
    check(mods, r, what, left);
    assert.ok(S.length && S.every((p, i) => p.x === S[0].x && p.z === S[0].z && p.y === S[0].y + 400 * i), `${what}: one unbroken column`);
    return { r, S };
  };
  const ring = [];
  for (let i = 0; i < 12; i++) { const a = i % 4; ring.push(cube(v3([1600, 0, -1600, 0][a], i * 400 - 2200, [0, 1600, 0, -1600][a]), 200)); }
  const { r, S } = spined(ring, 'round the middle', 1);
  assert.deepStrictEqual([S[0].x, S[0].z, S.length, r.attached], [0, 0, 12, 12], 'at the bounding centre, as high as the modules, each with an arm');
  // Arms go sideways: each on the level of its module, straight out, with none above another but the spine's
  const climbs = (q, by = 1) => { const o = q.places.slice(q.spine); return o.filter(p => o.some(t => Math.abs(t.y - p.y - 400) < by && Math.abs(t.x - p.x) < by && Math.abs(t.z - p.z) < by)).length; };
  assert.ok(climbs(r) === 0 && r.places.every(p => p.x === 0 || p.z === 0), 'straight arms');
  // ... and from the closest arm: one behind another on its level takes the few crosses from there
  const behind = [...ring, cube(v3(3200, -2200, 0), 200), cube(v3(-3200, -2200, 0), 200)], bh = placeCrossSpine(behind, ROOM);
  check(behind, bh, 'one behind another', 1); assert.ok(bh.places.length - r.places.length <= 16 && climbs(bh) === 0, `${bh.places.length - r.places.length} more, ${climbs(bh)} up`);
  // One off the line and higher: sideways first, up at the module's end
  const higher = [...ring, cube(v3(5130, 3270, 90), 200)], hi = placeCrossSpine(higher, ROOM); check(higher, hi, 'one higher up', 1);
  const last = hi.places.slice(-8), rises = last.map((p, i) => i && Math.abs(p.y - last[i - 1].y) > 200).filter(Boolean).length;
  assert.ok(hi.fitted === 1 && rises <= 3, `${rises} up`);
  // A module in the middle: beside it, whole
  const filled = [...ring, cube(v3(0, 200, 0), 200)], b = spined(filled, 'the middle taken', 1);
  assert.strictEqual(Math.hypot(b.S[0].x, b.S[0].z), 400, 'the nearest clear column'); assert.ok(b.S.length >= 11);
  // The station's own crosses in line with the middle are part of the spine, and others draw it to them
  const own = (p) => cube(p, 200, { structure: true });
  const partly = [...ring, own(v3(0, -600, 0)), own(v3(0, -200, 0)), own(v3(0, 1000, 0))], c = spined(partly, 'crosses of its own', 1);
  assert.deepStrictEqual([c.r.used.slice().sort(), c.r.spine, c.S.length, c.S[0].x, c.S[0].z], [[12, 13, 14], 9, 12, 0, 0], 'built through them');
  const aside = [...ring, ...[-1000, -600, -200, 200].map(y => own(v3(400, y, 0)))], d = spined(aside, 'crosses beside the middle', 1);
  assert.deepStrictEqual([d.r.used.length, d.S[0].x, d.S[0].z], [4, 400, 0]);
  const notStructure = [...ring, cube(v3(0, -600, 0), 200)];
  assert.strictEqual(placeCrossSpine(notStructure, ROOM).used.length, 0, 'only structure modules');
  // One to go through: its column, wherever it is, and also between modules that shut it in
  const lone = [...ring, own(v3(-2800, 600, 1200))], g = placeCrossSpine(lone, ROOM, undefined, 12);
  check(lone, g, 'through the one', 1);
  assert.ok(g.used.includes(12) && g.places.slice(0, g.spine).every(p => p.x === -2800 && p.z === 1200) && g.spine >= 9, 'the spine is in its column');
  const pressed = [...ring, own(v3(-2800, 600, 1200)), cube(v3(-2800, 1000, 1200), 200, { snaps: [] }), cube(v3(-2800, 200, 1200), 200, { snaps: [] })];
  const h = placeCrossSpine(pressed, ROOM, undefined, 12); assert.strictEqual(h.hull, 2); check(pressed, h, 'shut in above and below', 1); assert.deepStrictEqual([h.used, h.spine], [[12], 0]);
  // (on a grid with nothing else: all its arms are fitted)
  const alone = [...ring, own(v3(-2670, 530, 1290))]; const al = placeCrossSpine(alone, ROOM, undefined, 12);
  check(alone, al, 'the one on a grid of its own', 1); assert.ok(al.used.includes(12) && al.places.slice(0, al.spine).every(p => p.x === -2670 && p.z === 1290));
  // What does not line up with the one spine gets a fitted arm: exact at the module, small steps between crosses
  const offLine = [...ring, ...[0, 1, 2].map(i => cube(v3(3130, i * 1200 - 1200, 50), 200))], f = placeCrossSpine(offLine, ROOM);
  check(offLine, f, 'some out of line', 1);
  assert.deepStrictEqual([f.attached, f.fitted], [15, 3]); assert.ok(f.shift > 0 && f.shift <= 100, `steps of ${f.shift} m`);
  assert.ok(f.places.slice(0, f.spine).every(p => p.x === f.places[0].x && p.z === f.places[0].z), 'the column stays straight');
  // Many, each with its own offset, and one between them without connection points
  const strewn = [];
  for (let i = 0; i < 30; i++) strewn.push(cube(v3((i * 7 % 9 - 4) * 1600 + i * 37 % 390, (i * 5 % 7 - 3) * 1900 + i * 53 % 390, (i % 5 - 2) * 2400 + i * 71 % 390)));
  strewn[7].snaps = []; const all = placeCrossSpine(strewn, ROOM);
  check(strewn, all, 'each on a grid of its own', 1); assert.deepStrictEqual([all.attached, all.hull], [30, 1]);
  // Arms go on from the closest arm: a far row off the grid takes one arm out to it, not one each
  const farRow = [...ring, ...[0, 1, 2, 3].flatMap(i => [-1, 1].map(s => cube(v3(s * (5130 + i * 90), 90, s * (i * 900 - 1300)), 200)))], fr = placeCrossSpine(farRow, ROOM);
  check(farRow, fr, 'a far row', 1); const extra = fr.places.length - placeCrossSpine(ring, ROOM).places.length; assert.ok(extra < 8 * 9, `${extra} more crosses for eight, each thirteen from the ring`);
  // One in a lane all round it cannot be reached: it is counted as left
  const walled = [...ring, cube(v3(5030, 40, 70), 200, { lanes: [{ min: v3(4000, -1500, -1500), max: v3(6500, 1500, 1500) }] })];
  check(walled, placeCrossSpine(walled, ROOM), 'one that is shut in', 2);
  // All in one piece already: the spine is built all the same, to modules
  const row = Array.from({ length: 5 }, (_, i) => cube(v3(i * 400 - 800, 0, 0), 200)), one = placeCrossSpine(row, ROOM);
  assert.ok(one.spine >= 1 && one.attached >= 2 && one.parts === 1);
  // Modules a few metres off each other still share the spine
  const drift = ring.map((m, i) => cube(v3((m.box.min.x + m.box.max.x) / 2 + i % 3 * 3, (m.box.min.y + m.box.max.y) / 2 + i % 2 * 4, (m.box.min.z + m.box.max.z) / 2), 200));
  assert.strictEqual(placeCrossSpine(drift, ROOM).attached, 12);
  // Two groups on grids of their own: the spine is on the bigger one's, with a fitted arm to the other
  const groups2 = [...row, cube(v3(130, 2070, 50), 200)], main = placeCrossSpine(groups2, ROOM);
  assert.ok(main.spine >= 1 && main.attached >= 2); assert.deepStrictEqual([main.parts, main.left, main.fitted], [2, 1, 1]);
  // Terran's cross is 800 m wide
  const wide = placeCrossSpine(ring, ROOM, { x: 800, y: 400, z: 800 });
  assert.ok(wide.places.every((p, i) => wide.places.every((q, j) => i === j || Math.abs(p.x - q.x) >= 799 || Math.abs(p.z - q.z) >= 799 || Math.abs(p.y - q.y) >= 399)));
  assert.strictEqual(placeCrossSpine([cube(v3(0, 0, 0))], ROOM).places.length, 0, 'one module: nothing to attach');
}
console.log('  ✓ a spine through the middle, with an arm to every module');
console.log('  ✓ crosses join the parts by short chains, clear of modules, lanes and the plot\'s edge');

// --- In the viewer: no decorator or order of them lets it move a module ---
const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const panel = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');
const log = console.log; console.log = () => {};
const make = (macro, index, half) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(half * 2, half * 2, half * 2));
  Object.assign(m.userData, { index, macro, originalPosition: new THREE.Vector3(), originalRotation: { yaw: 0, pitch: 0, roll: 0 } });
  return m;
};
const v = Object.create(StationViewer.prototype);
v.modulesGroup = new THREE.Group(); v.planLoadId = 1; v.currentPlan = { modules: [] };
v.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } };
v.getModuleWorldBoundingBox = (m) => { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m); };
v.getModuleInitialSize = (m) => new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3());
v.updatePlotBoxViolations = v.renderScene = v.highlightModulesByFilter = v.fitCameraToStation = v.setBuildProgress = v.poseModuleGroup = v.discardUnplacedModuleGroup = () => {};
v.dressModuleGroup = (m, mod) => { m.userData.index = mod.index; m.userData.macro = mod.macro; };
v.precompileShaders = async () => {};
v.getSnapWorldNormal = (m, d) => new THREE.Vector3(...d.userData.facing).applyQuaternion(m.quaternion);
v.buildModuleSnapPoints = (m) => {
  const g = new THREE.Group(); g.name = 'module_snaps_group';
  const h = 200;
  for (const s of cube(v3(0, 0, 0), h).snaps) { const d = new THREE.Object3D(); d.position.set(s.position.x, s.position.y, s.position.z); d.userData = { isSnapPoint: true, facing: K.map(k => s.normal[k]) }; g.add(d); }
  m.add(g);
};
v.loadModuleMesh = async (mod) => { await new Promise(r => setTimeout(r, 5)); return make(mod.macro, mod.index, 200); };
const asBox = (m) => ({ snaps: m.getObjectByName('module_snaps_group').children.map(d => ({ position: d.getWorldPosition(new THREE.Vector3()), normal: v.getSnapWorldNormal(m, d) })) });
['prod_gen_hullparts_macro', 'hab_arg_l_01_macro', 'storage_arg_l_liquid_01_macro', 'prod_gen_water_macro', 'struct_arg_cross_01_macro'].forEach((macro, index) => {
  const m = make(macro, index, 200);
  m.position.set(index * 1200 - 2400, index % 3 * 1600, index % 2 * 2000);
  m.userData.originalPosition.copy(m.position);
  v.buildModuleSnapPoints(m); v.modulesGroup.add(m);
  v.currentPlan.modules.push({ index, macro, position: { x: m.position.x, y: m.position.y, z: -m.position.z }, rotation: {} });
});
const own = v.modulesGroup.children.slice();
const pose = () => JSON.stringify(own.map(m => [...m.position.toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 10) + 0)));
const done = async () => { for (let i = 0; i < 200 && (i < 3 || v.addingCrosses); i++) await new Promise(r => setTimeout(r, 5)); };
const sound = (what) => {
  const added = v.addedCrosses();
  if (/alone/.test(what)) assert.ok(added.length > 0, `${what}: crosses added`);
  const s = v.structuresFound, step = s?.spine ? { step: s.shift, flush: s.hull > 0 } : {};
  attached(own.map(asBox), added.map(m => ({ ...asBox(m), ...step })), what);
  assert.strictEqual(v.modulesGroup.children.length, own.length + added.length);
  assert.strictEqual(v.currentPlan.modules.length, own.length + added.length, `${what}: in the plan too`);
  assert.strictEqual(new Set(v.currentPlan.modules.map(m => m.index)).size, v.currentPlan.modules.length);
  for (const m of added) {
    const p = v.currentPlan.modules.find(q => q.index === m.userData.index);
    assert.ok(Math.abs(p.position.x - m.position.x) < 1 && Math.abs(p.position.y - m.position.y) < 1 && Math.abs(p.position.z + m.position.z) < 1);
    for (const o of own) assert.ok(!over(v.getModuleWorldBoundingBox(m), v.getModuleWorldBoundingBox(o), 9), `${what}: clear`);
  }
};
panel.clearActionableElements(); panel.setBlueprintModeActive(true, v);
const blueprint = pose();
panel.addActionableElement('missing-crosses', 0);
assert.ok(!panel.isBlueprintModeActive(), 'picking it unticks Blueprint');
panel.setBlueprintModeActive(false, v); // (a second time while the first cross loads)
v.processDecorators(); await done();
assert.strictEqual(pose(), blueprint, 'alone: the blueprint\'s arrangement'); sound('alone');
const count = v.addedCrosses().length;
v.processDecorators(); await done(); assert.strictEqual(v.addedCrosses().length, count, 'again: the same');
panel.setBlueprintModeActive(true, v); await done();
assert.strictEqual(v.addedCrosses().length, 0, 'Blueprint: none'); assert.strictEqual(v.currentPlan.modules.length, own.length);
panel.setBlueprintModeActive(false, v); await done(); assert.strictEqual(v.addedCrosses().length, count);
panel.clearActionableElements(); v.processDecorators(); await done(); assert.strictEqual(v.addedCrosses().length, 0, 'taken out: gone');
// Cross Spine alone; and the cross is the faction's
panel.setBlueprintModeActive(true, v); panel.addActionableElement('cross-spine', 0);
assert.ok(!panel.isBlueprintModeActive()); await done();
assert.strictEqual(pose(), blueprint); sound('Cross Spine alone'); assert.ok(v.structuresFound.spine > 0);
const kinds = () => [...new Set(v.addedCrosses().map(m => m.userData.macro))].join();
assert.strictEqual(kinds(), 'struct_arg_cross_01_macro');
const macros = own.map(m => m.userData.macro);
// (the station's one cross has the spine in its column, and its type; with two it is in the middle again)
const lone = own.find(m => /cross/.test(m.userData.macro)), inIts = () => v.structuresFound.places.slice(0, v.structuresFound.spine).every(p => p.x === lone.position.x && p.z === lone.position.z);
assert.ok(v.structuresFound.used.length === 1 && inIts());
lone.userData.macro = 'struct_tel_cross_01_macro'; v.processDecorators(); await done(); assert.strictEqual(kinds(), 'struct_tel_cross_01_macro'); assert.ok(inIts());
own[0].userData.macro = 'struct_arg_cross_01_macro'; v.processDecorators(); await done(); assert.ok(!inIts());
own.forEach((m, i) => { m.userData.macro = macros[i]; });
for (const [race, cross] of [['par', 'par'], ['tel', 'tel'], ['ter', 'ter'], ['spl', 'arg'], ['bor', 'arg']]) {
  own.forEach((m, i) => { m.userData.macro = macros[i].replace('_arg_', `_${race}_`).replace('_gen_', `_${race}_`); });
  assert.strictEqual(v.crossToAdd().macro, `struct_${cross}_cross_01_macro`);
  if (race === 'par') { v.processDecorators(); await done(); assert.strictEqual(kinds(), 'struct_par_cross_01_macro', 'not Argon ones kept from before'); }
}
own.forEach((m, i) => { m.userData.macro = macros[i]; });
for (const list of [[['alignment-anchor', 1]], [['alignment-anchor', 2]], [['layers', 1]], [['row-pattern', 1]], [['spinal-tap', 0]]]) for (const structure of ['missing-crosses', 'cross-spine']) {
  panel.clearActionableElements(); panel.setBlueprintModeActive(true, v); panel.setBlueprintModeActive(false, v);
  for (const [id, k] of list) panel.addActionableElement(id, k);
  v.processDecorators(); await done();
  const without = pose(), what = `${structure} with ${list.map(l => l.join(' ')).join(', ')}`;
  panel.addActionableElement(structure, 0); v.processDecorators(); await done();
  assert.strictEqual(pose(), without, `${what}: as without`); sound(what);
}
panel.clearActionableElements();
console.log = log;
console.log('[SUCCESS] Add Structures moves no module');
