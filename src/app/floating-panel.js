/**
 * A panel that floats over the app: dragged by its header, resized by its edges and corners, always
 * wholly inside the browser window. Its place and size are kept in localStorage; a double-click on
 * the header puts it back where it started.
 */

/** Space kept between the panel and the window's edges (px). */
const MARGIN = 6;
/** The edges a handle moves, by its name: n, s, e, w. */
const HANDLES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
/** What in the header does something of its own, so is no place to drag the panel by. */
const INTERACTIVE = 'button, input, select, textarea, a, label, [role="button"], .plot-pill-slot > *';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** The rectangle, no bigger than the window and moved wholly inside it. */
export function keepInWindow(rect, win, margin = MARGIN) {
  const width = Math.min(rect.width, win.width - 2 * margin);
  const height = Math.min(rect.height, win.height - 2 * margin);
  return {
    left: clamp(rect.left, margin, win.width - margin - width),
    top: clamp(rect.top, margin, win.height - margin - height),
    width, height
  };
}

/** Shifts a popup, centred under its button, sideways so that it is wholly inside the window. */
export function keepPopupInWindow(popup, margin = MARGIN) {
  if (!popup || popup.style.display === 'none') return;
  popup.style.marginLeft = '0px';
  const r = popup.getBoundingClientRect();
  popup.style.marginLeft = `${keepInWindow(r, { width: window.innerWidth, height: window.innerHeight }, margin).left - r.left}px`;
}

/**
 * The rectangle after a handle moved by (dx, dy): only that handle's edges move, not past the
 * window's edges, and not so far that the panel gets smaller than `min`.
 */
export function resizeRect(rect, handle, dx, dy, win, min, margin = MARGIN) {
  let { left, top } = rect, right = left + rect.width, bottom = top + rect.height;
  if (handle.includes('e')) right = clamp(right + dx, left + min.width, Math.max(left + min.width, win.width - margin));
  if (handle.includes('w')) left = clamp(left + dx, Math.min(margin, right - min.width), right - min.width);
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + min.height, Math.max(top + min.height, win.height - margin));
  if (handle.includes('n')) top = clamp(top + dy, Math.min(margin, bottom - min.height), bottom - min.height);
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * Makes a panel float.
 * @param {object} o
 * @param {HTMLElement} o.panel
 * @param {HTMLElement} o.header what it is dragged by
 * @param {string} o.storageKey
 * @param {() => { left: number, top: number, width: number }} o.home where it starts
 * @param {{ width: number, height: number }} [o.min]
 * @param {() => void} [o.onPlaced] called whenever the panel was placed
 * @returns {{ place: () => void, reset: () => void }} place: (re)applies the place and size, e.g.
 *   when the panel opens
 */
export function makeFloatingPanel({ panel, header, storageKey, home, min = { width: 480, height: 240 }, onPlaced = null }) {
  const win = () => ({ width: window.innerWidth, height: window.innerHeight });
  // What the user chose; height null: as high as its contents. Kept as chosen when a smaller window
  // makes the panel show elsewhere or smaller, so it is back when the window is
  let chosen = load();

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (s && [s.left, s.top, s.width].every(Number.isFinite)) {
        return { left: s.left, top: s.top, width: Math.max(min.width, s.width), height: Number.isFinite(s.height) ? Math.max(min.height, s.height) : null };
      }
    } catch (e) {
      console.warn('Could not read the panel position:', e);
    }
    return null;
  }

  function save() {
    try {
      if (chosen) localStorage.setItem(storageKey, JSON.stringify(chosen));
      else localStorage.removeItem(storageKey);
    } catch (e) {
      console.warn('Could not save the panel position:', e);
    }
  }

  function set(prop, value) {
    if (panel.style[prop] !== value) panel.style[prop] = value;
  }

  function place() {
    if (panel.style.display === 'none') return;
    const w = win(), at = chosen || { ...home(), height: null };
    set('width', `${Math.min(at.width, w.width - 2 * MARGIN)}px`);
    set('maxHeight', `${w.height - 2 * MARGIN}px`);
    set('height', at.height === null ? 'auto' : `${at.height}px`);
    const size = panel.getBoundingClientRect();
    const r = keepInWindow({ left: at.left, top: at.top, width: size.width, height: size.height }, w);
    set('left', `${r.left}px`);
    set('top', `${r.top}px`);
    onPlaced?.();
  }

  function reset() {
    chosen = null;
    save();
    place();
  }

  // One drag of the header or a handle: `move` gives the new choice for the pointer's travel
  function onDrag(el, move, ignore = () => false) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || ignore(e.target)) return;
      e.preventDefault();
      const from = { x: e.clientX, y: e.clientY }, box = panel.getBoundingClientRect();
      const start = { left: box.left, top: box.top, width: box.width, height: box.height };
      let moved = false;
      el.setPointerCapture?.(e.pointerId);
      const onMove = (ev) => {
        const dx = ev.clientX - from.x, dy = ev.clientY - from.y;
        // (a click, or the start of a double-click, moves nothing)
        if (!moved && Math.hypot(dx, dy) < 3) return;
        moved = true;
        panel.classList.add('is-moving');
        chosen = move(start, dx, dy);
        place();
      };
      const onEnd = () => {
        for (const [type, fn] of [['pointermove', onMove], ['pointerup', onEnd], ['pointercancel', onEnd]]) el.removeEventListener(type, fn);
        panel.classList.remove('is-moving');
        if (moved) save();
      };
      for (const [type, fn] of [['pointermove', onMove], ['pointerup', onEnd], ['pointercancel', onEnd]]) el.addEventListener(type, fn);
    });
  }

  const interactive = (t) => !!t?.closest?.(INTERACTIVE);
  panel.classList.add('is-floating');
  onDrag(header, (start, dx, dy) => {
    const r = keepInWindow({ ...start, left: start.left + dx, top: start.top + dy }, win());
    return { left: r.left, top: r.top, width: chosen?.width ?? start.width, height: chosen?.height ?? null };
  }, interactive);
  header.addEventListener('dblclick', (e) => { if (!interactive(e.target)) reset(); });

  for (const name of HANDLES) {
    const h = document.createElement('div');
    h.className = `panel-resize-handle resize-${name}`;
    h.dataset.handle = name;
    panel.appendChild(h);
    onDrag(h, (start, dx, dy) => {
      const r = resizeRect(start, name, dx, dy, win(), min);
      // (a side handle leaves the height following the contents)
      return { ...r, height: /[ns]/.test(name) ? r.height : chosen?.height ?? null };
    });
  }

  window.addEventListener('resize', place);
  // Contents that make the panel higher may push it past the window's bottom
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => place()).observe(panel);
  place();
  return { place, reset };
}
