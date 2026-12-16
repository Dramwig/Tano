// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { canonicalPluginJson, parsePluginPackage, parsePluginAppearance } from '@tano.page/protocol';

export function appearancePackage(id: string) {
  const path = 'examples/plugins/' + id;
  const source = JSON.parse(readFileSync(path + '/manifest.json', 'utf8'));
  const raw = readFileSync(`${path}/${id}-${source.version}.tano-plugin.json`, 'utf8');
  const pkg = parsePluginPackage(raw);
  it('ships the source declaration without code or runtime permissions', () => {
    expect(pkg.source).toBeUndefined();
    expect(pkg.manifest).toMatchObject({
      id, manifestVersion: 1, engines: { tano: '>=0.20.0' },
      platforms: ['desktop-local', 'desktop-online', 'web', 'mobile'],
    });
    expect(canonicalPluginJson(pkg)).toBe(raw.trimEnd());
    expect(pkg.assets?.icons ?? pkg.manifest.appearance?.icons).toEqual(source.appearance.icons);
    expect(pkg.manifest).not.toHaveProperty('permissions');
  });
  return pkg;
}

function luminance(hex: string) {
  return [1, 3, 5].reduce((sum, offset, i) => {
    const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i]! * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
}

function contrast(a: string, b: string) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function checkPalette(id: string) {
  const appearance = appearancePackage(id).manifest.appearance!;
  const color = appearance.colors![0]!;
  it.each(['light', 'dark'] as const)('meets AA for %s text and keeps folders visible', mode => {
    const palette = color[mode]!;
    for (const bg of ['paper', 'sidebar', 'surface', 'surface-raised'] as const) {
      expect(contrast(palette.text!, palette[bg]!)).toBeGreaterThanOrEqual(4.5);
    }
    const theme = appearance.icons![0]!;
    expect(theme.icons[theme.folder!]!.color).toBe('syntax-blue');
    expect(contrast(palette['syntax-blue']!, palette.sidebar!)).toBeGreaterThanOrEqual(3);
    expect(theme.fileExtensions!['table.json']).toBe('table');
    expect(theme.fileExtensions!.json).toBe('code');
  });
  it('rejects a malformed replacement color', () => {
    expect(() => parsePluginAppearance({ ...appearance, colors: [
      { ...color, light: { paper: 'url(unsafe)' } },
    ] })).toThrow();
  });
}
