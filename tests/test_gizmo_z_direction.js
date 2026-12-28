/**
 * +Z on the Axes and on the translation gizmo is the blueprint's (and the Plot panel's) +Z, the
 * scene's -Z; and Left-Shift with a gizmo arrow moves the module to the plot wall that arrow points at.
 */
import assert from 'node:assert';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { StationViewer } from '../src/viewer.js';

console.log('[*] Testing the Z direction of the Axes and the gizmo...');
const texts = [];
globalThis.document = { getElementById: () => null, createElement: () => ({ getContext: () => ({ fillRect() {}, strokeRect() {}, fillText(t) { texts.push(t); } }) }) };

const v = Object.create(StationViewer.prototype);
const W = 800, H = 800;
v.scene = new THREE.Scene();
v.modulesGroup = new THREE.Group();
v.scene.add(v.modulesGroup);
v.camera = new THREE.PerspectiveCamera(60, 1, 1, 100000);
v.camera.position.set(3000, 2500, 3500);
v.camera.lookAt(0, 0, 0);
v.camera.updateMatrixWorld(true);
v.renderer = { domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }) } };
v.renderScene = v.updatePlotBoxViolations = () => {};
v.currentPlotConfig = { enabled: true, x: { plus: 1, minus: 2 }, y: { plus: 3, minus: 4 }, z: { plus: 5, minus: 6 } };

// 1. The Axes
const axes = v.createOrientationHelper();
const labels = axes.children.filter(c => c.isSprite);
assert.ok(labels[texts.indexOf('+Z (FORWARD)')].position.z < 0, "+Z points along the blueprint's +Z");
assert.ok(labels[texts.indexOf('+X (RIGHT)')].position.x > 0 && labels[texts.indexOf('+Y (UP)')].position.y > 0, 'X and Y as they were');

// 2. The gizmo
const mod = new THREE.Group();
mod.userData = { index: 1, macro: 'test_macro' };
mod.add(new THREE.Mesh(new THREE.BoxGeometry(200, 200, 200), new THREE.MeshBasicMaterial()));
v.modulesGroup.add(mod);
const tc = v.transformControls = new TransformControls(v.camera);
v.pointGizmoZForward(tc);
tc.attach(mod);
v.scene.add(tc.getHelper());
v.selectedModuleIndex = 1;
v.getModuleWorldBoundingBox = (m) => new THREE.Box3().setFromObject(m);
const moved = [];
v.onModuleMoved = (i, pos) => moved.push(pos);
for (const [axis, sign] of [['X', 1], ['Y', 1], ['Z', -1]]) {
  const long = tc._gizmo.gizmo.translate.children.filter(c => c.name === axis).map(c => new THREE.Box3().setFromBufferAttribute(c.geometry.attributes.position))
    .find(b => b.max[axis.toLowerCase()] - b.min[axis.toLowerCase()] > 0.4);
  assert.ok((long.min[axis.toLowerCase()] + long.max[axis.toLowerCase()]) * sign > 0, `${axis}: the shaft is on the + side`);
}

const wall = { '+X': ['x', 1000 - 100], '-X': ['x', -2000 + 100], '+Y': ['y', 3000 - 100], '-Y': ['y', -4000 + 100], '+Z': ['z', 5000 - 100], '-Z': ['z', -6000 + 100] };
const scene = { '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, -1], '-Z': [0, 0, 1] };
for (const offset of [new THREE.Vector3(), new THREE.Vector3(300, 0, 200)]) {
  for (const [name, dir] of Object.entries(scene)) {
    mod.position.set(0, 0, 0);
    mod.updateMatrixWorld(true);
    v.dragStartCollectiveBox = null;
    tc.axis = name[1];
    tc.getHelper().updateMatrixWorld(true);
    // A click on that arrow, on the gizmo as drawn
    v.gizmoWorldOffset = offset;
    const handle = tc._gizmo.picker.translate.children.find(c => c.name === name[1]);
    for (const group of [tc._gizmo.picker.translate, tc._gizmo.gizmo.translate]) for (const c of group.children) { c.position.copy(offset); c.updateMatrixWorld(true); }
    const at = new THREE.Vector3(...dir).multiplyScalar(0.45 * handle.scale.x).add(offset).project(v.camera);
    const event = { clientX: (at.x + 1) / 2 * W, clientY: (1 - at.y) / 2 * H };
    assert.strictEqual(v.getGizmoSelectedDirection(event), name, `the ${name} arrow`);
    assert.strictEqual(v.getDragDirectionFromDelta(name[1], new THREE.Vector3(...dir)), name, `a drag towards ${name}`);
    v.moveModulesFlushToPlotBBAxis(name, false);
    const [key, value] = wall[name];
    assert.strictEqual(moved.at(-1)[key], value, `${name}: to the wall at ${value} in blueprint coordinates`);
  }
}
console.log('  ✓ each arrow is told apart and leads to its own plot wall; Z as in the blueprint');

console.log('\n[SUCCESS] +Z is the same on the Axes, the gizmo, the Plot panel and the blueprint');
