/**
 * Builds the per-part placement offsets (src/component-offsets.json) from the game's component XML.
 *
 * In X4 every part of a component hangs off a <connection> whose <offset> places it in the component
 * (optionally relative to another part, via the connection's parent="..." attribute). The converted
 * .dae meshes hold each part in its own local space, so the viewer must apply that offset or the part
 * is drawn at the module origin (e.g. detail_s_main of dockarea_bor_m_station_01_standard).
 *
 * Conversions applied so the values match what module-mesh-loader.js expects:
 *   - The converted meshes are mirrored on X relative to the game XML, so positions become (-x, y, z)
 *     and quaternions (qx, -qy, -qz, qw).
 *   - The loader shifts the whole module mesh group by the part_main offset (part-main-offsets.json),
 *     so each part's offset is stored relative to that shift.
 *   - Parented connections are composed down to component space first.
 *
 * Components already in component-offsets.json are hand-maintained (some rely on loader-side
 * parenting, e.g. prod_gen_advancedelectronics) and are never changed; the report compares them with
 * the generated values. Only components missing from the table are added.
 *
 *   node tools/generate-component-offsets.js            report only
 *   node tools/generate-component-offsets.js --write    add the missing components to the table
 *   node tools/generate-component-offsets.js --verbose  also list every disagreeing existing part
 *   node tools/generate-component-offsets.js --check    verify each new part's mesh against the XML
 *                                                      <size><center> once placed (slower: reads the .dae files)
 *   node tools/generate-component-offsets.js --fix-pivots [--keep=comp/part,...]
 *                                                      also rewrite existing parts whose mesh has a <pivot> and
 *                                                      whose table entry disagrees (except the --keep ones)
 *   node tools/generate-component-offsets.js --parents  write src/component-part-parents.json only: which drawn
 *                                                      part hangs off which (the loader attaches it so it follows)
 *   node tools/generate-component-offsets.js --regenerate=comp,...
 *                                                      replace these components' entries with the generated ones
 *   node tools/generate-component-offsets.js --fix-disagreeing=comp,... [--keep=comp/part,...]
 *                                                      rewrite only these components' parts that differ from the
 *                                                      generated ones; other entries (e.g. con_turret_*) are kept
 *   node tools/generate-component-offsets.js --add-missing [--keep=comp/part,...]
 *                                                      also add parts of existing components that the XML places
 *                                                      off the origin but the table has no entry for (drawn at 0)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const WRITE = args.has('--write');
const FIX_PIVOTS = args.has('--fix-pivots');
const ADD_MISSING = args.has('--add-missing');
const PARENTS = args.has('--parents');
const KEEP = new Set((process.argv.find(a => a.startsWith('--keep=')) || '--keep=').slice(7).split(',').filter(Boolean));
const pivotParts = new Set();
const VERBOSE = args.has('--verbose');
const CHECK = args.has('--check');

const OFFSETS_PATH = path.join(root, 'src/component-offsets.json');
const PARENTS_PATH = path.join(root, 'src/component-part-parents.json');
const PART_MAIN_PATH = path.join(root, 'src/part-main-offsets.json');
const HASH_TABLE_PATH = path.join(root, 'dae_hash_table.json');

// --regenerate=comp,...: components whose table entries are replaced wholesale by the generated
// ones (e.g. hand-made entries written relative to a parent part, from before the loader attached
// child parts by component-part-parents.json)
const REGENERATE = new Set((process.argv.find(a => a.startsWith('--regenerate=')) || '--regenerate=').slice(13).split(',').filter(Boolean));
// --fix-disagreeing=comp,...: rewrite just the parts of these components whose entries disagree
// with the XML (e.g. prod_par_majasnails' algae chains, stored relative to their parent segment)
const FIX_DISAGREEING = new Set((process.argv.find(a => a.startsWith('--fix-disagreeing=')) || '--fix-disagreeing=').slice(18).split(',').filter(Boolean));

const EPS = 1e-4;

// ---- quaternion / vector helpers ([x, y, z, w]) ----
const qMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
];
function qRotate(q, v) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x
  ];
}
function qNormalize(q) {
  const l = Math.hypot(...q) || 1;
  return q.map(v => v / l);
}
const isIdentityQ = q => Math.abs(Math.abs(q[3]) - 1) < 1e-6;
const round = v => (Math.abs(v) < 1e-9 ? 0 : Number(v.toPrecision(7)));

// ---- XML parsing ----
const attr = (s, name) => s.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];

/** @returns {Map<string, {name: string, parent: string|null, pos: number[], quat: number[], parts: string[]}>} */
function parseConnections(xml) {
  const conns = new Map();
  const re = /<connection\b([^>]*?)(\/>|>([\s\S]*?)<\/connection>)/g;
  for (const m of xml.matchAll(re)) {
    const head = m[1];
    const body = m[3] || '';
    const name = attr(head, 'name');
    if (!name) continue;
    // Only the connection's own direct offset, before child elements like <parts>, <animations>
    const preParts = body.split(/<parts\b|<animations\b/)[0] || '';
    const off = preParts.match(/<offset>([\s\S]*?)<\/offset>/)?.[1] || '';
    const p = off.match(/<position\b[^>]*>/)?.[0];
    const q = off.match(/<quaternion\b[^>]*>/)?.[0];
    const pos = p ? ['x', 'y', 'z'].map(k => parseFloat(attr(p, k)) || 0) : [0, 0, 0];
    const quat = q ? qNormalize(['qx', 'qy', 'qz', 'qw'].map(k => parseFloat(attr(q, k)) || 0)) : [0, 0, 0, 1];
    // Only the connection's own parts, not parts listed inside nested elements such as <wreck>
    const parts = [...body.matchAll(/<part\b[^>]*\bname="([^"]+)"/g)].map(x => x[1].toLowerCase());
    const sizeCenter = body.match(/<size>[\s\S]*?<center\b[^>]*>/)?.[0].match(/<center\b[^>]*>/)?.[0];
    const sizeMax = body.match(/<size>[\s\S]*?<max\b[^>]*>/)?.[0].match(/<max\b[^>]*>/)?.[0];
    const size = sizeCenter && sizeMax
      ? { center: ['x', 'y', 'z'].map(k => parseFloat(attr(sizeCenter, k)) || 0), max: ['x', 'y', 'z'].map(k => parseFloat(attr(sizeMax, k)) || 0) }
      : null;
    const rawCenter = body.match(/<size_raw>[\s\S]*?<center\b[^>]*>/)?.[0].match(/<center\b[^>]*>/)?.[0];
    const sizeRaw = rawCenter ? { center: ['x', 'y', 'z'].map(k => parseFloat(attr(rawCenter, k)) || 0) } : null;
    // A part's <pivot><offset>: its mesh is stored relative to the pivot, so the game draws it at
    // the connection's position plus the pivot (turned by the connection), e.g. the 304 m
    // anim_distortion of prod_ter_proteinpaste sits 214 m from its connection's origin
    const pivots = new Map();
    for (const pm of body.matchAll(/<part\b[^>]*\bname="([^"]+)"[^>]*>([\s\S]*?)<\/part>/g)) {
      const pv = pm[2].match(/<pivot>\s*<offset>([\s\S]*?)<\/offset>/)?.[1];
      const pp = pv?.match(/<position\b[^>]*>/)?.[0];
      if (pp) pivots.set(pm[1].toLowerCase(), ['x', 'y', 'z'].map(k => parseFloat(attr(pp, k)) || 0));
    }
    conns.set(name, { name, parent: attr(head, 'parent') || null, pos, quat, parts, size, sizeRaw, pivots });
  }
  return conns;
}

/** Composes a connection's transform down to component space through its parent chain. */
function worldTransform(conn, byPart, byName, seen = new Set()) {
  if (!conn.parent) return { pos: conn.pos, quat: conn.quat, unresolved: false };
  const parentConn = byPart.get(conn.parent.toLowerCase()) || byName.get(conn.parent);
  if (!parentConn || seen.has(parentConn)) return { pos: conn.pos, quat: conn.quat, unresolved: true };
  seen.add(conn);
  const pw = worldTransform(parentConn, byPart, byName, seen);
  return {
    pos: pw.pos.map((v, i) => v + qRotate(pw.quat, conn.pos)[i]),
    quat: qNormalize(qMul(pw.quat, conn.quat)),
    unresolved: pw.unresolved
  };
}

/** Part names that have a .dae mesh in the component's folder. */
function meshParts(folderAbs, files) {
  const names = new Set(files.map(f => f.replace(/-lod\d+\.dae$/i, '').toLowerCase()));
  try {
    for (const f of fs.readdirSync(folderAbs)) {
      if (/-lod\d+\.dae$/i.test(f)) names.add(f.replace(/-lod\d+\.dae$/i, '').toLowerCase());
    }
  } catch { /* folder missing: use the hash-table list */ }
  return names;
}

/** A pivot from another part of the component whose lod0 .xmf is byte-identical to this part's, or null. */
function borrowedPivot(folderAbs, partName, conns, meshSet) {
  const hash = (name) => {
    try { return crypto.createHash('sha1').update(fs.readFileSync(path.join(folderAbs, `${name}-lod0.xmf`))).digest('hex'); }
    catch { return null; }
  };
  const own = hash(partName);
  if (!own) return null;
  for (const c of conns.values()) {
    for (const [other, pv] of c.pivots || []) {
      if (other !== partName && meshSet.has(other) && hash(other) === own) return pv;
    }
  }
  return null;
}

/** Vertex bounds centre of a part's lowest-index .dae (with .min / .max), or null. */
function meshCenter(folderAbs, partName) {
  let file;
  try {
    file = fs.readdirSync(folderAbs)
      .filter(f => f.toLowerCase().startsWith(partName + '-lod') && f.toLowerCase().endsWith('.dae'))
      .sort()[0];
  } catch { return null; }
  if (!file) return null;
  const xml = fs.readFileSync(path.join(folderAbs, file), 'utf8');
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const [, id, body] of xml.matchAll(/<float_array id="([^"]+)"[^>]*>([^<]*)<\/float_array>/g)) {
    if (!/position/i.test(id)) continue;
    const v = body.trim().split(/\s+/).map(Number);
    for (let i = 0; i + 2 < v.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        if (v[i + a] < min[a]) min[a] = v[i + a];
        if (v[i + a] > max[a]) max[a] = v[i + a];
      }
    }
  }
  if (!Number.isFinite(min[0])) return null;
  const center = [0, 1, 2].map(a => (min[a] + max[a]) / 2);
  return Object.assign(center, { min, max, half: [0, 1, 2].map(a => (max[a] - min[a]) / 2) });
}

function toEntry(pos, quat) {
  const e = pos.map(round);
  if (!isIdentityQ(quat)) e.push(...quat.map(round));
  return e;
}

function sameEntry(a, b) {
  const pa = Array.isArray(a) ? a : [...(a.position || []), ...(a.quaternion || [])];
  const qa = pa.length >= 7 ? pa.slice(3, 7) : [0, 0, 0, 1];
  const qb = b.length >= 7 ? b.slice(3, 7) : [0, 0, 0, 1];
  const posOk = [0, 1, 2].every(i => Math.abs((pa[i] || 0) - b[i]) < 0.01);
  const dot = Math.abs(qa.reduce((s, v, i) => s + v * qb[i], 0));
  return posOk && dot > 0.9999;
}

// ---- main ----
const offsets = JSON.parse(fs.readFileSync(OFFSETS_PATH, 'utf8'));
const partMainOffsets = JSON.parse(fs.readFileSync(PART_MAIN_PATH, 'utf8'));
const table = JSON.parse(fs.readFileSync(HASH_TABLE_PATH, 'utf8'));

const generated = {};
// Drawn parts the XML places exactly at the group origin: they need no entry, so a table entry
// that moves them is compared too (e.g. dockingbay_arg_s_01's anim_floor, hand-lifted 15 m)
const atOrigin = {};
const partParents = {};
const report = { components: 0, noXml: [], unresolvedParents: [], rotatedPartMain: [], partMainMismatch: [], checkOk: 0, checkFail: [], checkReflected: [] };
// Parts whose XML <size> box is wrong, not their placement, so the mesh check skips them.
// The Paranid light cones: a 12-vertex billboard whose box has the mesh's exact size, but whose
// centre is 0.3 x the mesh centre (turned by the connection), 14 m from the mesh. In the viewer each
// cone fans out from its lamp on the hull at the XML connection position, so the placement stands.
const BOX_QUIRKS = new Set([
  'hab_par_m_01/fx_lightcone', 'hab_par_m_01/fx_lightcone01', 'hab_par_m_01/fx_lightcone002', 'hab_par_m_01/fx_lightcone003',
  'storage_par_s_container_01/fx_lightcone', 'storage_par_s_container_01/fx_lightcone01',
]);
const comparison = { agree: 0, disagree: [], missingInTable: 0, pivotFixes: [], missing: [], disagreeFixes: [] };

for (const bucket of Object.values(table)) {
  for (const entry of bucket) {
    const key = entry.key;
    let xmlPath = path.join(root, entry.folder_path.replace(/^\//, '').replace(/_data$/, '') + '.xml');
    if (!fs.existsSync(xmlPath)) {
      xmlPath = path.join(root, entry.folder_path.replace(/^\/assets1\//, 'assets/').replace(/_data$/, '') + '.xml');
    }
    if (!fs.existsSync(xmlPath)) { report.noXml.push(key); continue; }
    report.components++;

    const conns = parseConnections(fs.readFileSync(xmlPath, 'utf8'));
    const byPart = new Map();
    for (const c of conns.values()) for (const p of c.parts) if (!byPart.has(p)) byPart.set(p, c);

    // The loader shifts the whole mesh group by part-main-offsets.json (X mirrored)
    const pmConn = byPart.get('part_main');
    const pmTable = partMainOffsets[key];
    const groupShift = pmTable ? [-pmTable[0], pmTable[1], pmTable[2]] : [0, 0, 0];
    if (pmConn) {
      const pmWorld = worldTransform(pmConn, byPart, conns);
      if (!isIdentityQ(pmWorld.quat)) report.rotatedPartMain.push(key);
      const xmlShift = [-pmWorld.pos[0], pmWorld.pos[1], pmWorld.pos[2]];
      if (xmlShift.some((v, i) => Math.abs(v - groupShift[i]) > 0.01)) {
        report.partMainMismatch.push(`${key}: part-main-offsets ${JSON.stringify(pmTable || null)} vs XML ${JSON.stringify(pmWorld.pos.map(round))}`);
      }
    }

    const folderAbs = path.join(root, entry.folder_path);
    const parts = {};
    const meshSet = meshParts(folderAbs, entry.files);
    // Which drawn part hangs off which: a connection's parent="..." names a part (or a connection)
    // the game moves it with, e.g. the algae chains of prod_ter_proteinpaste (iklink). part_main
    // never moves, so parts hanging off it are left where they are.
    for (const partName of meshSet) {
      const conn = byPart.get(partName);
      if (!conn?.parent) continue;
      const pRef = conn.parent.toLowerCase();
      const parentPart = byPart.has(pRef) ? pRef : conns.get(conn.parent)?.parts.find(p => meshSet.has(p));
      if (!parentPart || parentPart === partName || parentPart === 'part_main' || !meshSet.has(parentPart)) continue;
      (partParents[key] ||= {})[partName] = parentPart;
    }
    for (const partName of meshSet) {
      const conn = byPart.get(partName);
      if (!conn) continue;
      // part_main is placed by the group shift (part-main-offsets.json); a pivot on it moves its
      // mesh from there, so it then gets an entry holding just the pivot (e.g. prod_tel_swampplants,
      // whose hull mesh sits 30 m above its connection)
      if (partName === 'part_main') {
        const pmPivot = conn.pivots?.get('part_main');
        if (!pmPivot) continue;
        pivotParts.add(`${key}/part_main`);
        const w = worldTransform(conn, byPart, conns);
        const d = qRotate(w.quat, pmPivot);
        parts.part_main = toEntry([-d[0], d[1], d[2]], [0, 0, 0, 1]);
        continue;
      }
      const w = worldTransform(conn, byPart, conns);
      if (w.unresolved) report.unresolvedParents.push(`${key}/${partName} (parent ${conn.parent})`);
      // The mesh's origin: the connection's position plus the part's pivot, if any
      // A part whose XML lost its pivot borrows it from a part of the same component built from the
      // byte-identical mesh: torus_maze's detail_s_wall_01_curve_01 shares its lod0 .xmf with
      // wall_element_01_curve_detail003, whose pivot (-286, 0, -235) puts it on its wall like the other
      // curve details; without it the detail floats 185 m off and 370 m off its own XML box.
      const pivot = conn.pivots?.get(partName) || borrowedPivot(folderAbs, partName, conns, meshSet);
      if (pivot) pivotParts.add(`${key}/${partName}`);
      const origin = pivot ? qRotate(w.quat, pivot).map((v, i) => v + w.pos[i]) : w.pos;
      const pos = [-origin[0], origin[1], origin[2]].map((v, i) => v - groupShift[i]);
      const quat = [w.quat[0], -w.quat[1], -w.quat[2], w.quat[3]];
      if (pos.every(v => Math.abs(v) < EPS) && isIdentityQ(quat)) {
        (atOrigin[key] ||= new Set()).add(partName);
        continue;
      }
      parts[partName] = toEntry(pos, quat);

      // Placed mesh centre must land where the XML puts the part's bounding-box centre
      // Parts the loader never draws (collision volumes, bounding boxes, triggers, damage areas, e.g.
      // the 49 collision boxes of landmarks_player_hq_01_research) are not checked
      const hidden = /collision|bbox|boundingbox|bounding_box|geometryinvisible|damagearea|triggerpart/.test(partName);
      if (CHECK && !offsets[key] && conn.size && !hidden && !BOX_QUIRKS.has(`${key}/${partName}`)) {
        const c = meshCenter(folderAbs, partName);
        if (c) {
          const placed = qRotate(quat, c).map((v, i) => v + pos[i] + groupShift[i]);
          // The XML box centre is already in component axes (turned by the connection's own and
          // its parents' rotations), measured from the part's placed position: no rotation applies.
          // <size_raw> is the mesh's own box; <size> may be padded, so size_raw is used when present.
          // Newer exports (e.g. dockarea_par_l_expeditionary_01, the Split storages and habitats)
          // give the centre in the part's own axes instead, so it is also turned by the connection;
          // the part passes if its mesh lands on the box in either frame.
          const xmlCenter = (conn.sizeRaw || conn.size).center;
          const err = Math.min(...[xmlCenter, qRotate(w.quat, xmlCenter)].map(c0 => {
            const xmlWorld = c0.map((v, i) => v + w.pos[i]);
            const expected = [-xmlWorld[0], xmlWorld[1], xmlWorld[2]];
            return Math.hypot(...placed.map((v, i) => v - expected[i]));
          }));
          // Many XML boxes are larger than the mesh on some sides (an animated part's box covers its
          // travel; the Split storage details' boxes reach past their lod0 mesh): the part also
          // passes if its placed mesh lies inside the box.
          const corners = [];
          for (const x of [c.min[0], c.max[0]]) for (const y of [c.min[1], c.max[1]]) for (const z of [c.min[2], c.max[2]]) {
            corners.push(qRotate(quat, [x, y, z]).map((v, i) => v + pos[i] + groupShift[i]));
          }
          const turned = [0, 1, 2].map(a => {
            let m = 0;
            for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
              m = Math.max(m, Math.abs(qRotate(w.quat, [sx * conn.size.max[0], sy * conn.size.max[1], sz * conn.size.max[2]])[a]));
            }
            return m;
          });
          const inside = [[xmlCenter, conn.size.max], [xmlCenter, turned], [qRotate(w.quat, xmlCenter), turned]].some(([c0, ext]) => {
            const mid = c0.map((v, i) => v + w.pos[i]);
            const box = [-mid[0], mid[1], mid[2]];
            return corners.every(p => p.every((v, a) => Math.abs(v - box[a]) <= ext[a] + 1));
          });
          const tol = Math.max(1, Math.max(...conn.size.max) * 0.02);
          // A mesh converted reflected about its origin (landmarks_kha_hive_02's wire lights): its box
          // centre, in game axes, is the XML box centre negated on every axis, at the same size. No
          // turn can undo that; the entry needs "scale": [-1, -1, -1] (object form).
          const meshGame = [-c[0], c[1], c[2]];
          const reflected = Math.hypot(...meshGame.map((v, i) => v + xmlCenter[i])) <= tol &&
            Math.hypot(...meshGame.map((v, i) => v - xmlCenter[i])) > tol &&
            c.half.every((h, a) => Math.abs(h - conn.size.max[a]) <= Math.max(1, h * 0.02));
          if (err <= tol || inside) report.checkOk++;
          else if (reflected) report.checkReflected.push(`${key}/${partName}`);
          else report.checkFail.push(`${key}/${partName}: off by ${err.toFixed(1)} m (part size ${Math.max(...conn.size.max).toFixed(0)} m)`);
        }
      }
    }
    if (Object.keys(parts).length) generated[key] = parts;
  }
}

// Compare with the hand-maintained components
for (const [key, parts] of Object.entries(generated)) {
  if (!offsets[key]) continue;
  for (const [partName, gen] of Object.entries(parts)) {
    const existing = offsets[key][partName];
    if (!existing) {
      comparison.missingInTable++;
      // A pivot part the table has no entry for (e.g. a part_main with a pivot) is added too
      if (pivotParts.has(`${key}/${partName}`) && !KEEP.has(`${key}/${partName}`)) comparison.pivotFixes.push([key, partName, gen]);
      else if (!KEEP.has(`${key}/${partName}`)) comparison.missing.push([key, partName, gen]);
      continue;
    }
    if (sameEntry(existing, gen)) comparison.agree++;
    else {
      comparison.disagree.push(`${key}/${partName}: table ${JSON.stringify(existing)} vs generated ${JSON.stringify(gen)}`);
      if (FIX_DISAGREEING.has(key) && !KEEP.has(`${key}/${partName}`)) comparison.disagreeFixes.push([key, partName, gen]);
      if (pivotParts.has(`${key}/${partName}`) && !KEEP.has(`${key}/${partName}`)) comparison.pivotFixes.push([key, partName, gen]);
    }
  }
}
for (const [key, parts] of Object.entries(atOrigin)) {
  if (!offsets[key]) continue;
  for (const partName of parts) {
    const existing = offsets[key][partName];
    if (!existing) continue;
    if (sameEntry(existing, [0, 0, 0])) { comparison.agree++; continue; }
    comparison.disagree.push(`${key}/${partName}: table ${JSON.stringify(existing)} vs generated origin (no entry)`);
    // null: the fix removes the entry
    if (FIX_DISAGREEING.has(key) && !KEEP.has(`${key}/${partName}`)) comparison.disagreeFixes.push([key, partName, null]);
  }
}

const newKeys = Object.keys(generated).filter(k => !offsets[k]).sort();
const newParts = newKeys.reduce((n, k) => n + Object.keys(generated[k]).length, 0);

console.log(`Components scanned: ${report.components} (no XML: ${report.noXml.length})`);
console.log(`Components with offset parts: ${Object.keys(generated).length}`);
console.log(`Existing table: ${comparison.agree} parts agree, ${comparison.disagree.length} differ, ${comparison.missingInTable} generated parts not in existing components (left unchanged)`);
if (VERBOSE) comparison.disagree.forEach(l => console.log(`  ~ ${l}`));
console.log(`New components: ${newKeys.length} (${newParts} parts)`);
if (CHECK) {
  console.log(`Mesh check: ${report.checkOk} parts land on their XML bounds, ${report.checkFail.length} do not`);
  report.checkFail.slice(0, VERBOSE ? Infinity : 25).forEach(l => console.log(`  x ${l}`));
  if (report.checkReflected.length) {
    console.log(`Meshes converted reflected (give their entry "scale": [-1, -1, -1]): ${report.checkReflected.length}`);
    report.checkReflected.forEach(l => console.log(`  r ${l}`));
  }
}
if (report.unresolvedParents.length) {
  console.log(`Unresolved parents (${report.unresolvedParents.length}), placed by their own offset only:`);
  report.unresolvedParents.slice(0, 20).forEach(l => console.log(`  ? ${l}`));
}
if (report.rotatedPartMain.length) console.log(`part_main is rotated (group shift ignores rotation): ${report.rotatedPartMain.join(', ')}`);
if (report.partMainMismatch.length) {
  console.log(`part-main-offsets.json disagrees with XML (${report.partMainMismatch.length}); offsets are relative to the table value the loader uses:`);
  report.partMainMismatch.slice(0, 20).forEach(l => console.log(`  ! ${l}`));
}

console.log(`Existing parts with a <pivot> that disagree: ${comparison.pivotFixes.length}${KEEP.size ? ` (${KEEP.size} kept by --keep)` : ''}`);
if (VERBOSE || FIX_PIVOTS) comparison.pivotFixes.forEach(([k, p]) => console.log(`  p ${k}/${p}`));
console.log(`Existing components' parts placed off their origin in the XML but missing from the table: ${comparison.missing.length}`);
if (VERBOSE || ADD_MISSING) comparison.missing.forEach(([k, p, g]) => console.log(`  m ${k}/${p} ${JSON.stringify(g)}`));
for (const k of REGENERATE) {
  const old = offsets[k] || {};
  const gen = generated[k] || {};
  const changed = [...new Set([...Object.keys(old), ...Object.keys(gen)])].filter(p => !(old[p] && gen[p] && sameEntry(old[p], gen[p])));
  console.log(`Regenerate ${k}: ${Object.keys(old).length} entries -> ${Object.keys(gen).length}; ${changed.length} differ${changed.length ? ` (${changed.slice(0, 12).join(', ')}${changed.length > 12 ? ', ...' : ''})` : ''}`);
}
if (FIX_DISAGREEING.size) comparison.disagreeFixes.forEach(([k, p]) => console.log(`  f ${k}/${p}`));
if (WRITE || FIX_PIVOTS || ADD_MISSING || REGENERATE.size || FIX_DISAGREEING.size) {
  const merged = { ...offsets };
  for (const [k, p, gen] of comparison.disagreeFixes) {
    merged[k] = { ...merged[k], [p]: gen };
    if (gen === null) delete merged[k][p];
  }
  if (WRITE) for (const k of newKeys) merged[k] = generated[k];
  if (FIX_PIVOTS) for (const [k, p, gen] of comparison.pivotFixes) merged[k] = { ...merged[k], [p]: gen };
  if (ADD_MISSING) for (const [k, p, gen] of comparison.missing) merged[k] = { ...merged[k], [p]: gen };
  for (const k of REGENERATE) {
    if (generated[k]) merged[k] = generated[k];
    else delete merged[k];
  }
  // A rewritten entry keeps the "scale" of the entry it replaces (a reflected mesh stays reflected)
  for (const [k, parts] of Object.entries(offsets)) {
    for (const [p, old] of Object.entries(parts)) {
      const now = merged[k]?.[p];
      if (!old?.scale || !Array.isArray(now)) continue;
      merged[k] = { ...merged[k], [p]: { position: now.slice(0, 3), ...(now.length >= 7 ? { quaternion: now.slice(3, 7) } : {}), scale: old.scale } };
    }
  }
  fs.writeFileSync(OFFSETS_PATH, JSON.stringify(merged, null, 2) + '\n');
  if (WRITE) console.log(`Wrote ${newKeys.length} new components to ${path.relative(root, OFFSETS_PATH)}`);
  if (FIX_PIVOTS) console.log(`Rewrote ${comparison.pivotFixes.length} existing pivot parts in ${path.relative(root, OFFSETS_PATH)}`);
  if (ADD_MISSING) console.log(`Added ${comparison.missing.length} missing parts to ${path.relative(root, OFFSETS_PATH)}`);
  if (FIX_DISAGREEING.size) console.log(`Rewrote ${comparison.disagreeFixes.length} disagreeing parts in ${path.relative(root, OFFSETS_PATH)}`);
}
const parentLinks = Object.values(partParents).reduce((n, m) => n + Object.keys(m).length, 0);
console.log(`Part parents: ${parentLinks} parts in ${Object.keys(partParents).length} components hang off another drawn part`);
if (WRITE || FIX_PIVOTS || ADD_MISSING || PARENTS) {
  const sorted = Object.fromEntries(Object.keys(partParents).sort().map(k => [k, Object.fromEntries(Object.keys(partParents[k]).sort().map(p => [p, partParents[k][p]]))]));
  fs.writeFileSync(PARENTS_PATH, JSON.stringify(sorted, null, 1) + '\n');
  console.log(`Wrote ${path.relative(root, PARENTS_PATH)}`);
}
if (!(WRITE || FIX_PIVOTS || ADD_MISSING || PARENTS)) {
  console.log('Report only; run with --write to add the new components.');
}
