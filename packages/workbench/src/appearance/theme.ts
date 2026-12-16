import { appearanceVersion, themeTokenNames, themeColorTokens, themeRadiusTokens, themeSpaceTokens, type ColorThemeDefinition, type ThemeTokens, type ShapeTokens, type LayoutThemeDefinition, type ShapeThemeDefinition } from '@tano.page/protocol';
// Legacy v2 shapes may declare fonts or shadows. Accept the package for schema compatibility,
// but keep typography under font settings and shadows under material rather than component shape.
const componentShapeTokens = [...themeRadiusTokens, ...themeSpaceTokens];
export const THEME_STYLE_ID = 'tano-theme-tokens';
export type ThemePreference = 'light' | 'dark' | 'system';
export interface ResolvedTheme {
  version: typeof appearanceVersion;
  mode: 'light' | 'dark';
  tokens: Readonly<ThemeTokens>;
  layout?: Readonly<LayoutThemeDefinition>;
  shape: Readonly<{ id: string; label: string; tokens: Readonly<ShapeTokens> }>;
}
export const themeChangedEvent = 'tano-theme-changed';
let currentPreference: ThemePreference = 'system';
type ColorAppearance = Pick<ColorThemeDefinition, 'light' | 'dark'> & { id?: string };
let appearance: ColorAppearance = { light: {}, dark: {} };
let layout: LayoutThemeDefinition | undefined;
let shape: ShapeThemeDefinition | undefined;

function writeThemeStyle(resolved: ResolvedTheme['mode'], tokens: Record<string, string>): void {
  if (typeof document === 'undefined' || !document.head) return;
  const declarations = Object.entries(tokens)
    .map(([key, value]) => `--${key}: ${value};`)
    .join(' ');
  let style = document.getElementById(THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!declarations) {
    style?.remove();
    return;
  }
  const css = `:root[data-theme="${resolved}"] { ${declarations} }`;
  if (!style) {
    style = document.createElement('style');
    style.id = THEME_STYLE_ID;
    style.textContent = css;
    const overlayStyle = document.head.querySelector('style[data-tano-overlay-style], #tano-workbench-overlay-style');
    if (overlayStyle) document.head.insertBefore(style, overlayStyle);
    else document.head.appendChild(style);
  } else if (style.textContent !== css) {
    style.textContent = css;
  }
}

/** Only validated contract tokens reach the host. Empty maps restore built-in CSS. */
/** `material` is a host-drawn card material (e.g. builtin:raised, builtin:paper, builtin:frost, builtin:liquid); undefined is the flat default. */
export function applyAppearance(value?: ColorAppearance, layoutValue?: LayoutThemeDefinition, shapeValue?: ShapeThemeDefinition, mode = currentPreference, material?: string): void {
  appearance = value ?? { light: {}, dark: {} };
  layout = layoutValue ? { ...layoutValue } : undefined;
  shape = shapeValue ? { ...shapeValue, tokens: Object.fromEntries(componentShapeTokens.flatMap(key =>
    shapeValue.tokens[key] === undefined ? [] : [[key, shapeValue.tokens[key]]])) } : undefined;
  const root = document.documentElement;
  root.dataset.layout = layout?.structure ?? 'continuous';
  root.dataset.surface = layout?.surface ?? 'flat';
  root.dataset.layoutTheme = layout?.id ?? 'builtin:tano';
  root.dataset.shapeTheme = shape?.id ?? 'builtin:tano';
  if (material) root.dataset.material = material; else delete root.dataset.material;
  for (const [key, value] of [['layout-gap', layout ? `${layout.gap ?? 16}px` : undefined],
    ['layout-page-width', layout ? `${layout.pageWidth ?? 880}px` : undefined]]) {
    if (value) root.style.setProperty(`--${key}`, value);
    else root.style.removeProperty(`--${key}`);
  }
  document.documentElement.dataset.colorTheme = value?.id ?? 'builtin:tano';
  applyTheme(mode);
}

export function resolvedTheme(): ResolvedTheme {
  const styles = getComputedStyle(document.documentElement);
  return { version: appearanceVersion, mode: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    ...(layout ? { layout: { ...layout } } : {}),
    shape: shape ? { ...shape, tokens: { ...shape.tokens } } : { id: 'builtin:tano', label: '标准圆角', tokens: {} },
    tokens: Object.fromEntries(themeTokenNames.map(key => [key, styles.getPropertyValue(`--${key}`).trim()]).filter(([, value]) => value)) };
}

export function parseThemePreference(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/** A single-mode color theme constrains rendering without overwriting the user's preference. */
export function fixedColorMode(value?: Pick<ColorThemeDefinition, 'light' | 'dark'>): 'light' | 'dark' | undefined {
  if (value?.light !== undefined && value.dark === undefined) return 'light';
  if (value?.dark !== undefined && value.light === undefined) return 'dark';
}

/** Startup and workspace rendering use the same user-level mode. */
export function readThemePreference(principal = 'device'): ThemePreference {
  try {
    return parseThemePreference(JSON.parse(window.localStorage.getItem(`tano.appearance.v2.${encodeURIComponent(principal)}.user`) ?? 'null')?.mode);
  } catch {
    return 'system';
  }
}

export function resolveThemeMode(preference: ThemePreference, color?: ColorAppearance): ResolvedTheme['mode'] {
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false;
  return fixedColorMode(color) ?? (preference === 'system' ? (prefersDark ? 'dark' : 'light') : preference);
}

export function applyTheme(preference: ThemePreference): void {
  currentPreference = preference;
  const resolved = resolveThemeMode(preference, appearance);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  const colors = appearance[resolved] ?? {};
  const tokens = { ...Object.fromEntries(themeColorTokens.flatMap(key => colors[key] === undefined ? [] : [[key, colors[key]]])),
    ...Object.fromEntries(componentShapeTokens.flatMap(key => shape?.tokens[key] === undefined ? [] : [[key, shape.tokens[key]]])) };
  writeThemeStyle(resolved, tokens);
  window.dispatchEvent(new Event(themeChangedEvent));
}
