/**
 * The Layers' own part of a station that also has a pattern layout: the kinds of module the Layers
 * decorator lists, one above the other in its order, the first at the bottom. The pattern
 * arranges only the other kinds, on top of this block (StationViewer.placeStationPatternLayout).
 *
 * Each kind is one flat deck, or more where it does not fit in one: rows of modules, the big ones first,
 * centred. The piers (with the docks) stand at the two sides past all the decks, pointing outward, at
 * the docks' height, so that nothing in the block is in front of them.
 */
import { extent, middle, longAlong, mountsOf, pierWithMount, norm, inOrder } from './spine-layout.js';

/**
 * The items split in two: listed (of the given categories) and rest. A pier and its mount stay together.
 */
export function splitByLayers(items, categories) {
  const mountOf = mountsOf(items.filter(it => it.isPier), items);
  const pierOf = new Map([...mountOf].map(([pier, mount]) => [mount, pier]));
  const listed = [], rest = [];
  for (const it of items) (categories.includes((pierOf.get(it) || it).category) ? listed : rest).push(it);
  return { listed, rest };
}

/**
 * @param {Array<object>} items the listed ones, as placeSpine's (size and centre: the module's box, unturned)
 * @param {{ categoryOrder: string[], gap?: number, maxRadius?: number }} options maxRadius: how far
 *   from the middle the block may reach
 * @returns {{ poses: Map, height: number }} poses by item key, around the block's middle, its bottom at
 *   y = 0; height: up to the top deck (a pier may stand out above it or below the bottom)
 */
export function placeLayersBlock(items, { categoryOrder, gap = 50, maxRadius = 9500 }) {
  const poses = new Map();
  const piers = items.filter(it => it.isPier);
  const mountOf = mountsOf(piers, items), mounts = new Set(mountOf.values());
  const kinds = inOrder(items.filter(it => !it.isPier && !mounts.has(it)), categoryOrder);
  const sides = piers.map((it, i) => {
    const sign = i % 2 ? -1 : 1, parts = pierWithMount(it, mountOf.get(it), longAlong(it, sign * 90));
    const lo = (k) => Math.min(...parts.map(q => q.box[k] - q.e[k] / 2)), hi = (k) => Math.max(...parts.map(q => q.box[k] + q.e[k] / 2));
    return { sign, parts, x0: lo('x'), x1: hi('x'), y0: lo('y'), y1: hi('y'), z0: lo('z'), z1: hi('z') };
  });
  const pierRoom = Math.max(0, ...sides.map(s => s.x1 - s.x0 + gap));
  const widthRoom = Math.max(2000, 2 * (maxRadius - pierRoom)), depthRoom = 2 * maxRadius;
  // As wide as makes the biggest kind about square, in the room there is
  const area = Math.max(0, ...kinds.map(({ list }) => list.reduce((t, it) => t + (it.size.x + gap) * (it.size.z + gap), 0)));
  const width = Math.min(widthRoom, Math.max(1.1 * Math.sqrt(area), ...kinds.flatMap(k => k.list.map(it => it.size.x))));

  let y = 0, dockY = null, reach = 0;
  const layDeck = (rows) => {
    const depth = rows.reduce((t, r) => t + r.depth + gap, -gap), tall = Math.max(...rows.flatMap(r => r.list.map(it => it.size.y)));
    let z = -depth / 2;
    for (const r of rows) {
      let x = -r.width / 2;
      for (const it of r.list) {
        const o = middle(it, 0);
        poses.set(it.key, { x: x + it.size.x / 2 - o.x, y: y + tall / 2 - o.y, z: z + r.depth / 2 - o.z, yaw: 0, pitch: 0, roll: 0 });
        x += it.size.x + gap;
      }
      reach = Math.max(reach, r.width / 2);
      z += r.depth + gap;
    }
    const at = y + tall / 2;
    y += tall + gap;
    return at;
  };
  const docksAt = categoryOrder.indexOf('docks');
  for (const { category, list } of kinds) {
    const at = categoryOrder.indexOf(category);
    if (dockY === null && (at === -1 || at > docksAt)) dockY = y;
    const rows = [];
    for (const it of list.sort((a, b) => b.size.z - a.size.z || (a.macro < b.macro ? -1 : a.macro > b.macro ? 1 : (a.index ?? 0) - (b.index ?? 0)))) {
      const row = rows[rows.length - 1];
      if (row && row.width + gap + it.size.x <= width) { row.list.push(it); row.width += gap + it.size.x; }
      else rows.push({ list: [it], width: it.size.x, depth: it.size.z });
    }
    let deck = [], depth = 0;
    const close = () => { const m = layDeck(deck); if (category === 'docks' && dockY === null) dockY = m; deck = []; depth = 0; };
    for (const r of rows) {
      if (deck.length && depth + r.depth > depthRoom) close();
      deck.push(r); depth += r.depth + gap;
    }
    close();
  }
  if (dockY === null) dockY = kinds.length ? Math.max(0, y - gap) : 0;

  // The piers of each side next to each other, centred; what does not fit there further up
  for (const sign of [1, -1]) {
    const queue = sides.filter(s => s.sign === sign);
    for (let level = dockY; queue.length;) {
      const here = [];
      let depth = 0;
      while (queue.length && (!here.length || depth + queue[0].z1 - queue[0].z0 <= depthRoom)) { depth += queue[0].z1 - queue[0].z0 + gap; here.push(queue.shift()); }
      let z = -(depth - gap) / 2;
      for (const s of here) {
        const x = sign > 0 ? reach + gap - s.x0 : -(reach + gap) - s.x1;
        for (const q of s.parts) poses.set(q.it.key, { x: x + q.d.x, y: level + q.d.y, z: z - s.z0 + q.d.z, ...q.angles, yaw: norm(q.angles.yaw) });
        z += s.z1 - s.z0 + gap;
      }
      level += Math.max(...here.map(s => s.y1 - s.y0)) + 1000;
    }
  }
  return { poses, height: Math.max(0, y - gap) };
}
