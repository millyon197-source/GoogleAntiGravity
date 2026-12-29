/** Add Structures joins the modules with new crosses where they stand: none is moved or turned. */
import assert from 'node:assert';
import * as THREE from 'three';
import { placeJoiningCrosses } from '../packages/domain/src/services/joining-crosses.js';

const K = ['x', 'y', 'z'], v3 = (x, y, z) => ({ x, y, z });
const cube = (p, h = 300, more = {}) => ({
  key: p, box: { min: v3(p.x - h, p.y - h, p.z - h), max: v3(p.x + h, p.y + h, p.z + h) },
  snaps: K.flatMap(k => [-1, 1].map(s => ({ position: { ...p, [k]: p[k] + h * s }, normal: { ...v3(0, 0, 0), [k]: s } }))), ...more
});
const ROOM = { min: v3(-8000, -8000, -8000), max: v3(8000, 8000, 8000) };
const at = (c, k, s) => ({ ...c, [k]: c[k] + 200 * s });
const same = (a, b) => K.every(k => Math.abs(a[k] - b[k]) < 10);
const over = (a, b, slack) => K.every(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > slack);
/** Clear of all, in the room, and (exact) every module and cross joined into one, point to point. */
function check(mods, r, what, exact = true) {
  const before = JSON.stringify(mods), C = r.places.map(p => cube(p, 200));
  assert.strictEqual(new Set(r.places.map(p => JSON.stringify(p))).size, C.length, `${what}: one cross per place`);
  C.forEach((c, i) => {
    for (const m of mods) { assert.ok(!over(c.box, m.box, 9), `${what}: clear of the modules`); for (const l of m.lanes || []) assert.ok(!over(c.box, l, 0.5), `${what}: out of the lanes`); }
    for (const d of C.slice(i + 1)) assert.ok(!over(c.box, d.box, 1), `${what}: clear of each other`);
    assert.ok(K.every(k => c.box.min[k] >= ROOM.min[k] - 1 && c.box.max[k] <= ROOM.max[k] + 1), `${what}: in the plot`);
  });
  if (exact) {
    const all = [...mods, ...C], seen = new Set([0]), queue = [0];
    for (const i of queue) all.forEach((m, j) => { if (!seen.has(j) && m.snaps.some(s => all[i].snaps.some(t => same(s.position, t.position)))) { seen.add(j); queue.push(j); } });
    assert.strictEqual(seen.size, all.length, `${what}: all joined`);
    assert.deepStrictEqual([r.near, r.apart], [0, 0]);
  }
  assert.strictEqual(JSON.stringify(mods), before);
}
{
  const row = [cube(v3(0, 0, 0)), cube(v3(1400, 0, 0))], r = placeJoiningCrosses(row, ROOM);
  assert.deepStrictEqual(r.places.map(p => [p.x, p.y, p.z]).sort((a, b) => a[0] - b[0]), [[500, 0, 0], [900, 0, 0]], 'the shortest chain');
  check(row, r, 'two');
  const joined = placeJoiningCrosses([cube(v3(0, 0, 0)), cube(v3(600, 0, 0))], ROOM);
  assert.deepStrictEqual([joined.places.length, joined.parts], [0, 1], 'joined already: nothing to add');
  for (const none of [[], [cube(v3(0, 0, 0))]]) assert.strictEqual(placeJoiningCrosses(none, ROOM).places.length, 0);
  // A wall between them, and a lane: the chain goes round
  const wall = { key: 'wall', box: { min: v3(1200, -900, -900), max: v3(1600, 900, 900) }, snaps: [{ position: v3(1200, 0, 0), normal: v3(-1, 0, 0) }] };
  const three = [cube(v3(0, 0, 0)), wall, cube(v3(2800, 0, 0), 300, { lanes: [{ min: v3(1900, 300, -900), max: v3(3700, 6000, 900) }] })];
  // (the cube's grid: 500 + 400 n; the wall's: 1000 = 200 off it, so it is only nearly met)
  const round = placeJoiningCrosses(three, ROOM); check(three, round, 'a wall', false);
  assert.strictEqual(round.apart, 0); assert.strictEqual(round.near, 1);
  // Shut in: no way to it
  const shut = [cube(v3(0, 0, 0)), cube(v3(3000, 0, 0), 300, { lanes: [{ min: v3(1500, -1500, -1500), max: v3(4500, 1500, 1500) }] })];
  const none = placeJoiningCrosses(shut, ROOM); assert.deepStrictEqual([none.places.length, none.parts, none.apart], [0, 2, 1]);
  // A connection point that faces into its own module gets no cross in there
  const inward = [cube(v3(0, 0, 0)), cube(v3(2000, 0, 0))];
  for (const m of inward) for (const s of m.snaps) for (const k of K) s.normal[k] = -s.normal[k] || 0;
  check(inward, placeJoiningCrosses(inward, ROOM), 'facing in', false);
  const many = [];
  for (let i = 0; i < 40; i++) many.push(cube(v3((i * 7 % 9 - 4) * 1600, (i * 5 % 7 - 3) * 2000, (i % 5 - 2) * 2400)));
  const spread = placeJoiningCrosses(many, ROOM); check(many, spread, 'forty');
}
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
  const h = /cross/.test(m.userData.macro) ? 200 : 300;
  for (const s of cube(v3(0, 0, 0), h).snaps) { const d = new THREE.Object3D(); d.position.set(s.position.x, s.position.y, s.position.z); d.userData = { isSnapPoint: true, facing: K.map(k => s.normal[k]) }; g.add(d); }
  m.add(g);
};
v.loadModuleMesh = async (mod) => { await new Promise(r => setTimeout(r, 5)); return make(mod.macro, mod.index, 200); };
['prod_gen_hullparts_macro', 'hab_arg_l_01_macro', 'storage_arg_l_liquid_01_macro', 'prod_gen_water_macro', 'struct_arg_cross_01_macro'].forEach((macro, index) => {
  const m = make(macro, index, macro.includes('cross') ? 200 : 300);
  m.position.set(index * 1400 - 2000, index % 3 * 1600, index % 2 * 2000 + 700);
  m.userData.originalPosition.copy(m.position);
  v.buildModuleSnapPoints(m); v.modulesGroup.add(m);
  v.currentPlan.modules.push({ index, macro, position: { x: m.position.x, y: m.position.y, z: -m.position.z }, rotation: {} });
});
const own = v.modulesGroup.children.slice();
const pose = () => JSON.stringify(own.map(m => [...m.position.toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 10) + 0)));
const done = async () => { for (let i = 0; i < 200 && (i < 3 || v.addingCrosses); i++) await new Promise(r => setTimeout(r, 5)); };
const sound = (what) => {
  const added = v.addedCrosses();
  assert.ok(added.length > 0, `${what}: crosses added`);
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
for (const list of [[['alignment-anchor', 1]], [['alignment-anchor', 2]], [['layers', 1]], [['row-pattern', 1]], [['spinal-tap', 0]], [['cross-spine', 0]], [['cross-spine', 0], ['alignment-anchor', 1]]]) {
  panel.clearActionableElements(); panel.setBlueprintModeActive(true, v); panel.setBlueprintModeActive(false, v);
  for (const [id, k] of list) panel.addActionableElement(id, k);
  v.processDecorators(); await done();
  const without = pose(), what = list.map(l => l.join(' ')).join(', ');
  panel.addActionableElement('missing-crosses', 0); v.processDecorators(); await done();
  assert.strictEqual(pose(), without, `${what}: as without Add Structures`); sound(what);
}
panel.clearActionableElements();
console.log = log;
console.log('[SUCCESS] Add Structures moves no module');
