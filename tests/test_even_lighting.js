/** The scene's light is even: white, without shadows, and nearly the same on a face turned any way. */
import assert from 'node:assert';
import * as THREE from 'three';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
const { StationViewer } = await import('../src/viewer.js');
const v = Object.create(StationViewer.prototype);
v.scene = new THREE.Scene(); v.camera = new THREE.PerspectiveCamera();
v.setupLighting();
const lights = [];
v.scene.traverse(o => { if (o.isLight) lights.push(o); });
assert.ok(lights.length && lights.every(l => l.color.getHex() === 0xffffff), 'white');
assert.ok(lights.every(l => !l.castShadow && (l.isAmbientLight || l.isDirectionalLight)), 'no shadows');
assert.ok(v.camera.children.length === 0 && v.camera.parent === v.scene, 'the same from wherever it is seen');
/** What a face turned this way gets: as the renderer counts it, ambient and directional light alike. */
const on = (n) => lights.reduce((sum, l) => sum + l.intensity * (l.isAmbientLight ? 1 : Math.max(0, n.dot(l.position.clone().normalize()))), 0);
const all = [];
for (let i = 0; i < 2000; i++) {
  const y = 1 - 2 * (i + 0.5) / 2000, r = Math.sqrt(1 - y * y), a = i * 2.399963;
  all.push(on(new THREE.Vector3(r * Math.cos(a), y, r * Math.sin(a))));
}
const most = Math.max(...all), least = Math.min(...all);
assert.ok(most / least < 1.12, `every side alike: ${least.toFixed(2)} to ${most.toFixed(2)}`);
console.log('[SUCCESS] The light is even on every side');
