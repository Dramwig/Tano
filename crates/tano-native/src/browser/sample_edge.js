// SPDX-License-Identifier: Apache-2.0
// Evaluated in the child document. Return only opaque sRGB samples, never page content.
(() => {
  if (document.readyState === 'loading' || innerWidth < 4 || innerHeight < 5) return null;
  const background = (node) => {
    const style = getComputedStyle(node);
    if (style.backgroundImage !== 'none' || style.opacity !== '1') return null;
    // Transparent layers let us continue. Do not guess the colour of images or blends.
    if (/^rgba\(\d+, \d+, \d+, 0\)$/.test(style.backgroundColor)) return undefined;
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(style.backgroundColor);
    return rgb ? [+rgb[1], +rgb[2], +rgb[3]] : null;
  };
  const sample = (y) => {
    let node = document.elementFromPoint(2, y);
    for (let depth = 0; node && depth < 48; depth++, node = node.parentElement) {
      if (/^(IMG|VIDEO|CANVAS|IFRAME|OBJECT|EMBED|SVG)$/i.test(node.tagName)) return null;
      const color = background(node);
      if (color !== undefined) return color;
      // At the outer margin, the body's background can paint the transparent root.
      if (node === document.documentElement && document.body) return background(document.body) ?? null;
    }
    return null;
  };
  return [1, 3, 5, 7, 9].map(i => sample(Math.floor(innerHeight * i / 10)));
})();
