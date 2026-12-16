import { getActivePinia } from 'pinia';
import { defineComponent, h, shallowRef, type Component } from 'vue';
import { useWorkbenchContributions } from '../shell/contributions/registry';

function contributedRegionComponent(regionId: string): Component {
  return defineComponent({
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      return () => {
        const pinia = getActivePinia();
        const region = pinia ? useWorkbenchContributions(pinia).get('regions', regionId) : undefined;
        return region ? h(region.component, attrs, slots) : null;
      };
    },
  });
}

export interface PreloadableComponent<T extends Component = Component> {
  component: T;
  preload: () => Promise<T>;
}

/**
 * Wraps a dynamic component import so callers can warm it up ahead of time
 * (on idle or hover/focus). Once resolved, subsequent mounts render
 * synchronously without an extra async tick or layout flash.
 */
export function preloadableAsyncComponent<T extends Component>(
  loader: () => Promise<{ default: T }>,
): PreloadableComponent<T> {
  let resolved: Component | null = null;
  let pending: Promise<T> | null = null;

  function preload(): Promise<T> {
    if (resolved) return Promise.resolve(resolved as T);
    if (!pending) {
      pending = loader()
        .then((mod) => {
          resolved = mod.default;
          return mod.default;
        })
        .catch((error) => {
          pending = null;
          throw error;
        });
    }
    return pending;
  }

  const component = defineComponent({
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      const current = shallowRef<Component | null>(null);
      if (resolved) {
        current.value = resolved;
      } else {
        void preload().then((loaded) => {
          current.value = loaded;
        });
      }
      return () => (current.value ? h(current.value, attrs, slots) : null);
    },
  }) as unknown as T;

  return { component, preload };
}

const appearancePage = preloadableAsyncComponent(
  () => import('./components/SettingsAppearancePage.vue'),
);
const documentAppearancePage = preloadableAsyncComponent(
  () => import('./components/SettingsDocumentAppearancePage.vue'),
);
const editingPage = preloadableAsyncComponent(
  () => import('./components/SettingsEditingPage.vue'),
);
const documentsPage = preloadableAsyncComponent(
  () => import('./components/SettingsDocumentsPage.vue'),
);
const workspacePage = preloadableAsyncComponent(
  () => import('./components/SettingsWorkspacePage.vue'),
);
const shortcutsPage = preloadableAsyncComponent(
  () => import('./components/ShortcutSettings.vue'),
);
const aboutPage = preloadableAsyncComponent(
  () => import('./components/SettingsAboutPage.vue'),
);

export const SettingsAppearancePage = appearancePage.component;
export const SettingsDocumentAppearancePage = documentAppearancePage.component;
export const SettingsEditingPage = editingPage.component;
export const AssistantSettings = contributedRegionComponent('settings-page-assistant');
export const SettingsSshPage = contributedRegionComponent('settings-page-ssh');
export const SettingsDocumentsPage = documentsPage.component;
export const SettingsWorkspacePage = workspacePage.component;
export const ShortcutSettings = shortcutsPage.component;
export const SettingsAboutPage = aboutPage.component;
export const SettingsPluginSurface = contributedRegionComponent('plugin-surface');

const pageLoaders: Record<string, () => Promise<Component>> = {
  appearance: appearancePage.preload,
  preferences: appearancePage.preload,
  'document-appearance': documentAppearancePage.preload,
  editing: editingPage.preload,
  documents: documentsPage.preload,
  workspace: workspacePage.preload,
  shortcuts: shortcutsPage.preload,
  about: aboutPage.preload,
};

export function preloadSettingsPage(pageId: string): Promise<void> {
  const loader = pageLoaders[pageId];
  if (!loader) return Promise.resolve();
  return loader().then(
    () => undefined,
    () => undefined,
  );
}

export function preloadAllSettingsPages(): Promise<void> {
  return Promise.all([
    appearancePage.preload(),
    documentAppearancePage.preload(),
    editingPage.preload(),
    documentsPage.preload(),
    workspacePage.preload(),
    shortcutsPage.preload(),
    aboutPage.preload(),
  ]).then(() => undefined);
}
