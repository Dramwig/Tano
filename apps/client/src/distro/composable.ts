// SPDX-License-Identifier: Apache-2.0
import { isFeatureEnabled } from '@tano.page/workbench/features';
import {
  createBrowserProfileBackend, createCompositionSession, createDesktopProfileBackend,
  createProfileStore, readUpgradeSnapshot, type CompositionRuntime,
} from '@tano.page/workbench/distro/composition';
import { composeDocumentSuites, documentBaseModules, tanoWorkbenchDistroManifest } from '@tano.page/distro-docs/distro-manifest';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { markdownDemoLocaleFromPath } from '@tano.page/workspace/markdown-demo-routes';
import { NativeAdapter, UnifiedSpaceAdapter } from '@tano.page/workspace/adapter';
import { mobile } from '@tano.page/workbench/platform';
import type { Pinia } from 'pinia';
import type { WorkspaceAdapter } from '@tano.page/protocol';
import { profileInstallations } from './seed-profiles';
import { reviewExecutionUpgrade } from './upgrade-review';

export async function openDeviceComposition(native: boolean, signal?: AbortSignal) {
  // Preserve the entry route even if a switch temporarily removes the workspace.
  const demoLocale = markdownDemoLocaleFromPath(location.pathname) ?? 'zh-cn';
  const legacy = tanoWorkbenchDistroManifest;
  const product = composeDocumentSuites(legacy);
  const env = {
    platform: native ? 'desktop' as const : 'web' as const,
    isFeatureEnabled: (id: string) => isFeatureEnabled(id as never),
  };
  const backend = native ? createDesktopProfileBackend(product.id) : createBrowserProfileBackend(product.id);
  const profiles = createProfileStore(product.id, backend);
  const previous = await profiles.read();
  if (!previous) {
    const hasSession = () => ['tano.session.localWorkspace.v1', 'tano.preference.navigationContext',
      'tano.demo.markdown.zh-cn.v1', 'tano.demo.markdown.en-us.v1'].some(key => localStorage.getItem(key) !== null);
    // Fall through to startup recovery on error. Uncomposed dev defaults would enable execution.
    const readPrefs = () => localStorage.getItem('tano.distro.trusted-modules.v1');
    const original = readPrefs();
    const snapshot = readUpgradeSnapshot(legacy, env, localStorage, { hasSession: hasSession() });
    if (!snapshot && location.pathname.startsWith('/p/')) return;
    const verifySource = () => {
      signal?.throwIfAborted();
      const current = readUpgradeSnapshot(legacy, env, localStorage, { hasSession: hasSession() });
      if (JSON.stringify(snapshot) !== JSON.stringify(current) || original !== readPrefs()) {
        throw new Error('旧版选项已改变');
      }
    };
    const kept = snapshot && { ...snapshot };
    if (kept) {
      if (Object.hasOwn(kept, 'tano.mail-rules')) kept['tano.mail-rules'] = Boolean(kept['tano.mail']);
      for (const id of ['tano.agent-gateway', 'tano.session', 'tano.agent-harness', 'tano.models-extensions']) {
        if (Object.hasOwn(kept, id)) kept[id] = Boolean(kept['tano.assistant']);
      }
      const prefs = JSON.parse(original ?? '{}');
      if (kept['tano.execution'] && !Object.hasOwn(prefs, 'tano.execution')) {
        signal?.throwIfAborted();
        reviewExecutionUpgrade(async enabled => {
          verifySource();
          await profiles.initialize({ ...kept, 'tano.execution': enabled }, true, { reviewed: true, verifySource });
        });
        return 'review-upgrade' as const;
      }
    }
    await profiles.initialize(kept, true, { reviewed: false, verifySource });
  }
  const session = await createCompositionSession(product, env, documentBaseModules, profiles, product.version);

  // Never construct a demo (which seeds files) or open a folder for the blank home.
  let actual: WorkspaceAdapter | undefined;
  let demo: ReturnType<typeof import('@tano.page/workspace/markdown-demo').createMarkdownDemo> | undefined;
  async function prepareAdapter() {
    if (actual) return;
    if (native) actual = mobile ? new NativeAdapter() : new UnifiedSpaceAdapter();
    else {
      const { createMarkdownDemo } = await import('@tano.page/workspace/markdown-demo');
      demo = createMarkdownDemo(demoLocale);
      actual = demo.adapter;
    }
  }
  // Start the editor chunk in parallel with workspace storage only after explicit selection.
  if (session.enabled.includes('tano.editor.markdown') && session.enabled.includes('tano.workspace')) {
    void import('@tano.page/editor').catch(() => {}); // Vue retries on first actual mount.
  }
  if (session.enabled.includes('tano.workspace')) await prepareAdapter();
  const adapter = new Proxy({ mode: native ? 'desktop' : 'demo' } as WorkspaceAdapter, {
    get(target, key) {
      if (!actual) return Reflect.get(target, key);
      const value = Reflect.get(actual, key);
      return typeof value === 'function' ? value.bind(actual) : value;
    },
  });
  const storage = {
    adapter,
    ...(!native && { attachments: {
      imageUrl: (...args: Parameters<NonNullable<typeof demo>['attachments']['imageUrl']>) => demo?.attachments.imageUrl(...args) ?? null,
      importAttachment: (...args: Parameters<NonNullable<typeof demo>['attachments']['importAttachment']>) => demo!.attachments.importAttachment(...args),
      exportAttachment: (...args: Parameters<NonNullable<typeof demo>['attachments']['exportAttachment']>) => demo!.attachments.exportAttachment(...args),
    } }),
  };
  const lifecycle = (pinia: Pinia): Omit<CompositionRuntime, 'list' | 'load' | 'unload'> => {
    const store = useWorkspaceStore(pinia);
    const installs = isFeatureEnabled('strongBootstrap') ? profileInstallations(localStorage, profiles, () => session.revision) : undefined;
    return {
      sessions: () => ({ 'tano.workspace': store.workspace ? [store.workspace.name] : [] }),
      ...(installs && { readInstallations: installs.readInstallations, stageInstallations: installs.stageInstallations, confirmInstallations: installs.confirm }),
      async beforeSwitch() {
        if (store.busy) throw new Error('请等待工作台完成当前任务');
        if (store.workspace && !await store.flush()) throw new Error('尚有未保存的修改或文件冲突，请先处理');
        return true;
      },
      async startSwitch(target) {
        if (target.resolved.includes('tano.workspace')) await prepareAdapter();
        else if (store.workspace) {
          const { id, path, remote } = store.workspace;
          const active = store.activeId;
          if (!await store.leaveWorkspace()) throw new Error('无法安全关闭当前工作区');
          if (native) session.onRollback(async () => {
            if (remote || path.startsWith('ssh://')) throw new Error('原远程工作区已关闭，请手动重新连接');
            if (!store.workspace) await store.openWorkspace(path);
            if (store.workspace?.id !== id || store.workspace.path !== path) {
              throw new Error('无法恢复原工作区，请核对目录与工作区标识后重新打开');
            }
            if (active && store.activeId !== active) throw new Error('已恢复工作区，原活动标签无法恢复，请重新打开');
          });
        }
      },
      async afterSwitch(target) {
        if (target.resolved.includes('tano.workspace') && !store.workspace && !native) await store.initialize();
        if (!target.resolved.includes('tano.workspace')) {
          actual = undefined;
          demo = undefined;
        }
      },
    };
  };
  return { storage, composition: { session, lifecycle } };
}
