// SPDX-License-Identifier: Apache-2.0
import type { ITheme } from '@xterm/xterm';

export interface TerminalThemeInputs {
  mode?: 'light' | 'dark';
  background?: string;
  foreground?: string;
  scrollbarThumb?: string;
  scrollbarHover?: string;
}

const LIGHT_ANSI_PALETTE = {
  black: '#24292f',
  red: '#cf222e',
  green: '#116329',
  yellow: '#8a5700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#0e7490',
  white: '#57606a',
  brightBlack: '#656d76',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#9a6700',
  brightBlue: '#0550ae',
  brightMagenta: '#6639ba',
  brightCyan: '#1b7c83',
  brightWhite: '#1f2328',
} as const;

const DARK_ANSI_PALETTE = {
  black: '#484f58',
  red: '#f85149',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39c5cf',
  white: '#d0d7de',
  brightBlack: '#8b949e',
  brightRed: '#ff7b72',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#f0f6fc',
} as const;

export function parseRgbColor(color: string): [number, number, number] | null {
  const value = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
  if (hex) {
    const raw = hex[1];
    if (raw.length === 3) {
      return [
        parseInt(raw[0] + raw[0], 16),
        parseInt(raw[1] + raw[1], 16),
        parseInt(raw[2] + raw[2], 16),
      ];
    }
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16),
    ];
  }

  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }

  return null;
}

export function relativeLuminance(rgb: [number, number, number]): number {
  const linear = rgb.map((channel) => {
    const srgb = Math.max(0, Math.min(255, channel)) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(colorA: string, colorB: string): number | null {
  const rgbA = parseRgbColor(colorA);
  const rgbB = parseRgbColor(colorB);
  if (!rgbA || !rgbB) return null;
  const lumA = relativeLuminance(rgbA);
  const lumB = relativeLuminance(rgbB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

export function isDarkThemeBackground(background: string | undefined, mode?: 'light' | 'dark'): boolean {
  if (background) {
    const rgb = parseRgbColor(background);
    if (rgb) {
      return relativeLuminance(rgb) < 0.2;
    }
  }
  return mode === 'dark';
}

export function buildTerminalTheme(inputs: TerminalThemeInputs = {}): ITheme {
  const isDark = isDarkThemeBackground(inputs.background, inputs.mode);
  const background = inputs.background?.trim() || (isDark ? '#1f1f1e' : '#ffffff');
  const foreground = inputs.foreground?.trim() || (isDark ? '#d8d7d4' : '#1f2328');
  const scrollbarThumb = inputs.scrollbarThumb?.trim() || (isDark ? '#4f4e4b' : '#d3d2ce');
  const scrollbarHover = inputs.scrollbarHover?.trim() || (isDark ? '#6b6a66' : '#787774');
  const ansi = isDark ? DARK_ANSI_PALETTE : LIGHT_ANSI_PALETTE;

  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: isDark ? 'rgba(88, 166, 255, 0.28)' : 'rgba(9, 105, 218, 0.22)',
    scrollbarSliderBackground: scrollbarThumb,
    scrollbarSliderHoverBackground: scrollbarHover,
    scrollbarSliderActiveBackground: scrollbarHover,
    ...ansi,
    ...(isDark ? {} : { brightWhite: foreground }),
  };
}
