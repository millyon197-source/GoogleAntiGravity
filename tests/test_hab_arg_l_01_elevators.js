import assert from 'assert';
import fs from 'fs';
import COMPONENT_OFFSETS from '../src/component-offsets.json' with { type: 'json' };

// hab_arg_l_01's two elevators had hand entries on the wrong sides (X not mirrored) and
// anim_elevator01 carried a 120 degree turn, which also swung its vertical .ANI travel sideways.
// Each must sit at its XML connection position, X mirrored, with no rotation.
console.log('[*] Testing hab_arg_l_01 elevator offsets against the component XML...');

const xml = fs.readFileSync('assets1/structures/habitat/hab_arg_l_01.xml', 'utf8');
const entries = COMPONENT_OFFSETS.hab_arg_l_01;

for (const part of ['anim_elevator01', 'anim_elevator002']) {
  const conn = [...xml.matchAll(/<connection\b[^>]*>([\s\S]*?)<\/connection>/g)]
    .find(m => new RegExp(`<part\\b[^>]*\\bname="${part}"`).test(m[1]));
  assert.ok(conn, `${part} connection must exist in the XML`);
  const pos = conn[1].match(/<offset>\s*<position\b([^>]*)>/)[1];
  const get = k => parseFloat(pos.match(new RegExp(`\\b${k}="([^"]*)"`))[1]);
  const expected = [-get('x'), get('y'), get('z')];

  const entry = entries[part];
  assert.ok(Array.isArray(entry), `${part} must have an offset entry`);
  assert.strictEqual(entry.length, 3, `${part} must have no rotation (got ${entry.length} values)`);
  entry.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 0.001, `${part}[${i}] should be ${expected[i]}, got ${v}`));
  console.log(`  ✓ [PASS] ${part} at [${entry.join(', ')}]`);
}
