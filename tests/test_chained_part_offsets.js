import assert from 'assert';
import { execFileSync } from 'child_process';

// Chained parts (connection parent="...") must be stored in component space: the loader attaches
// each child to its parent keeping where it is drawn. prod_par_majasnails' algae segments and
// prod_gen_refinedmetals' band/plate parts were stored relative to their parent, and its parts
// hung off part_main ignored that connection's offset, drawing them 157-832 m out.
console.log('[*] Testing chained part offsets against the component XML...');

const report = execFileSync(process.execPath, ['tools/generate-component-offsets.js', '--verbose'], { encoding: 'utf8' });

// Also: prod_gen_hullparts' arm 8 and robots 4-6 chains ignored their roots' 180 degree turn;
// radar_arg_dish_01's antenna was moved to a sub-element's position (its children with it); the
// small docking bays' floor group was lifted 15 m and the medium bays' light cones moved ~98 m.
const KEYS = [
  'prod_par_majasnails', 'prod_gen_refinedmetals', 'prod_gen_hullparts', 'radar_arg_dish_01',
  'dockingbay_arg_s_01', 'dockingbay_arg_s_01_lowtech', 'dockingbay_arg_s_01_hightech',
  'dockingbay_arg_m_01', 'dockingbay_arg_m_01_lowtech', 'dockingbay_arg_m_01_hightech',
  // the Boron refuel arms lacked their turn; the others held parent-relative chained parts
  'prod_bor_bofu', 'prod_tel_teladianium', 'prod_gen_water', 'prod_gen_scrap_recycler'
];
for (const key of KEYS) {
  const differing = report.split('\n').filter(l => l.startsWith(`  ~ ${key}/`));
  assert.strictEqual(differing.length, 0, `${key} entries differ from the XML:\n${differing.join('\n')}`);
  console.log(`  ✓ [PASS] ${key}: every part matches the XML`);
}
