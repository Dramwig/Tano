import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { initializeLocaleSync, initializeUiLocale, t, uiLocale } from '@tano/workbench/i18n';
import { watchEffect } from 'vue';
import { configureWorkbench, createLocalExtensions } from '@tano/workbench/runtime';
import { NativeAdapter, native } from '@tano/workbench/adapter';
import { markdownDemoLocaleFromPath } from '@tano/workbench/markdown-demo-routes';
import { initializePlatform, mobile } from '@tano/workbench/platform';
import '@tano/workbench/styles.css';
import { HttpPluginCatalog } from '@tano/workbench/plugins/catalog';
import { createNativePluginConnections, createNativePluginServices } from '@tano/workbench/plugins/native';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { startDocumentPrintWindow } from '@tano/workbench/print-window';
import { isFeatureEnabled } from '@tano/workbench/features';
import { showWatchdogRecovery, startMainWebviewHeartbeat } from './distro/watchdog';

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
  const [view, desktopFrame, storage] = await Promise.all([
    standalone ? import('./StandaloneFile.vue')
      : windowLabel === 'main' ? import('./WorkspaceShell.vue') : import('@tano/workbench'),
    native
      ? import('@tano/workbench/desktop-window')
      : null,
    native
      ? { adapter: new NativeAdapter() }
      : import('@tano/workbench/markdown-demo').then(({ createMarkdownDemo }) =>
        createMarkdownDemo(markdownDemoLocaleFromPath(window.location.pathname) ?? 'zh-cn')),
  ]);
  // A timed-out startup must not replace the recovery UI when imports finish late.
  signal?.throwIfAborted();
  const locale = markdownDemoLocaleFromPath(window.location.pathname) ?? 'zh-cn';
  const extensions = createLocalExtensions();
  const catalogUrl = import.meta.env.VITE_TANO_PLUGIN_CATALOG_URL?.trim();
  const plugins = { ...(catalogUrl ? { catalog: new HttpPluginCatalog(catalogUrl) } : {}),
    ...(native && !mobile ? { native: createNativePluginServices(), connections: createNativePluginConnections() } : {}) };
  const runtime = { ...storage, native, mobile, plugins, extensions: () => extensions };
  const startTitleEffect = () => watchEffect(() => {
    document.documentElement.lang = uiLocale.value;
    document.title = native
      ? t('Tano / 同页 — 本地工作区')
      : locale === 'en-us' ? 'Tano — English Markdown demo' : 'Tano / 同页 — 中文 Markdown 演示';
  });
  if (isFeatureEnabled('agentKernel')) {
    const [
      { createKernel }, { createTanoWorkbenchModule }, { tanoRecoveryCopy },
      { createFactoryModuleLoader }, { useWorkbenchContributions }, { useWorkspaceStore },
    ] = await Promise.all([
      import('@tano/kernel'),
      import('./distro/tano-workbench-module'),
      import('./distro/recovery-copy'),
      import('./distro/factory/modules'),
      import('@tano/workbench/distro'),
      import('@tano/workbench/stores/workspace'),
    ]);
    signal?.throwIfAborted();
    const root = document.getElementById('app');
    if (!root) throw new Error('找不到工作台根元素');
    const recoveryCopy = tanoRecoveryCopy(uiLocale.value);
    const sandbox = !mobile && (!native || windowLabel === 'main')
      ? (await import('./distro/kernel/client-kernel')).createClientKernel(native, recoveryCopy)
      : undefined;
    signal?.throwIfAborted();
    const kernel = sandbox?.kernel ?? createKernel({ recoveryCopy });
    const pinia = configureWorkbench(createPinia(), {
      ...runtime,
      contributionLoading: 'kernel',
      ...(sandbox && { kernel: sandbox.bridge }),
    });
    const registry = useWorkbenchContributions(pinia);
    const contributionContext = { pinia, store: useWorkspaceStore(pinia), native, mobile };
    const modules = createFactoryModuleLoader(kernel, registry, contributionContext, {
      conversation: sandbox?.conversation,
      onError(id, error) { console.error('Failed to load factory contribution module', id, error); },
    });
    let mountWorkbench: (() => void) | undefined;
    const clearEnable = registry.setEnableGroup(id => modules.load('tano.' + id));
    kernel.attachRoot(root);
    const workbench = createTanoWorkbenchModule({
      view: view.default, desktopFrame: native && !mobile ? desktopFrame!.default : undefined,
      pinia, startTitleEffect,
      contributions: { registry, context: contributionContext },
      sandboxWorkbench: sandbox?.workbenchContributions,
      deferRender(mount) { mountWorkbench = mount; },
      ...(sandbox && { workspaceSource: sandbox.workspaceSource(pinia, storage.adapter) }),
    });
    const unload = async () => {
      clearEnable();
      await modules.stop();
      await kernel.unload(workbench.manifest.id);
    };
    const abort = () => { void unload().catch(console.error); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      try {
        await kernel.load(workbench);
        await modules.start(signal);
        signal?.throwIfAborted();
        if (!mountWorkbench) throw new Error('Workbench root surface did not initialize');
        mountWorkbench();
      } catch (error) {
        signal?.throwIfAborted();
        await kernel.enterRecovery(error, signal);
        return;
      }
      signal?.throwIfAborted();
      await nextTick();
      signal?.throwIfAborted();
      sandbox?.restore(watchdogRecovery);
      if (import.meta.env.DEV) {
        const devTools = Object.freeze({ list: modules.list, load: modules.load, unload: modules.unload });
        Object.defineProperty(window, '__TANO_FACTORY_MODULES__', { value: devTools, configurable: true });
      }
    } catch (error) {
      await unload();
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
    if (watchdogRecovery) showWatchdogRecovery(document);
    return;
  }
  const pinia = configureWorkbench(createPinia(), runtime);
  startTitleEffect();
  const app = native && !mobile
    ? createApp(desktopFrame!.default, { view: view.default })
    : createApp(view.default);
  app.use(pinia).mount('#app');
  await nextTick();
  if (watchdogRecovery) showWatchdogRecovery(document);
}
