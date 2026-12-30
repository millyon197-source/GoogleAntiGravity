/** Habitats about 415 m from side to side count as 400 m, and Cross Spine turns every habitat's shortest side to the spine. */
import assert from 'node:assert';
import * as THREE from 'three';
import { getInitialModuleSize, habitatSizeOnGrid } from '../packages/catalog/src/index.js';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const { StationViewer } = await import('../src/viewer.js');

assert.deepStrictEqual(getInitialModuleSize('hab_arg_l_01_macro'), [400, 1600, 569.32]);
assert.deepStrictEqual(habitatSizeOnGrid('hab_xen_l_09_macro', [600, 415, 414]), [600, 415, 400], 'any habitat, not its height');
for (const [macro, size] of [['hab_arg_s_01_macro', [246.8, 800, 389.8]], ['hab_spl_l_01_macro', [467.7, 1600, 490.3]], ['prod_gen_hullparts_macro', [415, 500, 415]]]) assert.strictEqual(habitatSizeOnGrid(macro, size), size, macro);

const v = Object.create(StationViewer.prototype);
v.modulesGroup = new THREE.Group(); v.currentPlan = { modules: [] };
v.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } };
const add = (macro, x, z, yaw, size = [414.8, 1600, 569.3]) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(...size)), index = v.modulesGroup.children.length;
  Object.assign(m.userData, { index, macro }); m.position.set(x, 0, z); m.rotation.y = yaw * Math.PI / 180;
  v.modulesGroup.add(m); v.currentPlan.modules.push({ index, macro, position: { x, y: 0, z: -z }, rotation: { yaw: 0, pitch: 0, roll: 0 } });
  return m;
};
const H = 'hab_arg_l_01_macro', size = (m) => v.getModuleWorldBoundingBox(m).getSize(new THREE.Vector3()).toArray().map(Math.round);
const ALONG_X = [569, 1600, 400], ALONG_Z = [400, 1600, 569];
const spine = { min: { x: -200, y: -3000, z: -200 }, max: { x: 200, y: 3000, z: 200 } };
const pose = () => JSON.stringify([v.modulesGroup.children.map(m => [...m.position.toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 1000) + 0)), v.currentPlan.modules]);
const right = add(H, 1000, 0, 90), left = add(H, -1000, 100, 0), front = add(H, 100, 1000, 90), back = add(H, 0, -1000, 0);
const small = add('hab_arg_s_01_macro', 2000, 0, 0, [247, 800, 390]), askew = add(H, -4000, 0, 93.3), over = add(H, 0, 0, 90);
over.position.y = 4000;
// (one next to the spine would turn into it, another into a factory, with no room behind)
const near = add(H, 400, 2000, 90), shut = add(H, 5000, 0, 0);
near.position.set(410, 0, -100); near.rotation.y = 0; right.position.x = 3000;
add('prod_gen_hullparts_macro', 5450, 0, 0, [480, 500, 500]);
assert.deepStrictEqual([right, left, front, back].map(size), [ALONG_X, ALONG_Z, ALONG_X, ALONG_Z]);
const before = pose();
assert.strictEqual(v.turnHabitatsToSpine(spine), true);
assert.deepStrictEqual([right, left, front, back, askew].map(size), [ALONG_X, ALONG_X, ALONG_Z, ALONG_Z, ALONG_X], 'its length points at the spine');
assert.deepStrictEqual(size(small), [390, 800, 247], 'any kind of habitat');
assert.deepStrictEqual([near, shut, over].map(size), [ALONG_X, ALONG_Z, ALONG_X], 'not into a module, nor one right above the spine');
assert.ok(near.position.distanceTo(new THREE.Vector3(810, 0, -100)) < 0.01, 'next to the spine: a cross further out');
assert.ok(shut.position.distanceTo(new THREE.Vector3(5000, 0, 0)) < 0.01);
assert.ok(left.position.distanceTo(new THREE.Vector3(-1000, 0, 100)) < 0.01, 'about its own middle');
assert.strictEqual(Math.abs(v.currentPlan.modules[left.userData.index].rotation.yaw), 90, 'in the plan too');
assert.deepStrictEqual([...v.linedUp.keys()], [left, front, small, askew, near]);
v.putBackLinedUp(); assert.strictEqual(pose(), before, 'and back');

// two packed 400 m apart both turn, though they then reach into each other
const pair = [0, 1].map(i => add(H, -3000 + 400 * i, 1500, 0)), was = pose();
v.turnHabitatsToSpine(spine);
assert.deepStrictEqual(pair.map(size), [ALONG_X, ALONG_X]);
v.putBackLinedUp(); assert.strictEqual(pose(), was);

// one joined to a module at its side keeps the joint, so it does not turn
const dot = (m, x) => { const g = new THREE.Group(), d = new THREE.Object3D(); g.name = 'module_snaps_group'; d.userData.isSnapPoint = true; d.position.set(x, 0, 0); g.add(d); m.add(g); };
const held = add(H, -6000, 0, 0), beside = add('prod_gen_hullparts_macro', -6500, 0, 0, [500, 300, 300]);
dot(held, -200); dot(beside, 300);
v.turnHabitatsToSpine(spine);
assert.deepStrictEqual(size(held), ALONG_Z, 'the joint is kept');
console.log('[SUCCESS] Habitats have their shortest side to the spine');
