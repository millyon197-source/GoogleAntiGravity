import assert from 'assert';
import { execFileSync } from 'child_process';

// Chained parts (connection parent="...") must be stored in component space: the loader attaches
// each child to its parent keeping where it is drawn. prod_par_majasnails' algae segments and
// prod_gen_refinedmetals' band/plate parts were stored relative to their parent, and its parts
// hung off part_main ignored that connection's offset, drawing them 157-832 m out.
console.log('[*] Testing chained part offsets against the component XML...');

const report = execFileSync(process.execPath, ['tools/generate-component-offsets.js', '--verbose'], { encoding: 'utf8' });

for (const key of ['prod_par_majasnails', 'prod_gen_refinedmetals']) {
  const differing = report.split('\n').filter(l => l.startsWith(`  ~ ${key}/`));
  assert.strictEqual(differing.length, 0, `${key} entries differ from the XML:\n${differing.join('\n')}`);
  console.log(`  ✓ [PASS] ${key}: every part matches the XML`);
}
