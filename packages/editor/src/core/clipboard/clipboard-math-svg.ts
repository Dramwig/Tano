import * as mathjaxMod from 'mathjax-full/js/mathjax.js';
import * as texMod from 'mathjax-full/js/input/tex.js';
import * as svgMod from 'mathjax-full/js/output/svg.js';
import * as liteAdaptorMod from 'mathjax-full/js/adaptors/liteAdaptor.js';
import * as htmlHandlerMod from 'mathjax-full/js/handlers/html.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js';
import 'mathjax-full/js/input/tex/configmacros/ConfigMacrosConfiguration.js';
import 'mathjax-full/js/input/tex/color/ColorConfiguration.js';
import 'mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js';
import 'mathjax-full/js/input/tex/cancel/CancelConfiguration.js';
import 'mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js';
import 'mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js';

/**
 * Resolve a CommonJS export from a module namespace object.
 * Under Vite dev mode with pinned `@tano.page/editor` packages, esbuild wraps
 * `mathjax-full/js/*.js` CJS modules as `export default require_xxx()`, so
 * static named imports fail at link time while namespace + `.default` fallback
 * works in Node/Vitest, Rollup builds, and Vite dev mode alike.
 */
export function resolveMathJaxExport<T extends object, K extends keyof T>(
  mod: T & { default?: Partial<T> },
  key: K,
): T[K] {
  const value = (mod as Partial<T>)[key] ?? mod.default?.[key];
  if (value === undefined) throw new Error(`Missing MathJax export: ${String(key)}`);
  return value;
}

type LiteAdaptorInstance = ReturnType<typeof liteAdaptorMod.liteAdaptor>;
let adaptor: LiteAdaptorInstance | undefined;

function ensureAdaptor(): LiteAdaptorInstance {
  if (!adaptor) {
    const createAdaptor = resolveMathJaxExport(liteAdaptorMod, 'liteAdaptor');
    const registerHtml = resolveMathJaxExport(htmlHandlerMod, 'RegisterHTMLHandler');
    adaptor = createAdaptor();
    registerHtml(adaptor);
  }
  return adaptor;
}

/** Standalone SVG paths work without editor CSS, fonts or an image service. */
export function clipboardMathSVG(source: string, display: boolean): string {
  const mathjax = resolveMathJaxExport(mathjaxMod, 'mathjax');
  const TeX = resolveMathJaxExport(texMod, 'TeX');
  const SVG = resolveMathJaxExport(svgMod, 'SVG');
  const currentAdaptor = ensureAdaptor();
  // A fresh input context prevents macros and equation tags leaking between copies.
  const input = new TeX({
    packages: ['base', 'ams', 'newcommand', 'configmacros', 'color', 'boldsymbol', 'cancel', 'mathtools', 'textmacros'],
    maxBuffer: 10000,
    maxMacros: 1000,
    formatError: (_jax: unknown, error: Error) => { throw new Error(`无法转换公众号公式：${error.message}`); },
  });
  const renderer = mathjax.document('', { InputJax: input, OutputJax: new SVG({ fontCache: 'none' }) });
  const result = renderer.convert(source, { display, em: 16, ex: 8, containerWidth: 640 });
  return currentAdaptor.outerHTML(result);
}
