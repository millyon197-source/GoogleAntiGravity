/**
 * Axes: ticking it shows the three axis labels in the 3D view, at one size on screen, whatever the
 * camera looks at, however large the plot, and with the grid off.
 */
import assert from 'node:assert';
import * as THREE from 'three';
import { StationViewer } from '../src/viewer.js';

console.log('[*] Testing the orientation axes...');
const texts = [];
globalThis.document = { getElementById: () => null, createElement: () => ({ getContext: () => ({ fillRect() {}, strokeRect() {}, fillText(t) { texts.push(t); } }) }) };

const v = Object.create(StationViewer.prototype);
const W = 900, H = 700;
Object.assign(v, { scene: new THREE.Scene(), modulesGroup: new THREE.Group(), showGrid: true, showOrientation: false, majorGridSize: 5000, planLoading: true, bloomEnabled: false });
v.camera = new THREE.PerspectiveCamera(60, W / H, 1, 1000000);
let frames = 0;
v.renderer = { domElement: { clientWidth: W, clientHeight: H }, render: () => { frames++; v.scene.updateMatrixWorld(true); } };
v.lastRenderEnd = undefined;
const draw = () => { v.lastRenderEnd = undefined; v.renderScene(); };
const px = (p) => { const n = p.clone().project(v.camera); return [(n.x + 1) / 2 * W, (n.y + 1) / 2 * H, n.z]; };

v.rebuildGridAndBounds(20000, 20000, 20000, 0, 0, 0, -10000);
v.toggleOrientation(true);
assert.strictEqual(frames, 1, 'shown at once');
assert.deepStrictEqual([...texts].sort(), ['+X (RIGHT)', '+Y (UP)', '+Z (FORWARD)']);

for (const [from, to] of [[[-4526, 954, 6617], [-6062, -143, 5082]], [[90000, 60000, 90000], [0, 0, 0]], [[0, 500, -3], [0, 0, 0]], [[-300, -8000, 20], [0, 0, 0]]]) {
  v.camera.position.set(...from);
  v.camera.lookAt(...to);
  draw();
  const o = v.orientationHelper, origin = px(o.getWorldPosition(new THREE.Vector3()));
  assert.ok(Math.abs(origin[0] - 170) < 0.5 && Math.abs(origin[1] - 200) < 0.5, 'pinned to the lower left');
  for (const label of o.children.filter(c => c.isSprite)) {
    const [x, y, z] = px(label.getWorldPosition(new THREE.Vector3()));
    assert.ok(z > -1 && z < 1 && x > 58 && x < W - 58 && y > 15 && y < H - 15, `a label is in view (${[x, y].map(Math.round)})`);
    assert.ok(label.material.depthTest === false, 'in front of the station');
    // It lies the way its axis points in the middle of the view
    const axis = label.position.clone().normalize().transformDirection(v.camera.matrixWorldInverse);
    if (Math.hypot(axis.x, axis.y) > 0.3) {
      const dx = x - origin[0], dy = y - origin[1], l = Math.hypot(dx, dy), a = Math.hypot(axis.x, axis.y);
      assert.ok((dx * axis.x + dy * axis.y) / (l * a) > 0.97, 'points along its axis');
    }
  }
}
console.log('  ✓ all three labels in view from near, far, above and below');

v.toggleGrid(false);
v.rebuildGridAndBounds(20000, 20000, 20000, 0, 0, 0, -10000);
assert.ok(v.orientationHelper.visible && v.orientationHelper.parent === v.scene, 'also with the grid off');
v.toggleOrientation(false);
assert.strictEqual(v.orientationHelper.visible, false);
v.toggleGrid(true);
assert.strictEqual(v.orientationHelper.visible, false, 'the grid does not switch them on');
v.toggleOrientation(true);
assert.strictEqual(v.scene.children.filter(c => c === v.orientationHelper).length, 1);
console.log('  ✓ independent of the grid; unticked, they are gone');

console.log('\n[SUCCESS] Axes show their labels');
