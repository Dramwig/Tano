/**
 * Celebratory feedback for completing a task: a ripple ring plus a short
 * confetti burst rendered in a fixed overlay, so it survives the row leaving
 * the list. Purely decorative — never blocks input or storage writes.
 */
const PALETTE = ['var(--green)', '#3b82f6', '#f59e0b', '#e11d48', '#7c3aed', '#10b981'];
const EASE_OUT = 'cubic-bezier(0.16, 0.84, 0.3, 1)';

export function playCompletionBurst(anchor: Element) {
  const view = anchor.ownerDocument.defaultView;
  if (!view || typeof anchor.animate !== 'function') return;
  if (view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const doc = anchor.ownerDocument;
  const rect = anchor.getBoundingClientRect();
  if (!rect.width) return;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  const layer = doc.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    position: 'fixed', left: `${cx}px`, top: `${cy}px`, width: '0', height: '0',
    pointerEvents: 'none', zIndex: '2147483000', overflow: 'visible',
  });
  doc.body.append(layer);

  const animations: Animation[] = [];
  const ring = doc.createElement('span');
  Object.assign(ring.style, {
    position: 'absolute', left: '-9px', top: '-9px', width: '18px', height: '18px',
    borderRadius: '50%', border: '2px solid var(--green)', boxSizing: 'border-box',
  });
  layer.append(ring);
  animations.push(ring.animate(
    [{ transform: 'scale(0.6)', opacity: 0.9 }, { transform: 'scale(2.4)', opacity: 0 }],
    { duration: 520, easing: EASE_OUT, fill: 'forwards' },
  ));

  const count = 16;
  for (let i = 0; i < count; i++) {
    const piece = doc.createElement('span');
    const kind = i % 3; // 0 dot, 1 confetti strip, 2 sparkle
    const size = kind === 0 ? 4 + Math.random() * 2 : kind === 1 ? 6 : 5;
    const color = PALETTE[i % PALETTE.length]!;
    Object.assign(piece.style, {
      position: 'absolute',
      left: `${-size / 2}px`,
      top: `${-size / 2}px`,
      width: `${size}px`,
      height: kind === 1 ? '2.5px' : `${size}px`,
      borderRadius: kind === 0 ? '50%' : kind === 1 ? '1px' : '1px',
      background: color,
      clipPath: kind === 2 ? 'polygon(50% 0, 62% 38%, 100% 50%, 62% 62%, 50% 100%, 38% 62%, 0 50%, 38% 38%)' : '',
      transform: kind === 2 ? 'scale(1.6)' : '',
    });
    layer.append(piece);
    const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
    const distance = 20 + Math.random() * 18;
    const dx = Math.cos(angle) * distance;
    const dy = Math.sin(angle) * distance;
    const spin = (Math.random() - 0.5) * 540;
    const scale = kind === 2 ? 1.6 : 1;
    animations.push(piece.animate(
      [
        { transform: `translate(0, 0) rotate(0deg) scale(${scale * 0.4})`, opacity: 1, easing: EASE_OUT },
        { transform: `translate(${dx}px, ${dy}px) rotate(${spin * 0.7}deg) scale(${scale})`, opacity: 1, offset: 0.5, easing: 'cubic-bezier(0.4, 0, 0.8, 0.6)' },
        { transform: `translate(${dx * 1.1}px, ${dy * 1.1 + 14}px) rotate(${spin}deg) scale(${scale * 0.35})`, opacity: 0 },
      ],
      { duration: 760 + Math.random() * 280, delay: 40 + Math.random() * 70, easing: 'linear', fill: 'forwards' },
    ));
  }

  void Promise.allSettled(animations.map(a => a.finished)).then(() => layer.remove());
  view.setTimeout(() => layer.remove(), 1600);
}
