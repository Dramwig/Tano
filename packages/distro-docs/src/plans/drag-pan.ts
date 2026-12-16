import type { CalendarPanMode } from './calendar-preferences';

/** Movement (px) before a press becomes a pan rather than a click. */
export const PAN_THRESHOLD_PX = 4;
const PAN_FRICTION = 0.92;
const PAN_MIN_SPEED = 0.02;
/** Letting go after holding still means "put it here", not "throw it". */
const PAN_RELEASE_IDLE_MS = 80;

/** Whether a press with these modifiers may pan under the user's calendar pan setting. */
export function pointerMayPan(mode: CalendarPanMode, event: PointerEvent): boolean {
  if (event.pointerType === 'touch') return false; // touch scrolls natively
  return mode === 'drag' || (mode === 'alt-drag' && event.altKey);
}

function prefersReducedMotion(window: Window) {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true ||
    window.document.documentElement.dataset.motion === 'reduced';
}

const glides = new WeakMap<Window, number>();

/** Stops any inertial glide still running in this window (a new press or wheel takes over). */
export function stopPanGlide(window: Window) {
  const frame = glides.get(window);
  if (frame) window.cancelAnimationFrame(frame);
  glides.delete(window);
}

/**
 * Hand-panning of a scroll container: content follows the pointer, and a flick on release
 * keeps gliding with friction. Moves are applied as deltas so window re-anchoring done by
 * scroll handlers (edge extension) never fights the gesture.
 */
export function createPanSession(window: Window, scroller: HTMLElement, x: number, y: number, time: number) {
  stopPanGlide(window);
  let lastX = x;
  let lastY = y;
  let lastTime = time;
  let velocityX = 0;
  let velocityY = 0;

  function move(nextX: number, nextY: number, now: number) {
    const dx = nextX - lastX;
    const dy = nextY - lastY;
    const dt = Math.max(1, now - lastTime);
    velocityX = velocityX * 0.6 + (dx / dt) * 0.4;
    velocityY = velocityY * 0.6 + (dy / dt) * 0.4;
    lastX = nextX;
    lastY = nextY;
    lastTime = now;
    scroller.scrollLeft -= dx;
    scroller.scrollTop -= dy;
  }

  function release(now: number) {
    if (now - lastTime >= PAN_RELEASE_IDLE_MS) return;
    if (prefersReducedMotion(window) || typeof window.requestAnimationFrame !== 'function') return;
    let vx = velocityX;
    let vy = velocityY;
    let previous = performance.now();
    const step = (frameTime: number) => {
      const dt = Math.min(48, Math.max(1, frameTime - previous));
      previous = frameTime;
      scroller.scrollLeft -= vx * dt;
      scroller.scrollTop -= vy * dt;
      const decay = Math.pow(PAN_FRICTION, dt / 16.7);
      vx *= decay;
      vy *= decay;
      if (Math.hypot(vx, vy) > PAN_MIN_SPEED) glides.set(window, window.requestAnimationFrame(step));
      else glides.delete(window);
    };
    glides.set(window, window.requestAnimationFrame(step));
  }

  return { move, release };
}

/** Swallows the click the browser fires after a pan ends, so buttons under the pointer stay put. */
export function suppressNextClick(window: Window) {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('click', swallow, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
}
