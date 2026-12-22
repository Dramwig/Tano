import { watchEffect } from 'vue';
import { createPinia } from 'pinia';
import { initializeLocaleSync, initializeUiLocale, t, uiLocale } from '@tano.page/workbench/i18n';
import { configureWorkbench, createLocalExtensions } from '@tano.page/workbench/runtime';
import { NativeAdapter, UnifiedSpaceAdapter, native } from '@tano.page/workspace/adapter';
import { markdownDemoLocaleFromPath } from '@tano.page/workspace/markdown-demo-routes';
import { initializePlatform, mobile } from '@tano.page/workbench/platform';
import '@tano.page/workbench/styles.css';
import '@tano.page/editor/layered.css';
import { HttpPluginCatalog } from '@tano.page/workbench/plugins/catalog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { startDocumentPrintWindow } from '@tano.page/distro-docs/print-window';
import { showWatchdogRecovery, startMainWebviewHeartbeat } from './distro/watchdog';
import { isFeatureEnabled } from '@tano.page/workbench/features';

export async function start(signal?: AbortSignal) {
  await initializeUiLocale();
  signal?.throwIfAborted();
  if (await startDocumentPrintWindow(signal)) return;
  // Catalogs are ready; native cross-window subscription
  // must not hold up mounting the workbench.
  void initializeLocaleSync(native);
  await initializePlatform();
  signal?.throwIfAborted();
  const windowLabel = native && !mobile ? getCurrentWindow().label : '';
  const watchdogRecovery = await startMainWebviewHeartbeat({ native, mobile, label: windowLabel }, document, signal);
  signal?.throwIfAborted();
  const standalone = windowLabel.startsWith('file-');
  const eligible = !mobile && (!native || windowLabel === 'main') && !watchdogRecovery &&
    !/^\/(?:zh-cn|en-us)\/demo\/?$/.test(window.location.pathname) &&
    !new URLSearchParams(window.location.search).has('distro');
  const device = eligible && isFeatureEnabled('composableDistro')
    ? await import('./distro/composable').then(module => module.openDeviceComposition(native, signal))
    : undefined;
  if (device === 'review-upgrade') return;
  const [view, desktopFrame, storage] = await Promise.all([
    device ? import('./distro/CompositionRoot.vue')
      : standalone ? import('./StandaloneFile.vue')
      : windowLabel === 'main' ? import('./WorkspaceShell.vue') : import('@tano.page/distro-docs'),
    native
      ? import('@tano.page/workbench/desktop-window')
      : null,
    device ? device.storage : native
      ? { adapter: mobile ? new NativeAdapter() : new UnifiedSpaceAdapter() }
      : import('@tano.page/workspace/markdown-demo').then(({ createMarkdownDemo }) =>
        createMarkdownDemo(markdownDemoLocaleFromPath(window.location.pathname) ?? 'zh-cn')),
  ]);
  // A timed-out startup must not replace the recovery UI when imports finish late.
  signal?.throwIfAborted();
  const locale = markdownDemoLocaleFromPath(window.location.pathname) ?? 'zh-cn';
  const extensions = createLocalExtensions();
  const catalogUrl = import.meta.env.VITE_TANO_PLUGIN_CATALOG_URL?.trim();
  const plugins = catalogUrl ? { catalog: new HttpPluginCatalog(catalogUrl) } : {};
  const runtime = { ...storage, native, mobile, plugins, extensions: () => extensions };
  const startTitleEffect = () => watchEffect(() => {
    document.documentElement.lang = uiLocale.value;
    document.title = native
      ? t('Tano / 同页 — 本地工作区')
      : locale === 'en-us' ? 'Tano — English Markdown demo' : 'Tano / 同页 — 中文 Markdown 演示';
  });
  const { bootKernelWorkbench } = await import('@tano.page/distro-docs/kernel-host');
  signal?.throwIfAborted();
  const root = document.getElementById('app');
  if (!root) throw new Error('找不到工作台根元素');
  const booted = await bootKernelWorkbench({
    composition: device?.composition,
    root,
    view: view.default,
    desktopFrame: native && !mobile ? desktopFrame!.default : undefined,
    native,
    mobile,
    locale: uiLocale.value,
    enableSandbox: !mobile && (!native || windowLabel === 'main'),
    desktopWindow: native ? getCurrentWindow() : undefined,
    adapter: storage.adapter,
    watchdogRecovery,
    signal,
    startTitleEffect,
    configurePinia(kernelOptions) {
      return configureWorkbench(createPinia(), { ...runtime, ...kernelOptions });
    },
  });
  if (booted.recovered) return;
  if (import.meta.env.DEV) {
    const devTools = Object.freeze({
      list: booted.listModules,
      load: booted.loadModule,
      unload: booted.unloadModule,
    });
    Object.defineProperty(window, '__TANO_FACTORY_MODULES__', { value: devTools, configurable: true });
  }
  if (watchdogRecovery) showWatchdogRecovery(document);
}
