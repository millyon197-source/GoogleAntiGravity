/** Habitats about 415 m from side to side count as 400 m, and Cross Spine turns them all alike. */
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
const first = add(H, 0, 0, 90), odd = add(H, 1000, 0, 0), alike = add(H, 2000, 0, 270), other = add('hab_arg_s_01_macro', 3000, 0, 0, [247, 800, 390]), shut = add(H, 5000, 0, 0);
add('prod_gen_hullparts_macro', 5450, 0, 0, [480, 500, 500]);
assert.deepStrictEqual([size(first), size(odd)], [[569, 1600, 400], [400, 1600, 569]]);
const pose = () => JSON.stringify([v.modulesGroup.children.map(m => [...m.position.toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 1000) + 0)), v.currentPlan.modules]);
const before = pose();
v.alignHabitats();
assert.deepStrictEqual([first, odd, alike, other, shut].map(size), [[569, 1600, 400], [569, 1600, 400], [569, 1600, 400], [247, 800, 390], [400, 1600, 569]], 'as the first is; not another kind, nor into a module');
assert.ok(odd.position.distanceTo(new THREE.Vector3(1000, 0, 0)) < 0.01, 'round its own axis');
assert.strictEqual(Math.abs(v.currentPlan.modules[1].rotation.yaw), 90, 'in the plan too'); assert.deepStrictEqual([...v.linedUp.keys()], [odd]);
v.putBackLinedUp(); assert.strictEqual(pose(), before, 'and back');

// two corner to corner turn together, though neither could alone; one a few degrees off is stood square
const pair = [add(H, -3000, 0, 0), add(H, -3000, 575, 0)].map((m, i) => { m.position.set(-3000 + 450 * i, 0, 3000 + 450 * i); return m; });
const askew = add(H, -6000, -3000, 93.3);

const was = pose();
v.alignHabitats();
assert.deepStrictEqual([...pair, askew].map(size), [[569, 1600, 400], [569, 1600, 400], [569, 1600, 400]]);
v.putBackLinedUp(); assert.strictEqual(pose(), was);
console.log('[SUCCESS] Habitats stand on the crosses\' grid');
