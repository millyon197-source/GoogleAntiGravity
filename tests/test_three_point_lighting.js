/** Three-point lighting: a key light with shadows, a weaker fill and a rim light behind; the shadow map fits the station. */
import assert from 'node:assert';
import * as THREE from 'three';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
const { StationViewer } = await import('../src/viewer.js');
const v = Object.create(StationViewer.prototype);
v.scene = new THREE.Scene(); v.camera = new THREE.PerspectiveCamera(); v.modulesGroup = new THREE.Group(); v.scene.add(v.modulesGroup);
v.setupLighting();
v.fitKeyShadow(); // (no modules yet)
const lights = v.scene.children.filter(o => o.isDirectionalLight), key = v.keyLight, [fill, rim] = lights.filter(l => l !== key);
assert.strictEqual(lights.length, 3); assert.ok(v.scene.children.some(o => o.isAmbientLight), 'and some light everywhere');
assert.ok([...v.scene.children].filter(o => o.isLight).every(l => l.color.getHex() === 0xffffff), 'white');
assert.deepStrictEqual(lights.filter(l => l.castShadow), [key], 'only the key light casts shadows');
assert.ok(key.intensity > rim.intensity && rim.intensity > fill.intensity);
assert.ok(key.position.x * fill.position.x < 0 && key.position.z > 0 && fill.position.z > 0 && rim.position.z < 0, 'from either side, and from behind');

const add = (x, y, z, size) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(...size));
  m.position.set(x, y, z);
  Object.assign(m.userData, { initialSize: new THREE.Vector3(...size), initialBounds: { min: size.map(s => -s / 2), max: size.map(s => s / 2) } });
  v.modulesGroup.add(m); return m;
};
const way = () => key.position.clone().sub(key.target.position).normalize(), from = way();
/** Every corner of every module is inside what the shadow map covers. */
const covered = () => {
  v.fitKeyShadow(); v.scene.updateMatrixWorld(true); key.shadow.updateMatrices(key);
  const m = new THREE.Matrix4().multiplyMatrices(key.shadow.camera.projectionMatrix, key.shadow.camera.matrixWorldInverse);
  return v.modulesGroup.children.every(o => { const at = o.geometry.attributes.position; return Array.from({ length: at.count }, (_, i) => i).every(i => new THREE.Vector3().fromBufferAttribute(at, i).applyMatrix4(o.matrixWorld).applyMatrix4(m).toArray().every(c => Math.abs(c) <= 1)); });
};
const width = () => key.shadow.camera.right - key.shadow.camera.left;
add(0, 0, 0, [400, 400, 400]); assert.ok(covered()); const small = width();
assert.ok(small < 1000, 'close round a single one');
const pier = add(9000, -8000, 4000, [800, 400, 6200]); assert.ok(covered(), 'and round all'); assert.ok(width() > small);
pier.rotation.y = 1; assert.ok(covered()); pier.position.set(-9000, 12000, -7000); assert.ok(covered(), 'also once moved');
assert.ok(way().distanceTo(from) < 1e-6, 'the light keeps its direction');
const at = key.position.clone(); v.fitKeyShadow(); assert.ok(key.position.equals(at));
v.modulesGroup.remove(pier); assert.ok(covered()); assert.ok(Math.abs(width() - small) < 1, 'close again without it');
console.log('[SUCCESS] Three-point lighting with fitted shadows');
