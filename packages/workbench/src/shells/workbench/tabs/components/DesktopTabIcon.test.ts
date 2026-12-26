// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, markRaw, nextTick, reactive, type App } from 'vue';
import { Globe } from 'lucide-vue-next';
import DesktopTabIcon from './DesktopTabIcon.vue';
import type { DocumentTab } from '../../../../shell/contracts/workbench-session';

describe('DesktopTabIcon', () => {
  let app: App | undefined;
  let root: HTMLDivElement | undefined;

  afterEach(() => {
    app?.unmount();
    root?.remove();
    app = undefined;
    root = undefined;
  });

  it('renders view iconUrl as an image, falls back to icon on error, and retries when iconUrl changes', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const tab = reactive<DocumentTab>({
      id: 'browser:1',
      path: '',
      blank: false,
      graph: false,
      plugins: false,
      calendar: false,
      attachmentPreview: false,
      view: {
        id: 'browser:1',
        label: 'ChatGPT',
        icon: markRaw(Globe),
        iconUrl: 'https://chatgpt.com/favicon.ico',
      },
    });

    root = document.createElement('div');
    document.body.appendChild(root);
    app = createApp({
      render: () => h(DesktopTabIcon, { tab }),
    });
    app.use(pinia);
    app.mount(root);

    const img = root.querySelector('img.desktop-tab-icon-image') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('https://chatgpt.com/favicon.ico');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');

    img?.dispatchEvent(new Event('error'));
    await nextTick();
    expect(root.querySelector('img.desktop-tab-icon-image')).toBeNull();
    expect(root.querySelector('svg.desktop-tab-icon')).not.toBeNull();

    tab.view = {
      ...tab.view!,
      iconUrl: 'data:image/png;base64,iVBORw0KGgo=',
    };
    await nextTick();
    const updatedImg = root.querySelector('img.desktop-tab-icon-image') as HTMLImageElement | null;
    expect(updatedImg).not.toBeNull();
    expect(updatedImg?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
  });
});
