/** Add Structures joins the modules with new crosses where they stand: none is moved or turned. Cross Spine moves only those off its line. */
import assert from 'node:assert';
import * as THREE from 'three';
import { straightPieces, placeCrossSpine, placeJoiningCrosses } from '../packages/domain/src/services/joining-crosses.js';

const K = ['x', 'y', 'z'], v3 = (x, y, z) => ({ x, y, z });
const cube = (p, h = 300, more = {}) => ({
  key: p, box: { min: v3(p.x - h, p.y - h, p.z - h), max: v3(p.x + h, p.y + h, p.z + h) },
  snaps: K.flatMap(k => [-1, 1].map(s => ({ position: { ...p, [k]: p[k] + h * s }, normal: { ...v3(0, 0, 0), [k]: s } }))), ...more
});
const ROOM = { min: v3(-8000, -8000, -8000), max: v3(8000, 8000, 8000) };
const same = (a, b, off = 10) => K.every(k => Math.abs(a[k] - b[k]) < off);
const over = (a, b, slack) => K.every(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > slack);
// (crosses of a fitted arm, step: each up to that much off the next; exact at the module as any)
// (and flush: a cross against the hull of a module that has no room for one at its connection points)
const against = (a, b) => K.some(k => (Math.abs(a.box.max[k] - b.box.min[k]) < 10 || Math.abs(b.box.max[k] - a.box.min[k]) < 10) && K.every(q => q === k || Math.min(a.box.max[q], b.box.max[q]) - Math.max(a.box.min[q], b.box.min[q]) > 50));
const meet = (a, b) => (a.flush && b.step === undefined && against(a, b)) || (b.flush && a.step === undefined && against(a, b)) || a.snaps.some(s => b.snaps.some(t => same(s.position, t.position, a.step !== undefined && b.step !== undefined ? 10 + Math.max(a.step, b.step) : 10) && K.reduce((n, k) => n + s.normal[k] * t.normal[k], 0) < -0.9));
/** The things joined to each other, as a number for each. */
const groups = (all) => {
  const g = all.map(() => -1);
  all.forEach((_, i) => { if (g[i] >= 0) return; g[i] = i; for (const a of (function* () { const q = [i]; for (const x of q) { yield x; all.forEach((m, j) => { if (g[j] < 0 && meet(all[x], m)) { g[j] = i; q.push(j); } }); } })()) void a; });
  return g;
};
/** No cross hangs loose: each has two connections or more, and each chain joins modules that were separate. */
function attached(mods, crosses, what, before = mods) {
  // (before: as they were joined before any was moved, which can also bring two moved ones together)
  const was = groups(before), chain = groups(crosses);
  crosses.forEach((c, i) => {
    assert.ok([...mods, ...crosses].filter(m => m !== c && meet(c, m)).length >= 2, `${what}: every cross goes on at two sides`);
    const ends = new Set(mods.flatMap((m, j) => (crosses.some((d, k) => chain[k] === chain[i] && meet(d, m)) ? [was[j]] : [])));
    assert.ok(ends.size >= 2, `${what}: every chain joins two separate parts`);
  });
  return new Set(groups([...mods, ...crosses]).slice(0, mods.length)).size;
}
/** The modules where a spine moves them; none of them into another by that, or farther than a cross and a half. */
function standing(mods, r, what) {
  const by = new Map((r.moves || []).map(q => [q.i, q.by])), add = (p, d) => v3(p.x + d.x, p.y + d.y, p.z + d.z);
  const now = mods.map((m, i) => { const d = by.get(i), box = (b) => ({ min: add(b.min, d), max: add(b.max, d) }); return d ? { ...m, box: box(m.box), lanes: (m.lanes || []).map(box), snaps: m.snaps.map(s => ({ ...s, position: add(s.position, d) })) } : m; });
  for (const i of by.keys()) {
    assert.ok(K.every(k => Math.abs(by.get(i)[k]) <= 600.01), `${what}: moved no farther than it must be`);
    now.forEach((o, j) => { if (j !== i) assert.ok(!over(now[i].box, o.box, 9) || over(mods[i].box, mods[j].box, 9), `${what}: moved clear of the others`); });
  }
  return now;
}
/** Clear of all, in the room, attached; and how many separate parts are left. */
function check(given, r, what, left) {
  const before = JSON.stringify(given), mods = standing(given, r, what), on = (p) => K.every(k => Math.abs((p[k] - r.places[0][k]) / 400 - Math.round((p[k] - r.places[0][k]) / 400)) < 1e-6);
  const C = r.places.map(p => cube(p, 200, { step: on(p) ? 0 : r.shift || 0, flush: r.hull > 0 }));
  C.forEach((c, i) => {
    for (const m of mods) { assert.ok(!over(c.box, m.box, 9), `${what}: clear of the modules`); for (const l of m.lanes || []) assert.ok(!over(c.box, l, 0.5), `${what}: out of the lanes`); }
    for (const d of C.slice(i + 1)) assert.ok(!over(c.box, d.box, 1 + Math.max(c.step, d.step)), `${what}: clear of each other`);
    assert.ok(K.every(k => c.box.min[k] >= ROOM.min[k] - 1 && c.box.max[k] <= ROOM.max[k] + 1), `${what}: in the plot`);
  });
  assert.strictEqual(attached(mods, C, what, given), r.left, `${what}: the parts left`);
  if (left !== undefined) assert.strictEqual(r.left, left, what);
  assert.strictEqual(JSON.stringify(given), before);
}
{
  const row = [cube(v3(0, 0, 0)), cube(v3(1400, 0, 0))], r = placeJoiningCrosses(row, ROOM);
  assert.deepStrictEqual(r.places.map(p => [p.x, p.y, p.z]).sort((a, b) => a[0] - b[0]), [[500, 0, 0], [900, 0, 0]], 'the shortest chain');
  check(row, r, 'two', 1);
  const joined = placeJoiningCrosses([cube(v3(0, 0, 0)), cube(v3(600, 0, 0))], ROOM);
  assert.deepStrictEqual(joined, { places: [], parts: 1, left: 1 }, 'joined already: nothing to add');
  for (const none of [[], [cube(v3(0, 0, 0))]]) assert.strictEqual(placeJoiningCrosses(none, ROOM).places.length, 0);
  // Off every grid of the other's: no chain could end at both, so there is none
  const odd = [cube(v3(0, 0, 0)), cube(v3(1430, 70, 110))], no = placeJoiningCrosses(odd, ROOM);
  assert.deepStrictEqual(no, { places: [], parts: 2, left: 2 }, 'nothing that ends short of a module');
  // Two pairs, each on a grid of its own: each joined on its own
  const pairs = [...row, cube(v3(130, 3070, 50)), cube(v3(1530, 3070, 50))];
  const two = placeJoiningCrosses(pairs, ROOM); check(pairs, two, 'two grids', 2); assert.strictEqual(two.places.length, 4);
  // One without connection points is joined to nothing
  const bare = [...row, { key: 'bare', box: { min: v3(-300, 1700, -300), max: v3(300, 2300, 300) }, snaps: [] }];
  check(bare, placeJoiningCrosses(bare, ROOM), 'no connection points', 2);
  // A wall and a lane between them: the chain goes round
  const wall = { key: 'wall', box: { min: v3(1200, -900, -900), max: v3(1600, 900, 900) }, snaps: [] };
  const three = [cube(v3(0, 0, 0)), wall, cube(v3(3000, 0, 0), 300, { lanes: [{ min: v3(1900, 300, -900), max: v3(3700, 6000, 900) }] })];
  check(three, placeJoiningCrosses(three, ROOM), 'a wall', 2);
  // Shut in: no way to it
  const shut = [cube(v3(0, 0, 0)), cube(v3(3000, 0, 0), 300, { lanes: [{ min: v3(1500, -1500, -1500), max: v3(4500, 1500, 1500) }] })];
  assert.deepStrictEqual(placeJoiningCrosses(shut, ROOM), { places: [], parts: 2, left: 2 });
  // ... which does not keep others from being joined
  const beside = [...shut, cube(v3(0, 4000, 0)), cube(v3(1400, 4000, 0))];
  check(beside, placeJoiningCrosses(beside, ROOM), 'one shut in', 2);
  // A connection point that faces into its own module gets no cross in there
  const inward = [cube(v3(0, 0, 0)), cube(v3(2000, 0, 0))];
  for (const m of inward) for (const s of m.snaps) for (const k of K) s.normal[k] = -s.normal[k] || 0;
  assert.strictEqual(placeJoiningCrosses(inward, ROOM).places.length, 0);
  const many = [], mixed = [];
  for (let i = 0; i < 40; i++) {
    many.push(cube(v3((i * 7 % 9 - 4) * 1600, (i * 5 % 7 - 3) * 2000, (i % 5 - 2) * 2400)));
    const d = i % 4 * 70; mixed.push(cube(v3((i * 7 % 9 - 4) * 1600 + d, (i * 5 % 7 - 3) * 2000 + d, (i % 5 - 2) * 2400)));
  }
  check(many, placeJoiningCrosses(many, ROOM), 'forty', 1);
  const mix = placeJoiningCrosses(mixed, ROOM); check(mixed, mix, 'forty on four grids'); assert.ok(mix.left < mix.parts);
}
{
  // The spine: at the middle, unbroken, all else hanging on it; and no module moved
  const spined = (mods, what, left) => {
    const r = placeCrossSpine(mods, ROOM), S = [...r.places.slice(0, r.spine), ...r.used.map(i => mods[i].key)].sort((a, b) => a.y - b.y);
    check(mods, r, what, left);
    assert.ok(S.length && S.every((p, i) => p.x === S[0].x && p.z === S[0].z && p.y === S[0].y + 400 * i), `${what}: one unbroken column`);
    return { r, S };
  };
  const ring = [];
  for (let i = 0; i < 12; i++) { const a = i % 4; ring.push(cube(v3([1600, 0, -1600, 0][a], i * 400 - 2200, [0, 1600, 0, -1600][a]), 200)); }
  const { r, S } = spined(ring, 'round the middle', 1);
  assert.deepStrictEqual([S[0].x, S[0].z, S.length, r.attached], [0, 0, 12, 12], 'at the bounding centre, as high as the modules, each with an arm');
  // Arms go sideways: each on the level of its module, straight out, with none above another but the spine's
  const climbs = (q, by = 1) => { const o = q.places.slice(q.spine); return o.filter(p => o.some(t => Math.abs(t.y - p.y - 400) < by && Math.abs(t.x - p.x) < by && Math.abs(t.z - p.z) < by)).length; };
  assert.ok(climbs(r) === 0 && r.places.every(p => p.x === 0 || p.z === 0), 'straight arms');
  // ... and from the closest arm: one behind another on its level takes the few crosses from there
  const behind = [...ring, cube(v3(3200, -2200, 0), 200), cube(v3(-3200, -2200, 0), 200)], bh = placeCrossSpine(behind, ROOM);
  check(behind, bh, 'one behind another', 1); assert.ok(bh.places.length - r.places.length <= 16 && climbs(bh) <= 2, `${bh.places.length - r.places.length} more, ${climbs(bh)} up`);
  // ... also up or down, where that is much shorter: one right below the end of an arm takes one cross from there, not three from the spine
  const under = [...ring, { key: 'under', box: { min: v3(1000, 0, -200), max: v3(1400, 400, 200) }, snaps: [{ position: v3(1200, 400, 0), normal: v3(0, 1, 0) }] }], un = placeCrossSpine(under, ROOM);
  check(under, un, 'one under an arm', 1); assert.strictEqual(un.places.length, r.places.length + 1, 'one cross, from right above');
  // One off the line and higher: sideways first, up at the module's end
  const higher = [...ring, cube(v3(5130, 3270, 90), 200)], hi = placeCrossSpine(higher, ROOM); check(higher, hi, 'one higher up', 1);
  const last = hi.places.slice(-8), rises = last.map((p, i) => i && Math.abs(p.y - last[i - 1].y) > 200).filter(Boolean).length;
  assert.ok(hi.squared === 1 && hi.fitted === 0 && rises <= 3, `${rises} up`);
  // A module in the middle: beside it, whole
  const filled = [...ring, cube(v3(0, 200, 0), 200)], b = spined(filled, 'the middle taken', 1);
  assert.strictEqual(Math.hypot(b.S[0].x, b.S[0].z), 400, 'the nearest clear column'); assert.ok(b.S.length >= 11);
  // The station's own crosses in line with the middle are part of the spine, and others draw it to them
  const own = (p) => cube(p, 200, { structure: true });
  const partly = [...ring, own(v3(0, -600, 0)), own(v3(0, -200, 0)), own(v3(0, 1000, 0))], c = spined(partly, 'crosses of its own', 1);
  assert.deepStrictEqual([c.r.used.slice().sort(), c.r.spine, c.S.length, c.S[0].x, c.S[0].z], [[12, 13, 14], 9, 12, 0, 0], 'built through them');
  const aside = [...ring, ...[-1000, -600, -200, 200].map(y => own(v3(400, y, 0)))], d = spined(aside, 'crosses beside the middle', 1);
  assert.deepStrictEqual([d.r.used.length, d.S[0].x, d.S[0].z], [4, 400, 0]);
  const notStructure = [...ring, cube(v3(0, -600, 0), 200)];
  assert.strictEqual(placeCrossSpine(notStructure, ROOM).used.length, 0, 'only structure modules');
  // One with its connection points below, close above another, that is 74 m in the one over it already: moved
  // aside to meet a cross there, though the grid is 5 m higher; not where that is more than a few metres
  const boxed = (up) => {
    const at = (y, h, snaps) => ({ key: y, box: { min: v3(2950, y, 216), max: v3(3450, y + h, 996) }, snaps: snaps.map(([sy, z, n]) => ({ position: v3(3200, sy, z), normal: v3(0, n, 0) })) }), y = 2400 - up;
    const mods = [...ring, at(y, 500, [[y, 406, -1], [y, 806, -1]]), at(y + 426, 574, [[y + 1000, 606, 1]]), at(y - 628, 600, [[y - 628, 606, -1]])], q = placeCrossSpine(mods, ROOM);
    const by = q.moves.find(m => m.i === 12)?.by;
    return { by, met: !!by && mods[12].snaps.some(s => q.places.some(c => same(c, v3(s.position.x + by.x, s.position.y + by.y - 200, s.position.z + by.z), 1))) };
  };
  const tight = boxed(5);
  assert.ok(tight.met && Math.abs(tight.by.y - 5) < 0.01, 'at a connection point, 5 m deeper'); assert.ok(!(boxed(15).by?.y > 10), 'not 15 m');
  // A pier a little over the spine goes down to it, though its lane then reaches a little into a module beside it
  const pier = (up, top, more = {}) => {
    const y = 2400 + up;
    const mods = [...ring, { key: 'pier', box: { min: v3(-200, y, -1500), max: v3(200, y + 800, 1500) }, snaps: [{ position: v3(0, y, 0), normal: v3(0, -1, 0) }], lanes: [{ min: v3(-2000, y + 793, -2000), max: v3(2000, 7000, 2000) }], ...more },
      { key: 'beside', box: { min: v3(900, top - 600, 900), max: v3(1500, top, 1500) }, snaps: [{ position: v3(1200, top - 600, 1200), normal: v3(0, -1, 0) }] }], q = placeCrossSpine(mods, ROOM), by = q.moves.find(m => m.i === 12)?.by || v3(0, 0, 0);
    return { by, met: q.places.some(c => same(c, v3(by.x, y - 200 + by.y, by.z), 1)) };
  };
  for (const [up, top] of [[22, 3150], [22, 3196], [22, 3214], [18, 3205]]) { const q = pier(up, top); assert.ok(q.met && q.by.y < 0, `on the spine from ${up} m, beside one ${top} high`); }
  assert.strictEqual(pier(22, 3214, { fixed: true }).by.y, 0, 'not one held by Layers');
  // One to go through: its column, wherever it is, and also between modules that shut it in
  const lone = [...ring, own(v3(-2800, 600, 1200))], g = placeCrossSpine(lone, ROOM, undefined, 12);
  check(lone, g, 'through the one', 1);
  assert.ok(g.used.includes(12) && g.places.slice(0, g.spine).every(p => p.x === -2800 && p.z === 1200) && g.spine >= 9, 'the spine is in its column');
  const pressed = [...ring, own(v3(-2800, 600, 1200)), cube(v3(-2800, 1000, 1200), 200, { snaps: [] }), cube(v3(-2800, 200, 1200), 200, { snaps: [] })];
  const h = placeCrossSpine(pressed, ROOM, undefined, 12); assert.strictEqual(h.hull, 2); check(pressed, h, 'shut in above and below', 1); assert.deepStrictEqual([h.used, h.spine], [[12], 0]);
  // (on a grid with nothing else: all are moved to its arms)
  const alone = [...ring, own(v3(-2670, 530, 1290))]; const al = placeCrossSpine(alone, ROOM, undefined, 12);
  check(alone, al, 'the one on a grid of its own', 1); assert.ok(al.used.includes(12) && al.places.slice(0, al.spine).every(p => p.x === -2670 && p.z === 1290));
  // What does not line up with the one spine is moved to a square arm: every cross exactly on the one grid
  const square = (q) => q.places.every(p => K.every(k => Math.abs((p[k] - q.places[0][k]) / 400 - Math.round((p[k] - q.places[0][k]) / 400)) < 1e-6));
  const offLine = [...ring, ...[0, 1, 2].map(i => cube(v3(3130, i * 1200 - 1200, 50), 200))], f = placeCrossSpine(offLine, ROOM);
  check(offLine, f, 'some out of line', 1);
  assert.deepStrictEqual([f.attached, f.squared, f.fitted, f.shift], [15, 3, 0, 0]); assert.ok(square(f));
  assert.deepStrictEqual(f.moves.map(q => q.i).sort(), [12, 13, 14], 'only those are moved');
  assert.ok(f.moves.every(q => K.every(k => Math.abs(q.by[k]) <= 200)), 'no farther than half a cross');
  // ... one that is to stay is not: a stepped arm, exact at the module, small steps between crosses
  const staying = offLine.map((m, i) => (i === 13 ? { ...m, fixed: true } : m)), st = placeCrossSpine(staying, ROOM);
  check(staying, st, 'one that stays', 1); assert.deepStrictEqual([st.squared, st.fitted, st.moves.some(q => q.i === 13)], [2, 1, false]);
  assert.ok(st.shift > 0 && st.shift <= 100, `steps of ${st.shift} m`);
  // Two that are joined to each other are moved as one
  const pair = [...ring, cube(v3(3130, 200, 50), 200), cube(v3(3530, 200, 50), 200)], pr = placeCrossSpine(pair, ROOM);
  check(pair, pr, 'a pair off the line', 1); assert.ok(square(pr) && pr.moves.length === 2); assert.deepStrictEqual(pr.moves[0].by, pr.moves[1].by);
  assert.ok(f.places.slice(0, f.spine).every(p => p.x === f.places[0].x && p.z === f.places[0].z), 'the column stays straight');
  // Many, each with its own offset, and one between them without connection points
  const strewn = [];
  for (let i = 0; i < 30; i++) strewn.push(cube(v3((i * 7 % 9 - 4) * 1600 + i * 37 % 390, (i * 5 % 7 - 3) * 1900 + i * 53 % 390, (i % 5 - 2) * 2400 + i * 71 % 390)));
  strewn[7].snaps = []; const all = placeCrossSpine(strewn, ROOM);
  check(strewn, all, 'each on a grid of its own', 1); assert.deepStrictEqual([all.attached, all.hull, all.fitted], [30, 1, 0]); assert.ok(square(all));
  // Arms go on from the closest arm: a far row off the grid takes one arm out to it, not one each
  const farRow = [...ring, ...[0, 1, 2, 3].flatMap(i => [-1, 1].map(s => cube(v3(s * (5130 + i * 90), 90, s * (i * 900 - 1300)), 200)))], fr = placeCrossSpine(farRow, ROOM);
  check(farRow, fr, 'a far row', 1); const extra = fr.places.length - placeCrossSpine(ring, ROOM).places.length; assert.ok(extra < 8 * 9, `${extra} more crosses for eight, each thirteen from the ring`);
  // One in a lane all round it cannot be reached: it is counted as left
  const walled = [...ring, cube(v3(5030, 40, 70), 200, { lanes: [{ min: v3(4000, -1500, -1500), max: v3(6500, 1500, 1500) }] })];
  check(walled, placeCrossSpine(walled, ROOM), 'one that is shut in', 2);
  // All in one piece already: the spine is built all the same, to modules
  const row = Array.from({ length: 5 }, (_, i) => cube(v3(i * 400 - 800, 0, 0), 200)), one = placeCrossSpine(row, ROOM);
  assert.ok(one.spine >= 1 && one.attached >= 2 && one.parts === 1);
  // Modules a few metres off each other still share the spine
  const drift = ring.map((m, i) => cube(v3((m.box.min.x + m.box.max.x) / 2 + i % 3 * 3, (m.box.min.y + m.box.max.y) / 2 + i % 2 * 4, (m.box.min.z + m.box.max.z) / 2), 200));
  assert.strictEqual(placeCrossSpine(drift, ROOM).attached, 12);
  // Two groups on grids of their own: the spine is on the bigger one's, and the other is moved to it
  const groups2 = [...row, cube(v3(130, 2070, 50), 200)], main = placeCrossSpine(groups2, ROOM);
  assert.ok(main.spine >= 1 && main.attached >= 2); assert.deepStrictEqual([main.parts, main.left, main.squared, main.fitted], [2, 1, 1, 0]);
  // Terran's cross is 800 m wide
  const wide = placeCrossSpine(ring, ROOM, { x: 800, y: 400, z: 800 });
  assert.ok(wide.places.every((p, i) => wide.places.every((q, j) => i === j || Math.abs(p.x - q.x) >= 799 || Math.abs(p.z - q.z) >= 799 || Math.abs(p.y - q.y) >= 399)));
  assert.strictEqual(placeCrossSpine([cube(v3(0, 0, 0))], ROOM).places.length, 0, 'one module: nothing to attach');
}
console.log('  ✓ a spine through the middle, with an arm to every module');
console.log('  ✓ crosses join the parts by short chains, clear of modules, lanes and the plot\'s edge');

// A long arm to one that is to stay, off the line: straight but for a few crosses at its end
{
  const mods = [cube(v3(0, -1000, 0)), cube(v3(0, 1000, 0)), cube(v3(1100, 0, 0)), cube(v3(-6900, 130, 170), 300, { fixed: true })], r = placeCrossSpine(mods, ROOM);
  check(mods, r, 'a long stepped arm', 1); assert.strictEqual(r.fitted, 1); assert.ok(r.shift > 0 && r.shift <= 100);
  const arm = r.places.filter(p => p.x < -600), stepped = arm.filter(p => Math.abs(p.z) > 1);
  assert.ok(arm.length >= 12 && stepped.length > 0 && stepped.length <= 4, `${stepped.length} of ${arm.length} crosses off the line`);
  assert.ok(stepped.every(p => arm.every(q => stepped.includes(q) || q.x > p.x)), 'those at the module');
  const built = straightPieces(r.places, standing(mods, r, 'a long stepped arm')).filter(p => p.x < -600);
  assert.ok(built.filter(p => p.along).reduce((n, p) => n + p.length, 0) >= 400 * (arm.length - 6), 'the rest is straight pieces');
}
// --- Two crosses in line that hold nothing but the next: one 800 m piece, and for the odd one a 400 m one ---
{
  const line = (n, k, from = 0) => Array.from({ length: n }, (_, i) => ({ ...v3(0, 0, 0), [k]: from + i * 400 }));
  // (ends: a module at each end of the run)
  const ends = (n, k, more) => [-1, 1].map(s => cube({ ...v3(0, 0, 0), [k]: s < 0 ? -500 : (n - 1) * 400 + 500 }, 300, more));
  const say = (l) => l.map(p => `${p.along ? p.along + p.length : '+'} ${p.x},${p.y},${p.z}`).sort().join(' | ');
  for (const k of K) {
    const at = (n) => K.map(q => (q === k ? n : 0)).join();
    assert.strictEqual(say(straightPieces(line(4, k), ends(4, k))), [`+ ${at(0)}`, `+ ${at(1200)}`, `${k}800 ${at(600)}`].sort().join(' | '), `${k}: those at the modules stay crosses`);
    assert.strictEqual(say(straightPieces(line(4, k), ends(4, k, { structure: true }))), [`${k}800 ${at(200)}`, `${k}800 ${at(1000)}`].sort().join(' | '), `${k}: but not at the station's own structures`);
    assert.deepStrictEqual(straightPieces(line(5, k), ends(5, k)).filter(p => p.along).map(p => p.length).sort(), [400, 800], `${k}: the odd one is a short piece`);
  }
  const arm = [...line(6, 'x'), v3(800, 400, 0)], T = straightPieces(arm, [...ends(6, 'x'), cube(v3(800, 900, 0))]);
  assert.ok(T.some(p => !p.along && p.x === 800 && p.y === 0) && T.filter(p => p.along).map(p => p.length).sort().join() === '400,800', 'a junction stays a cross');
  assert.ok(straightPieces([v3(0, 0, 0), v3(400, 0, 0), v3(800, 60, 0), v3(1200, 120, 0)], []).every(p => !p.along), 'nor is a stepped arm changed');
  assert.strictEqual(say(straightPieces(line(4, 'x'), [...ends(4, 'x'), cube(v3(400, 0, 500))])), '+ 0,0,0 | + 1200,0,0 | + 400,0,0 | x400 800,0,0', 'nor one with a module at its side; the one next to it is a short piece');
  const flush = { ...cube(v3(600, 0, 500)), snaps: [] };
  assert.ok(straightPieces(line(4, 'x'), [...ends(4, 'x'), flush]).every(p => !p.along), 'also flush against its hull');
  const T8 = { x: 800, y: 400, z: 800 }, ter = Array.from({ length: 4 }, (_, i) => v3(i * 800, 0, 0));
  assert.deepStrictEqual(straightPieces(ter, [cube(v3(-700, 0, 0)), cube(v3(3100, 0, 0))], T8).filter(p => p.along).map(p => [p.x, p.length]), [[800, 800], [1600, 800]], 'Terran crosses are 800 m to the sides: one for one');
}
// --- In the viewer: no decorator or order of them lets it move a module ---
const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} };
const panel = await import('../src/module-display-panel.js');
const { StationViewer } = await import('../src/viewer.js');
const log = console.log; console.log = () => {};
const make = (macro, index, half) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(half * 2, half * 2, half * 2));
  Object.assign(m.userData, { index, macro, originalPosition: new THREE.Vector3(), originalRotation: { yaw: 0, pitch: 0, roll: 0 } });
  return m;
};
const v = Object.create(StationViewer.prototype);
v.modulesGroup = new THREE.Group(); v.planLoadId = 1; v.currentPlan = { modules: [] };
v.currentPlotConfig = { enabled: true, x: { plus: 10, minus: 10 }, y: { plus: 10, minus: 10 }, z: { plus: 10, minus: 10 } };
v.getModuleWorldBoundingBox = (m) => { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m); };
v.getModuleInitialSize = (m) => new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3());
v.updatePlotBoxViolations = v.renderScene = v.highlightModulesByFilter = v.fitCameraToStation = v.setBuildProgress = v.poseModuleGroup = v.discardUnplacedModuleGroup = () => {};
v.dressModuleGroup = (m, mod) => { m.userData.index = mod.index; m.userData.macro = mod.macro; };
v.precompileShaders = async () => {};
v.getSnapWorldNormal = (m, d) => new THREE.Vector3(...d.userData.facing).applyQuaternion(m.quaternion);
// (the straight pieces: a connection point at either end, along their own z or y)
const longOf = (macro) => (/_base_/.test(macro) ? 'z' : /_vertical_/.test(macro) ? 'y' : null);
v.buildModuleSnapPoints = (m) => {
  const g = new THREE.Group(); g.name = 'module_snaps_group';
  const h = 200;
  const long = longOf(m.userData.macro);
  for (const s of cube(v3(0, 0, 0), h).snaps) { if (long && !s.normal[long]) continue; const d = new THREE.Object3D(); d.position.set(s.position.x, s.position.y, s.position.z).multiplyScalar(/_02/.test(m.userData.macro) ? 2 : 1); d.userData = { isSnapPoint: true, facing: K.map(k => s.normal[k]) }; g.add(d); }
  m.add(g);
};
v.loadModuleMesh = async (mod) => { await new Promise(r => setTimeout(r, 5)); const m = make(mod.macro, mod.index, 200), long = longOf(mod.macro); if (long) m.geometry.scale(...K.map(k => (k !== long ? 0.7 : /_02/.test(mod.macro) ? 2 : 1))); return m; };
const asBox = (m) => ({ snaps: m.getObjectByName('module_snaps_group').children.map(d => ({ position: d.getWorldPosition(new THREE.Vector3()), normal: v.getSnapWorldNormal(m, d) })) });
['prod_gen_hullparts_macro', 'hab_arg_l_01_macro', 'storage_arg_l_liquid_01_macro', 'prod_gen_water_macro', 'struct_arg_cross_01_macro'].forEach((macro, index) => {
  const m = make(macro, index, 200);
  m.position.set(index * 1200 - 2400, index % 3 * 1600, index % 2 * 2000);
  m.userData.originalPosition.copy(m.position);
  v.buildModuleSnapPoints(m); v.modulesGroup.add(m);
  v.currentPlan.modules.push({ index, macro, position: { x: m.position.x, y: m.position.y, z: -m.position.z }, rotation: {} });
});
const own = v.modulesGroup.children.slice();
const pose = () => JSON.stringify(own.map(m => [...m.position.toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 10) + 0)));
const done = async () => { for (let i = 0; i < 200 && (i < 3 || v.addingCrosses); i++) await new Promise(r => setTimeout(r, 5)); };
const sound = (what) => {
  const added = v.addedCrosses();
  if (/alone/.test(what)) assert.ok(added.length > 0, `${what}: crosses added`);
  const s = v.structuresFound, step = s?.spine ? { step: s.shift, flush: s.hull > 0 } : {};
  const back = (b, m) => { const at = v.linedUp?.get(m); return at ? { ...b, snaps: b.snaps.map(q => ({ ...q, position: q.position.clone().sub(at.to).add(at.from) })) } : b; };
  attached(own.map(asBox), added.map(m => ({ ...asBox(m), ...step })), what, own.map(m => back(asBox(m), m)));
  assert.strictEqual(v.modulesGroup.children.length, own.length + added.length);
  assert.strictEqual(v.currentPlan.modules.length, own.length + added.length, `${what}: in the plan too`);
  assert.strictEqual(new Set(v.currentPlan.modules.map(m => m.index)).size, v.currentPlan.modules.length);
  for (const m of added) {
    const p = v.currentPlan.modules.find(q => q.index === m.userData.index);
    assert.ok(Math.abs(p.position.x - m.position.x) < 1 && Math.abs(p.position.y - m.position.y) < 1 && Math.abs(p.position.z + m.position.z) < 1);
    for (const o of own) assert.ok(!over(v.getModuleWorldBoundingBox(m), v.getModuleWorldBoundingBox(o), 9), `${what}: clear`);
  }
};
panel.clearActionableElements(); panel.setBlueprintModeActive(true, v);
const blueprint = pose();
panel.addActionableElement('missing-crosses', 0);
assert.ok(!panel.isBlueprintModeActive(), 'picking it unticks Blueprint');
panel.setBlueprintModeActive(false, v); // (a second time while the first cross loads)
v.processDecorators(); await done();
assert.strictEqual(pose(), blueprint, 'alone: the blueprint\'s arrangement'); sound('alone');
const count = v.addedCrosses().length;
v.processDecorators(); await done(); assert.strictEqual(v.addedCrosses().length, count, 'again: the same');
panel.setBlueprintModeActive(true, v); await done();
assert.strictEqual(v.addedCrosses().length, 0, 'Blueprint: none'); assert.strictEqual(v.currentPlan.modules.length, own.length);
panel.setBlueprintModeActive(false, v); await done(); assert.strictEqual(v.addedCrosses().length, count);
panel.clearActionableElements(); v.processDecorators(); await done(); assert.strictEqual(v.addedCrosses().length, 0, 'taken out: gone');
// Cross Spine alone; and the cross is the faction's
panel.setBlueprintModeActive(true, v); panel.addActionableElement('cross-spine', 0);
assert.ok(!panel.isBlueprintModeActive()); await done();
sound('Cross Spine alone');
{
  const by = {}; for (const m of v.addedCrosses()) (by[m.userData.macro] ||= []).push(m);
  assert.deepStrictEqual(Object.keys(by).filter(k => !/_(base|vertical)_01/.test(k)).sort(), ['struct_arg_base_02_macro', 'struct_arg_cross_01_macro', 'struct_arg_vertical_02_macro'], 'long pieces level and upright');
  for (const m of by.struct_arg_base_02_macro) { const s = v.getModuleWorldBoundingBox(m).getSize(new THREE.Vector3()), yaw = v.currentPlan.modules.find(p => p.index === m.userData.index).rotation.yaw; assert.ok(Math.abs(s[yaw === 90 ? 'x' : 'z'] - 800) < 1 && s.y < 400, 'the way it lies, in the plan too'); }
  assert.ok(new Set(by.struct_arg_base_02_macro.map(m => Math.round(m.quaternion.y * 10))).size > 1, 'both ways');
  assert.ok(v.addedCrosses().some(m => /_(base|vertical)_01/.test(m.userData.macro)), 'and short ones');
  assert.ok(by.struct_arg_vertical_02_macro.every(m => Math.abs(v.getModuleWorldBoundingBox(m).getSize(new THREE.Vector3()).y - 800) < 1));
  assert.strictEqual(v.addedCrosses().reduce((n, m) => n + (/_02/.test(m.userData.macro) ? 2 : 1), 0), v.structuresFound.places.length);
}
assert.strictEqual(pose(), blueprint, 'all in line: none is moved');
// One off its line is moved to its arm, and goes back
const odd = (by) => { const m = own[0]; for (const [k, d] of [['x', 130], ['y', 70], ['z', 50]]) m.position[k] = m.userData.originalPosition[k] += d * by; const q = v.currentPlan.modules.find(p => p.index === m.userData.index); q.position = { x: m.position.x, y: m.position.y, z: -m.position.z }; };
panel.clearActionableElements(); v.processDecorators(); await done(); odd(1); const off = pose();
panel.addActionableElement('cross-spine', 0); v.processDecorators(); await done(); sound('Cross Spine alone, one off its line');
const lined = pose(), movedNow = own.filter(m => m.position.distanceTo(m.userData.originalPosition) > 0.01).length;
assert.ok(movedNow > 0 && movedNow < own.length, `those off its line are moved: ${movedNow}`); assert.strictEqual(v.structuresFound.moves.length, movedNow);
own.forEach(m => { const p = v.currentPlan.modules.find(q => q.index === m.userData.index).position; assert.ok(Math.abs(p.x - m.position.x) < 1 && Math.abs(p.y - m.position.y) < 1 && Math.abs(p.z + m.position.z) < 1, 'in the plan too'); });
v.processDecorators(); await done(); assert.strictEqual(pose(), lined, 'again: no farther');
panel.clearActionableElements(); v.processDecorators(); await done(); assert.strictEqual(pose(), off, 'taken out: back where they were');
panel.addActionableElement('cross-spine', 0); v.processDecorators(); await done(); assert.strictEqual(pose(), lined);
// With Docks in the Layers too, the docks and piers are all that moves: the others stay where Cross Spine has them
{
  const dock = own[1], macro = dock.userData.macro, rest = () => JSON.stringify(own.filter(m => m !== dock).map(m => [...m.position.toArray(), ...m.quaternion.toArray()].map(x => Math.round(x * 10) + 0)));
  const run = async () => { v.processDecorators(); await done(); };
  dock.userData.macro = 'dockarea_arg_m_station_01_lowtech_macro'; await run();
  const spine = rest(), at = dock.position.clone(), turn = dock.quaternion.clone();
  panel.addActionableElement('layers', 0); assert.ok(v.docksAlone()); await run();
  assert.strictEqual(rest(), spine, 'adding Docks moves no other module'); assert.ok(dock.position.distanceTo(at) > 100, 'but the dock');
  assert.ok(v.addedCrosses().length > 0 && v.structuresFound.left === 1, 'and the crosses join them as they then stand'); const top = dock.position.y;
  await run(); assert.strictEqual(rest(), spine, 'again: the same'); assert.strictEqual(dock.position.y, top);
  const vertical = panel.getDocksVerticalOrientation(); panel.setDocksVerticalOrientation('bottom', v); await run();
  assert.strictEqual(rest(), spine, 'nor its settings'); assert.ok(dock.position.y < top); panel.setDocksVerticalOrientation(vertical, v); await done();
  v.spineAlone = null; await run(); assert.strictEqual(rest(), spine, 'worked out anew: the same');
  assert.ok(!v.docksAlone(panel.getDecoratorSteps().map(s => (s.decoratorId === 'layers' ? { ...s, elements: [...s.elements, { category: 'Storage' }] } : s))), 'other Layers place the others too');
  panel.clearActionableElements(); await run(); assert.strictEqual(rest(), JSON.stringify(JSON.parse(off).filter((_, i) => i !== 1)), 'taken out: the others back where they were');
  dock.position.copy(dock.userData.originalPosition); dock.quaternion.copy(turn); dock.updateMatrixWorld(true); dock.userData.macro = macro;
  panel.addActionableElement('cross-spine', 0); await run(); assert.strictEqual(pose(), lined);
}
panel.setBlueprintModeActive(true, v); assert.strictEqual(pose(), off, 'Blueprint: as it has them'); odd(-1); panel.setBlueprintModeActive(false, v); v.processDecorators(); await done(); assert.ok(v.structuresFound.spine > 0);
const kinds = () => { const all = v.addedCrosses().map(m => m.userData.macro), race = new Set(all.map(k => k.split('_')[1])); assert.strictEqual(race.size, 1, 'the long ones of the same faction'); return [...new Set(all.filter(k => /_cross_/.test(k)))].join(); };
assert.strictEqual(kinds(), 'struct_arg_cross_01_macro');
const macros = own.map(m => m.userData.macro);
// (the station's one cross has the spine in its column, and its type; with two it is in the middle again)
const lone = own.find(m => /cross/.test(m.userData.macro)), inIts = () => v.structuresFound.places.slice(0, v.structuresFound.spine).every(p => p.x === lone.position.x && p.z === lone.position.z);
assert.ok(v.structuresFound.used.length === 1 && inIts());
lone.userData.macro = 'struct_tel_cross_01_macro'; v.processDecorators(); await done(); assert.strictEqual(kinds(), 'struct_tel_cross_01_macro'); assert.ok(inIts());
own[0].userData.macro = 'struct_arg_cross_01_macro'; v.processDecorators(); await done(); assert.ok(!inIts());
own.forEach((m, i) => { m.userData.macro = macros[i]; });
for (const [race, cross] of [['par', 'par'], ['tel', 'tel'], ['ter', 'ter'], ['spl', 'arg'], ['bor', 'arg']]) {
  own.forEach((m, i) => { m.userData.macro = macros[i].replace('_arg_', `_${race}_`).replace('_gen_', `_${race}_`); });
  assert.strictEqual(v.crossToAdd().macro, `struct_${cross}_cross_01_macro`);
  if (race === 'par') { v.processDecorators(); await done(); assert.strictEqual(kinds(), 'struct_par_cross_01_macro', 'not Argon ones kept from before'); }
}
own.forEach((m, i) => { m.userData.macro = macros[i]; });
for (const list of [[['alignment-anchor', 1]], [['alignment-anchor', 2]], [['layers', 1]], [['row-pattern', 1]], [['spinal-tap', 0]]]) for (const structure of ['missing-crosses', 'cross-spine']) {
  panel.clearActionableElements(); panel.setBlueprintModeActive(true, v); panel.setBlueprintModeActive(false, v);
  for (const [id, k] of list) panel.addActionableElement(id, k);
  v.processDecorators(); await done();
  const without = pose(), what = `${structure} with ${list.map(l => l.join(' ')).join(', ')}`;
  panel.addActionableElement(structure, 0); v.processDecorators(); await done();
  if (structure === 'missing-crosses') assert.strictEqual(pose(), without, `${what}: as without`);
  sound(what);
  if (structure === 'cross-spine') { v.removeAddedCrosses(); assert.strictEqual(pose(), without, `${what}: back as without`); }
}
panel.clearActionableElements();
console.log = log;
console.log('[SUCCESS] Add Structures moves no module');
