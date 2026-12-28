/**
 * The Radial Pattern in the Layers order: one kind of module per deck, the decks stacked round the
 * axis from the bottom up in the order given. Used when the Layers decorator is listed with the
 * Radial Pattern; without it the pattern keeps its own arrangement (station-pattern.js).
 *
 * The four elements shape the decks, with the blueprint's measured values (or the defaults):
 * spokes: modules in line on the pattern's spokes (else in plain rings); helix: each deck turned by
 * the twist from the one below; symmetry: a part-filled ring spread evenly; ring: storage in rings of
 * the pattern's count and radius. The piers stand past the ends of all the decks, pointing outward, at
 * the height of the docks' place in the order: so nothing is in front of them. A station too big for
 * that gets more spokes (twice, then three and four times as many); failing that, the piers get a level
 * of their own there, with free space above and below for their docking lanes, and the decks the plot's
 * whole width.
 */
import { extent, middle, longAlong, mountsOf, pierWithMount, norm, inOrder } from './spine-layout.js';

const RAD = Math.PI / 180;
const MAX_RINGS = 16;
/** Free space above and below a level of piers (m), the most that fits. */
const LANES = [2000, 1000, 500];

/** Slides a box out along a heading until it clears the others; returns how far it went. */
function slideClear(box, boxes, u, gap) {
  let t = 0;
  for (let k = 0; k < 400; k++) {
    const hit = boxes.find(o => Math.abs(box.x + u.x * t - o.x) < (box.w + o.w) / 2 + gap - 1e-6 &&
      Math.abs(box.z + u.z * t - o.z) < (box.d + o.d) / 2 + gap - 1e-6 && Math.abs(box.y - o.y) < (box.h + o.h) / 2 - 1e-6);
    if (!hit) return t;
    const need = [];
    if (Math.abs(u.x) > 1e-6) need.push((hit.x + Math.sign(u.x) * ((box.w + hit.w) / 2 + gap) - box.x) / u.x);
    if (Math.abs(u.z) > 1e-6) need.push((hit.z + Math.sign(u.z) * ((box.d + hit.d) / 2 + gap) - box.z) / u.z);
    t = Math.max(t + 1e-3, Math.min(...need));
  }
  return t;
}

/**
 * @param {Array<object>} items as placeSpine's (size and centre: the module's real box, unturned)
 * @param {object} P the patterns (detectStationPatterns' result, or the defaults)
 * @param {object} features placeStationPattern's
 * @param {{ categoryOrder: string[], gap?: number, maxHeight?: number, maxRadius?: number }} options
 * @returns {Map} poses by item key, as placeStationPattern's, around the axis
 */
export function placeRadialLayers(items, P, features, { categoryOrder, gap = 50, maxHeight = 20000, maxRadius = 8000 }) {
  const S = P.spokes, H = P.helix, G = P.ring;
  const piers = items.filter(it => it.isPier);
  const mountOf = mountsOf(piers, items), mounts = new Set(mountOf.values());
  const byKind = (a, b) => Math.round(b.size.y - a.size.y) || (a.macro < b.macro ? -1 : a.macro > b.macro ? 1 : (a.index ?? 0) - (b.index ?? 0));
  const kinds = inOrder(items.filter(it => !it.isPier && !mounts.has(it)), categoryOrder)
    .map(({ category, list }) => ({ category, list: list.sort(byKind) }));
  const spokes = Math.max(1, S.count || 8);
  const twist = features.helix ? H.twist || 0 : 0;

  // The piers, each with its mount: how much room they need past the decks
  const pierAt = (it, h) => {
    const parts = pierWithMount(it, mountOf.get(it), longAlong(it, h));
    const lo = (k) => Math.min(...parts.map(q => q.box[k] - q.e[k] / 2)), hi = (k) => Math.max(...parts.map(q => q.box[k] + q.e[k] / 2));
    return { parts, box: { x: (lo('x') + hi('x')) / 2, y: (lo('y') + hi('y')) / 2, z: (lo('z') + hi('z')) / 2, w: hi('x') - lo('x'), h: hi('y') - lo('y'), d: hi('z') - lo('z') } };
  };
  const pierRoom = Math.max(0, ...piers.map(it => { const b = pierAt(it, 0).box; return b.d + gap; }));
  const pierTall = Math.max(0, ...piers.map(it => pierAt(it, 0).box.h));

  /** c of n slots: spread evenly round the axis with symmetry, else the first c in turn. */
  const slots = (c, n) => c >= n ? [...Array(n).keys()] : features.symmetry
    ? [...Array(c).keys()].map(q => Math.round(q * n / c) % n) : [...Array(c).keys()];
  const yawOff = (it) => S.yawOffsets?.[it.macro] ?? (it.category === 'production' ? H.prodYawOffset || 0 : 0);

  /** One deck: takes up to `count` modules off the queue, ring after ring outward. */
  const layDeck = (queue, category, count, rings, turn, spokes, limit) => {
    const boxes = [], placed = [];
    const ring = features.ring && category === 'storage';
    const n = ring ? Math.max(1, G.count) : spokes;
    const put = (it, h, from) => {
      const yaw = h + yawOff(it), e = extent(it, yaw), u = { x: Math.sin(h * RAD), z: Math.cos(h * RAD) };
      const box = { x: u.x * from, y: 0, z: u.z * from, w: e.x, h: e.y, d: e.z };
      const r = from + slideClear(box, boxes, u, gap);
      const x = u.x * r, z = u.z * r;
      if (placed.length && Math.max(Math.abs(x) + e.x / 2, Math.abs(z) + e.z / 2) > limit) return false;
      boxes.push({ ...box, x, z });
      placed.push({ it, x, z, yaw, u, r });
      return true;
    };
    // An odd one stands on the axis (a storage ring has one there only if the pattern does)
    if (count % 2 && (!ring || G.centre || count === 1)) { put(queue.shift(), turn, 0); count--; }
    let from = ring ? G.radius || 0 : 0;
    for (let k = 0; k < rings && count > 0; k++) {
      // without spokes, a ring holds as many as its length has room for
      const widest = Math.max(...queue.slice(0, count).map(it => Math.max(it.size.x, it.size.z))) + gap;
      const inner = Math.max(from, ...placed.map(q => q.r)) + (features.spokes || ring || !placed.length ? 0 : widest);
      const m = features.spokes || ring ? n : Math.max(6, Math.floor(2 * Math.PI * inner / widest));
      const here = slots(Math.min(count, m), m);
      let any = false;
      for (const j of here) {
        if (!queue.length || !put(queue[0], (S.startHeading || 0) + turn + j * 360 / m, features.spokes || ring ? from : inner)) continue;
        queue.shift(); count--; any = true;
      }
      if (!any) break;
    }
    return {
      category, placed, h: Math.max(...placed.map(q => q.it.size.y)),
      reach: Math.max(...boxes.map(b => Math.max(Math.abs(b.x) + b.w / 2, Math.abs(b.z) + b.d / 2)))
    };
  };
  const dockPlace = categoryOrder.indexOf('docks');
  // (lane: null, the piers past the decks' ends; else on a level of their own under the docks' decks,
  // with that much free space above and below)
  const build = (rings, spokes, lane = null) => {
    const decks = [], limit = lane === null ? Math.max(1000, maxRadius - pierRoom) : maxRadius;
    for (const { category, list } of kinds) {
      const queue = [...list], most = spokes * rings + 1, share = Math.ceil(list.length / Math.ceil(list.length / most));
      while (queue.length) decks.push(layDeck(queue, category, Math.min(share, queue.length), rings, decks.length * twist, spokes, limit));
    }
    let y = 0, pierY = null;
    const level = (first) => { pierY = y + (first ? 0 : lane) + pierTall / 2; y = pierY + pierTall / 2 + lane; };
    decks.forEach((d, i) => {
      const at = categoryOrder.indexOf(d.category);
      if (lane !== null && pierY === null && (at === -1 || at >= dockPlace)) level(i === 0);
      d.y = y + d.h / 2;
      y += d.h + gap;
    });
    if (lane !== null && pierY === null) level(!decks.length);
    return { decks, pierY, height: Math.max(0, y - gap), reach: Math.max(0, ...decks.map(d => d.reach)) };
  };
  // As few rings per deck as keep the station no taller than it is wide; else the lowest that fits
  let plan = null, lowest = null;
  const tries = [1, 2, 3, 4].map(m => [m * spokes, null]);
  if (piers.length) for (const lane of LANES) for (const m of [1, 2, 3, 4]) tries.push([m * spokes, lane]);
  for (const [n, lane] of tries) {
    const options = [];
    for (let r = 1; r <= MAX_RINGS; r++) {
      const o = build(r, n, lane);
      options.push(o);
      if (o.height <= Math.min(maxHeight, 2 * o.reach)) break;
      // (as many rings as the plot has room for: more change nothing)
      if (r > 2 && o.height === options[r - 2].height && o.height === options[r - 3].height) break;
    }
    const low = options.reduce((a, b) => (b.height < a.height ? b : a));
    if (!lowest || low.height < lowest.height) lowest = low;
    if (low.height <= maxHeight) { plan = options.find(o => o.height <= Math.min(maxHeight, 2 * o.reach)) || low; break; }
  }
  plan ||= lowest;

  const out = new Map();
  for (const d of plan.decks) for (const q of d.placed) {
    const o = middle(q.it, q.yaw);
    out.set(q.it.key, {
      x: q.x - o.x, y: d.y - o.y, z: q.z - o.z, yaw: norm(q.yaw), pitch: 0, roll: 0,
      flexible: true, slide: q.r > 1 ? { x: q.u.x, y: 0, z: q.u.z } : { x: 0, y: 1, z: 0 }, slideOrder: q.r
    });
  }

  // --- The piers, evenly round the station; more than there are spokes: further rounds above and below ---
  const dockDecks = plan.decks.filter(d => d.category === 'docks');
  const under = plan.decks.filter(d => categoryOrder.indexOf(d.category) !== -1 && categoryOrder.indexOf(d.category) < dockPlace);
  const pierY = plan.pierY !== null ? plan.pierY : dockDecks.length ? dockDecks[0].y : Math.max(0, ...under.map(d => d.y + d.h / 2));
  const taken = [];
  for (let i = 0; i < piers.length; i += spokes) {
    const round = i / spokes, here = piers.slice(i, i + spokes);
    const y = pierY + (round % 2 ? 1 : -1) * Math.ceil(round / 2) * 2000;
    here.forEach((it, q) => {
      const h = (S.startHeading || 0) + Math.round(q * spokes / here.length) * 360 / spokes;
      const u = { x: Math.sin(h * RAD), z: Math.cos(h * RAD) }, { parts, box } = pierAt(it, h);
      const inside = plan.pierY !== null ? 0 : 2 * plan.reach;
      const decksBox = { x: 0, y, z: 0, w: inside, h: 1e6, d: inside };
      const b = { ...box, y: box.y + y };
      const r = slideClear(b, [decksBox, ...taken], u, gap);
      taken.push({ ...b, x: b.x + u.x * r, z: b.z + u.z * r });
      for (const part of parts) out.set(part.it.key, { x: part.d.x + u.x * r, y: part.d.y + y, z: part.d.z + u.z * r, ...part.angles, flexible: false, pierSlot: true });
    });
  }
  return out;
}
