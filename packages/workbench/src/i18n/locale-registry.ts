import { loadAssistantLocale } from '@tano.page/protocol/assistant-language';

/** One registration per language, including small recovery copy and lazy catalogs. */
export const localeRegistry = [
  { value: 'zh-CN', label: '简体中文', language: 'Simplified Chinese',
    startup: { opening: '正在打开同页...', loading: '正在加载工作台，首次启动可能需要一些时间', retry: '重新加载', failure: '无法打开同页', timeout: '打开同页超时，工作台加载已超过 30 秒，请重新加载。' },
    loadMessages: async () => ({}),
    loadIcons: async () => ({}),
    loadAssistant: () => loadAssistantLocale('zh-CN'),
    loadPlurals: async () => ({}),
  },
  { value: 'en-US', label: 'English', language: 'English',
    startup: { opening: 'Opening Tano...', loading: 'Loading the workbench. The first launch may take a moment.', retry: 'Reload', failure: 'Unable to open Tano', timeout: 'Opening Tano timed out after 30 seconds. Please reload.' },
    loadMessages: () => import('./locales/en-US.json').then(module => module.default),
    loadIcons: () => import('./locales/icon-labels-en.json').then(module => module.default),
    loadAssistant: () => loadAssistantLocale('en-US'),
    loadPlurals: () => import('./locales/plurals-en-US.json').then(module => module.default),
  },
  { value: 'zh-TW', label: '繁體中文', language: 'Traditional Chinese',
    startup: { opening: '正在開啟同頁...', loading: '正在載入工作臺，首次啟動可能需要一些時間', retry: '重新載入', failure: '無法開啟同頁', timeout: '開啟同頁已超過 30 秒，請重新載入。' },
    loadMessages: () => import('./locales/zh-TW.json').then(module => module.default),
    loadIcons: () => import('./locales/icon-labels-zh-TW.json').then(module => module.default),
    loadAssistant: () => loadAssistantLocale('zh-TW'),
    loadPlurals: async () => ({}),
  },
  { value: 'ja-JP', label: '日本語', language: 'Japanese',
    startup: { opening: 'Tano を開いています...', loading: 'ワークスペースを読み込んでいます。初回起動には時間がかかることがあります。', retry: '再読み込み', failure: 'Tano を開けませんでした', timeout: 'Tano の起動が 30 秒でタイムアウトしました。再読み込みしてください。' },
    loadMessages: () => import('./locales/ja-JP.json').then(module => module.default),
    loadIcons: () => import('./locales/icon-labels-ja-JP.json').then(module => module.default),
    loadAssistant: () => loadAssistantLocale('ja-JP'),
    loadPlurals: async () => ({}),
  },
  { value: 'es-ES', label: 'Español', language: 'Spanish',
    startup: { opening: 'Abriendo Tano...', loading: 'Cargando el espacio de trabajo. El primer inicio puede tardar un momento.', retry: 'Recargar', failure: 'No se pudo abrir Tano', timeout: 'Tano no se ha abierto en 30 segundos. Recarga la página.' },
    loadMessages: () => import('./locales/es-ES.json').then(module => module.default),
    loadIcons: () => import('./locales/icon-labels-es-ES.json').then(module => module.default),
    loadAssistant: () => loadAssistantLocale('es-ES'),
    loadPlurals: () => import('./locales/plurals-es-ES.json').then(module => module.default),
  },
  { value: 'de-DE', label: 'Deutsch', language: 'German',
    startup: { opening: 'Tano wird geöffnet...', loading: 'Der Arbeitsbereich wird geladen. Der erste Start kann einen Moment dauern.', retry: 'Neu laden', failure: 'Tano konnte nicht geöffnet werden', timeout: 'Tano konnte innerhalb von 30 Sekunden nicht geöffnet werden. Bitte neu laden.' },
    loadMessages: () => import('./locales/de-DE.json').then(module => module.default),
    loadIcons: () => import('./locales/icon-labels-de-DE.json').then(module => module.default),
    loadAssistant: () => loadAssistantLocale('de-DE'),
    loadPlurals: () => import('./locales/plurals-de-DE.json').then(module => module.default),
  },
] as const;
export type UiLocale = typeof localeRegistry[number]['value'];
export const uiLocales = localeRegistry.map(locale => locale.value);
export const uiLocaleOptions = localeRegistry;
export function localeDefinition(locale: UiLocale) { return localeRegistry.find(entry => entry.value === locale)!; }

// Keep locale JSON edits from cascading HMR reloads into DesktopWindow / App roots.
if (import.meta.hot) {
  import.meta.hot.accept();
}
