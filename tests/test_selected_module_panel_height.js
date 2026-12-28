/** Selected Module Details is as tall as its contents: no height limit, no scrollbar of its own. */
import assert from 'node:assert';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const rule = (sel) => { const m = css.match(new RegExp(`(?:^|\\n)${sel.replace(/\./g, '\\.')} \\{([^}]*)\\}`)); assert.ok(m, `${sel} is styled`); return m[1]; };
assert.ok(!/max-height|\n\s*height/.test(rule('.selection-card')), 'the panel has no height limit');
assert.ok(/flex: 0 0 auto/.test(rule('.selection-card')), 'and is not squeezed by the panels above it');
assert.ok(!/overflow|max-height/.test(rule('.details-scroll-body')), 'its contents do not scroll inside it');
assert.ok(/overflow-y: auto/.test(rule('.sidebar')), 'the sidebar scrolls when the window is too short');
console.log('[SUCCESS] Selected Module Details fits its contents');
