import assert from 'assert';
import fs from 'fs';
import COMPONENT_OFFSETS from '../src/component-offsets.json' with { type: 'json' };

console.log('[*] Testing the Kha\'ak hive wire lights and the torus maze curve detail...');

// 1. landmarks_kha_hive_02's anim_pyramidl_wire_lights mesh was converted reflected about its origin:
//    its box centre is the XML <size> centre negated on every axis, so it floated 2,717 m off the
//    hive. The entry reflects it back with scale [-1, -1, -1] and the loader must apply that scale.
const wire = COMPONENT_OFFSETS.landmarks_kha_hive_02.anim_pyramidl_wire_lights;
assert.ok(wire && !Array.isArray(wire), 'the wire lights entry must be in object form');
assert.deepStrictEqual(wire.scale, [-1, -1, -1], 'the wire lights must be reflected back');
assert.strictEqual(wire.position.length, 3);
assert.strictEqual(wire.quaternion.length, 4);
const loader = fs.readFileSync('packages/adapter-three/src/models/module-mesh-loader.js', 'utf8');
assert.ok(/if \(off\.scale\)\s*\{\s*scene\.scale\.set\(off\.scale\[0\], off\.scale\[1\], off\.scale\[2\]\)/.test(loader),
  'the loader must apply an entry\'s scale');
console.log('  ✓ [PASS] wire lights reflected with scale [-1, -1, -1], and the loader applies it');

// 2. torus_maze's detail_s_wall_01_curve_01 shares its lod0 mesh with wall_element_01_curve_detail003,
//    whose XML pivot it lacks; without it the detail floated 185 m from its wall.
const dir = 'assets1/structures/landmarks/torus_maze_data';
const a = fs.readFileSync(`${dir}/detail_s_wall_01_curve_01-lod0.xmf`);
const b = fs.readFileSync(`${dir}/wall_element_01_curve_detail003-lod0.xmf`);
assert.ok(a.equals(b), 'the two curve details must share one mesh');
const detail = COMPONENT_OFFSETS.torus_maze.detail_s_wall_01_curve_01;
const wall = COMPONENT_OFFSETS.torus_maze.part_wall_01_curve_01;
// connection offset (-0.443, 0, -1.012 from the wall) plus the borrowed pivot (-285.86, 0, -234.60), X mirrored
const expected = [wall[0] + 0.4433594 + 285.8632, wall[1], wall[2] - 1.011841 - 234.6036];
detail.slice(0, 3).forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 0.01, `detail[${i}] should be ${expected[i]}, got ${v}`));
console.log(`  ✓ [PASS] curve detail at [${detail.slice(0, 3).join(', ')}]`);
