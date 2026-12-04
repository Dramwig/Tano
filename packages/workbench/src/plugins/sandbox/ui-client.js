// SPDX-License-Identifier: Apache-2.0
const productSubscribers = new Set();
let theme;
const themeProperties = new Set();
function installProductTheme(value) {
  theme = Object.freeze({ ...value, ...(value.layout ? { layout: Object.freeze({ ...value.layout }) } : {}),
    shape: Object.freeze({ ...value.shape, tokens: Object.freeze({ ...value.shape.tokens }) }), tokens: Object.freeze({ ...value.tokens }) });
  document.documentElement.dataset.theme = theme.mode;
  document.documentElement.dataset.layout = theme.layout?.structure ?? 'continuous';
  document.documentElement.dataset.surface = theme.layout?.surface ?? 'flat';
  document.documentElement.dataset.shapeTheme = theme.shape.id;
  document.documentElement.style.setProperty('--layout-gap', `${theme.layout?.gap ?? 16}px`);
  document.documentElement.style.setProperty('--layout-page-width', `${theme.layout?.pageWidth ?? 880}px`);
  document.documentElement.style.colorScheme = theme.mode;
  for (const key of themeProperties) document.documentElement.style.removeProperty('--' + key);
  themeProperties.clear();
  for (const [key, value] of Object.entries(theme.tokens)) {
    document.documentElement.style.setProperty('--' + key, value);
    themeProperties.add(key);
  }
  for (const handler of productSubscribers) { try { handler(theme); } catch (error) { report(error); } }
}
const baseStyle = document.createElement('style');
baseStyle.textContent = 'body { color: var(--text); background: var(--paper); font-family: var(--font-ui); }';
document.head.prepend(baseStyle);
installProductTheme(initialTheme);
const tanoView = Object.freeze({
  ...kernelView,
  theme() { return theme; },
  onTheme(handler) {
    if (typeof handler !== 'function') throw new Error('主题订阅需要处理函数');
    productSubscribers.add(handler);
    queueMicrotask(() => { if (productSubscribers.has(handler)) { try { handler(theme); } catch (error) { report(error); } } });
    return () => productSubscribers.delete(handler);
  },
});
