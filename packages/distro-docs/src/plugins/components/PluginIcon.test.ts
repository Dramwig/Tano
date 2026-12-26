// @vitest-environment jsdom
import '../../kernel-host/factory/distro-manifest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import { bundledPluginCatalog } from '@tano.page/workbench/plugins/catalog/plugin-catalog';
import PluginIcon from './PluginIcon.vue';

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

function renderIcon(id: string, props?: Record<string, unknown>) {
  const host = document.createElement('div');
  const app = createApp(() => h(PluginIcon, { id, ...props }));
  app.mount(host);
  const el = host.querySelector('.plugin-icon') as HTMLElement | null;
  const img = host.querySelector('img');
  const src = img?.getAttribute('src') ?? '';
  const background = el?.style.background ?? '';
  const classes = [...(el?.classList ?? [])];
  const unmount = () => app.unmount();
  return { src, background, classes, img, unmount };
}

describe('PluginIcon', () => {
  it('provides a dedicated icon for every bundled marketplace plugin', () => {
    const fallback = renderIcon('unknown-plugin-id');
    expect(fallback.src).toBeTruthy();
    expect(fallback.background).toBe('rgb(255, 255, 255)');
    fallback.unmount();

    const seen = new Map<string, string>();
    expect(bundledPluginCatalog.length).toBeGreaterThan(0);

    for (const entry of bundledPluginCatalog) {
      const rendered = renderIcon(entry.manifest.id);
      expect(rendered.src, `missing dedicated icon for marketplace plugin "${entry.manifest.id}"`).not.toBe(fallback.src);
      expect(seen.has(rendered.src), `duplicate icon for "${entry.manifest.id}" and "${seen.get(rendered.src)}"`).toBe(false);
      seen.set(rendered.src, entry.manifest.id);
      rendered.unmount();
    }
  });

  it('defaults to a white background and respects declared, transparent, or prop-overridden backgrounds', () => {
    const cases = [
      [renderIcon('charts'), 'rgb(255, 255, 255)', false],
      [renderIcon('github-importer'), 'rgb(24, 24, 27)', false],
      [renderIcon('theme-paper'), 'rgb(247, 239, 226)', false],
      [renderIcon('charts', { background: '#112233' }), 'rgb(17, 34, 51)', false],
      [renderIcon('charts', { background: 'transparent' }), 'transparent', true],
    ] as const;
    for (const [rendered, expectedBg, expectTransparent] of cases) {
      expect(rendered.background).toBe(expectedBg);
      expect(rendered.classes.includes('is-transparent')).toBe(expectTransparent);
      rendered.unmount();
    }
  });

  it('renders remote icon URLs and switches to darkSrc when dark theme is active', async () => {
    document.documentElement.dataset.theme = 'light';
    const rendered = renderIcon('remote-demo', {
      src: 'https://example.com/catalog/icons/light.svg',
      darkSrc: 'https://example.com/catalog/icons/dark.svg',
    });
    expect(rendered.img?.getAttribute('src')).toBe('https://example.com/catalog/icons/light.svg');
    expect(rendered.img?.getAttribute('crossorigin')).toBe('anonymous');

    document.documentElement.dataset.theme = 'dark';
    window.dispatchEvent(new Event('tano-theme-changed'));
    await nextTick();
    expect(rendered.img?.getAttribute('src')).toBe('https://example.com/catalog/icons/dark.svg');
    rendered.unmount();
  });
});
