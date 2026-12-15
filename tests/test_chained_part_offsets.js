import assert from 'assert';
import { execFileSync } from 'child_process';

// Every component-offsets.json entry must match the game XML, as the offsets generator composes
// it (connection offsets down their parent chains, turns, pivots, the part_main group shift).
// Hand entries drifted in several ways before this was enforced, drawing parts metres to
// kilometres out: chained parts stored relative to their parent (prod_par_majasnails' algae,
// prod_gen_scrap_recycler's core), chains composed without a root's turn (prod_gen_hullparts'
// arm 8), missing turns (prod_bor_bofu's refuel arms), and parts the XML puts at the origin
// moved by hand (dockingbay_arg_s_01's floor, radar_arg_dish_01's antenna).
console.log('[*] Testing component offsets against the component XML...');

// Hand-tuned entries that knowingly differ, each with its own test
const KEPT = new Set([
  'hab_arg_l_01/detail_m_main' // test_hab_arg_l_01_alignment.js
]);

const report = execFileSync(process.execPath, ['tools/generate-component-offsets.js', '--verbose'], { encoding: 'utf8' });
const differing = report.split('\n')
  .filter(l => l.startsWith('  ~ '))
  .filter(l => !KEPT.has(l.slice(4).split(':')[0]));

assert.strictEqual(differing.length, 0, `component-offsets.json entries differ from the XML:\n${differing.join('\n')}`);
console.log(`  ✓ [PASS] every entry matches the XML (${KEPT.size} hand-tuned entry kept)`);
