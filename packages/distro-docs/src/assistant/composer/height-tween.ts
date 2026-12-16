import { MOTION_DURATION, spring } from '@tano.page/editor/motion';

function reducedMotion(element: Element) {
  return element.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * Animate an element from `from` (what was on screen) to the height it lays
 * out at now. Passing the in-flight animation lets a new change continue from
 * the current visual height instead of jumping. Returns the settled height.
 */
export function tweenHeight(element: HTMLElement, from: number, current?: Animation): { to: number; animation?: Animation } {
  current?.cancel();
  const to = element.getBoundingClientRect().height;
  if (!from || Math.abs(to - from) < 0.5 || typeof element.animate !== 'function' || reducedMotion(element)) return { to };
  const overflow = element.style.overflow;
  element.style.overflow = 'hidden';
  const animation = element.animate([{ height: `${from}px` }, { height: `${to}px` }], {
    duration: MOTION_DURATION.smooth,
    easing: spring('smooth'),
  });
  const settle = () => { element.style.overflow = overflow; };
  animation.onfinish = settle;
  animation.oncancel = settle;
  return { to, animation };
}

/** Whether a tween is still moving, so the next one should start mid-flight. */
export function tweening(animation?: Animation): animation is Animation {
  return !!animation && animation.playState === 'running';
}

/**
 * Keep `outer` following the natural height of its first child. The child is
 * never constrained, so observing it does not feed back into the animation.
 */
export function followContentHeight(outer: HTMLElement): () => void {
  const inner = outer.firstElementChild as HTMLElement | null;
  const Observer = outer.ownerDocument.defaultView?.ResizeObserver;
  if (!inner || !Observer) return () => {};
  let innerHeight = inner.offsetHeight;
  let settledHeight = outer.getBoundingClientRect().height;
  let animation: Animation | undefined;
  const observer = new Observer(() => {
    const height = inner.offsetHeight;
    if (Math.abs(height - innerHeight) < 0.5) return;
    innerHeight = height;
    const from = tweening(animation) ? outer.getBoundingClientRect().height : settledHeight;
    const result = tweenHeight(outer, from, animation);
    settledHeight = result.to;
    animation = result.animation;
  });
  observer.observe(inner);
  return () => { observer.disconnect(); animation?.cancel(); };
}
