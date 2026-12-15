/**
 * Motion for the status view. Only `transform` and `opacity` move. Under `prefers-reduced-motion: reduce`
 * every function sets the final state at once and never calls `animate`.
 * Web Animations for everything but the count-up, which writes text frame by frame.
 */

export const FILL_MS = 400;
export const FADE_MS = 200;
export const COUNT_MS = 600;
export const SLIDE_MS = 250;
export const PULSE_MS = 900;

/** True when the person asked for less motion (or there is no way to ask). */
export function reducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const canAnimate = (el: Element) => !reducedMotion() && typeof el.animate === 'function';

/** A stage segment fills left to right (the fill's CSS sets `transform-origin: left`). */
export function fillSegment(el: Element): void {
  if (!canAnimate(el)) return;
  el.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: FILL_MS, easing: 'ease-out' });
}

/** New text and colour fade in over the old place. */
export function crossFade(el: Element): void {
  if (!canAnimate(el)) return;
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-out' });
}

/** A toast slides down into place and fades in. */
export function slideIn(el: Element): void {
  if (!canAnimate(el)) return;
  el.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: SLIDE_MS, easing: 'ease-out' });
}

/** One soft red ring on a card that just failed: opacity only, on the card's ring element. */
export function pulse(el: Element): void {
  if (!canAnimate(el)) return;
  el.animate([{ opacity: 0 }, { opacity: 0.9, offset: 0.3 }, { opacity: 0 }], { duration: PULSE_MS, easing: 'ease-in-out' });
}

const counting = new WeakMap<Element, number>();
/** The number a count in progress is showing now. */
const shown = new WeakMap<Element, number>();
const raf = (cb: FrameRequestCallback): number | null => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : null);

/** Stops a count in progress on `el`, leaving whatever text the renderer put there. */
export function stopCount(el: Element): void {
  const id = counting.get(el);
  if (id !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
  counting.delete(el);
  shown.delete(el);
}

/**
 * Counts `el`'s text from `from` to `to` over 600 ms, ease-out, writing the existing text node in place
 * (so the renderer keeps owning it). Ends on exactly `format(to)`.
 */
export function countUp(el: HTMLElement, from: number, to: number, format: (n: number) => string): void {
  // A new figure mid-count goes on from the number on screen, not from the old target.
  from = shown.get(el) ?? from;
  stopCount(el);
  const node = el.firstChild;
  const write = (s: string) => {
    if (node !== null && node.nodeType === 3) (node as Text).data = s;
    else el.textContent = s;
  };
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / COUNT_MS));
    if (t >= 1) {
      counting.delete(el);
      shown.delete(el);
      write(format(to));
      return;
    }
    const eased = 1 - (1 - t) ** 3;
    const at = from + (to - from) * eased;
    shown.set(el, at);
    write(format(at));
    const id = raf(step);
    if (id !== null) counting.set(el, id);
  };
  if (reducedMotion() || from === to || !Number.isFinite(from) || !Number.isFinite(to)) return write(format(to));
  write(format(from));
  shown.set(el, from);
  const id = raf(step);
  if (id === null) {
    shown.delete(el);
    write(format(to));
  }
  else counting.set(el, id);
}

/** The keyed (`data-pr`) children of a list. */
const keyed = (container: Element) => [...container.children].filter((c) => c.hasAttribute('data-pr') && !c.hasAttribute('data-ghost'));

/** Where each keyed child of `container` is now, by its `data-pr`. */
export function captureRects(container: Element): Map<string, DOMRect> {
  return new Map(keyed(container).map((c) => [c.getAttribute('data-pr') ?? '', c.getBoundingClientRect()]));
}

/** Copies of the children about to leave, taken before the renderer removes them. */
export function captureGhosts(container: Element, leaving: readonly string[]): Map<string, Element> {
  const out = new Map<string, Element>();
  if (!canAnimate(container)) return out;
  for (const c of keyed(container)) {
    const k = c.getAttribute('data-pr') ?? '';
    if (leaving.includes(k)) out.set(k, c.cloneNode(true) as Element);
  }
  return out;
}

/**
 * After a render: children that moved slide from where they were (FLIP), new children fade and slide in,
 * and `ghosts` (children that left) fade out where they were and are removed after 250 ms.
 * `container` must be positioned (the ghosts are placed absolutely inside it).
 */
export function flip(container: Element, before: Map<string, DOMRect>, ghosts: Map<string, Element> = new Map()): void {
  if (reducedMotion()) return;
  for (const c of keyed(container)) {
    if (typeof c.animate !== 'function') continue;
    const was = before.get(c.getAttribute('data-pr') ?? '');
    if (was === undefined) {
      c.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: SLIDE_MS, easing: 'ease-out' });
      continue;
    }
    const now = c.getBoundingClientRect();
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    if (dx !== 0 || dy !== 0) c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: 'ease-out' });
  }
  const box = container.getBoundingClientRect();
  for (const [k, ghost] of ghosts) {
    const was = before.get(k);
    if (!(ghost instanceof HTMLElement) || was === undefined || typeof ghost.animate !== 'function') continue;
    ghost.setAttribute('data-ghost', '');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.removeAttribute('data-pr');
    ghost.setAttribute('inert', '');
    Object.assign(ghost.style, {
      position: 'absolute',
      left: `${was.left - box.left}px`,
      top: `${was.top - box.top}px`,
      width: `${was.width}px`,
      margin: '0',
      pointerEvents: 'none',
    });
    container.append(ghost);
    setTimeout(() => ghost.remove(), SLIDE_MS);
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: SLIDE_MS, easing: 'ease-in', fill: 'forwards' });
  }
}
