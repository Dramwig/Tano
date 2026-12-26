// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import '../../../kernel-host/factory/distro-manifest';
import {
  AGENT_HARNESS,
  createKernel,
  KERNEL_ABI_VERSION,
  type ModuleVersion,
  type SandboxExecutor,
} from '@tano.page/kernel';
import {
  defaultCapabilities,
  defaultEditorPreferences,
  mapTextWithInputRules,
  matchInputRuleEdit,
  type EditorPreferences,
} from '@tano.page/editor/runtime';
import MarkdownEditor from '@tano.page/editor';
import { createPinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { factoryAgentSuite } from '@tano.page/workbench/kernel-host/agent-suite';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/distro';
import { checkSandboxModule } from '@tano.page/workbench/trusted-host';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createSettingsRegistry } from '@tano.page/workbench/settings/registry';
import { createBuiltinSettingsBundle, createWorkbenchBuiltinBindings } from '@tano.page/workbench/settings/registry/builtin';
import { buildSettingSearchEntriesFromRegistry } from '@tano.page/workbench/settings/components/settings-search';
import {
  createWorkbenchContributionRegistry,
  type FactoryContributionContext,
} from '@tano.page/workbench/distro';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import PluginDetailPage from '../../../plugins/components/center/PluginDetailPage.vue';
import {
  CHINESE_INPUT_MODULE_ID,
  factoryChineseInputModule,
  factoryChineseInputRules,
} from '../chinese-input-module';
import { markdownEditorContribution } from '../contribution';
import {
  buildInputRuleSettingsContributions,
  createEditorInputRulesRegistry,
  INPUT_RULES_MIGRATION_KEY,
  migrateLegacyChineseInputPreferences,
  registerEditorInputRulesRegistry,
  resolveEditorInputRulesRegistry,
} from './index';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' })),
  },
}));

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
}
if (typeof Range !== 'undefined' && !Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
}

function createInProcessSandboxExecutor(): SandboxExecutor {
  return {
    start(pkg, host) {
      let methods: Record<string, (...args: unknown[]) => unknown> = {};
      const ready =
        pkg.manifest.id === factoryAgentSuite.manifest.id
          ? new AsyncFunction('kernel', pkg.worker)({
              manifest: pkg.manifest,
              capability: (name: string) =>
                new Proxy(
                  {},
                  {
                    get: (_, method: string) => (...args: unknown[]) =>
                      host.onCall({ kind: 'capability', name, method, args }),
                  },
                ),
              async provide(name: string, implementation: typeof methods) {
                methods = implementation;
                await host.onCall({ kind: 'provide', name, methods: Object.keys(methods) });
              },
            })
          : Promise.resolve();
      return {
        ready,
        ping: async () => {},
        probe: async () => undefined,
        terminate() {},
        async call(name, method, args) {
          if (name !== AGENT_HARNESS) throw new Error(`Unexpected capability call: ${name}.${method}`);
          return methods[method]!(...args);
        },
      };
    },
  };
}

describe('M1 editor.input-rules & tano.editor.chinese-input', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    document.body.innerHTML = '';
  });

  it('migrates legacy editor.chineseInput.* idempotently and preserves legacy keys read-only', () => {
    const legacySnapshot = JSON.stringify({
      quoteMarker: false,
      comma: true,
      period: true,
      brackets: true,
    });
    const legacyWrapping = JSON.stringify({ enabled: true, yenToDollar: true });
    localStorage.setItem('tano.preference.chineseInput', legacySnapshot);
    localStorage.setItem('tano.preference.selectionWrapping', legacyWrapping);

    const registry = createEditorInputRulesRegistry({ storage: localStorage });
    registry.registerProvider({
      moduleId: CHINESE_INPUT_MODULE_ID,
      moduleName: '中文输入优化',
      origin: 'factory',
      rules: factoryChineseInputRules,
    });

    const first = migrateLegacyChineseInputPreferences(registry, { storage: localStorage });
    expect(first.alreadyMigrated).toBe(false);
    expect(first.migratedRuleIds.length).toBeGreaterThan(0);

    // Legacy keys are preserved read-only
    expect(localStorage.getItem('tano.preference.chineseInput')).toBe(legacySnapshot);
    expect(localStorage.getItem('tano.preference.selectionWrapping')).toBe(legacyWrapping);
    expect(localStorage.getItem(INPUT_RULES_MIGRATION_KEY)).toBeTruthy();

    const byId = (id: string) => factoryChineseInputRules.find((r) => r.id === id)!;
    expect(registry.isRuleEnabled(CHINESE_INPUT_MODULE_ID, byId('quote-marker'))).toBe(false);
    expect(registry.isRuleEnabled(CHINESE_INPUT_MODULE_ID, byId('comma'))).toBe(true);
    expect(registry.isRuleEnabled(CHINESE_INPUT_MODULE_ID, byId('period'))).toBe(true);
    expect(registry.isRuleEnabled(CHINESE_INPUT_MODULE_ID, byId('brackets'))).toBe(true);
    // Companion close bracket follows brackets toggle
    expect(registry.isRuleEnabled(CHINESE_INPUT_MODULE_ID, byId('brackets-close'))).toBe(true);
    expect(registry.isRuleEnabled(CHINESE_INPUT_MODULE_ID, byId('yen-to-dollar'))).toBe(true);
    expect(registry.isRuleEnabled(CHINESE_INPUT_MODULE_ID, byId('semicolon'))).toBe(false);

    // Post-migration toggle change must NOT be overwritten on subsequent migration calls
    registry.setRuleEnabled(CHINESE_INPUT_MODULE_ID, 'comma', false);
    const second = migrateLegacyChineseInputPreferences(registry, { storage: localStorage });
    expect(second.alreadyMigrated).toBe(true);
    expect(second.migratedRuleIds).toEqual([]);
    expect(registry.isRuleEnabled(CHINESE_INPUT_MODULE_ID, byId('comma'))).toBe(false);
  });

  it('auto-generates grouped rule switches searchable via 中文输入 / 标点 / 输入法 and keeps legacy keys read-only', () => {
    const registry = createEditorInputRulesRegistry({ storage: localStorage });
    registry.registerProvider({
      moduleId: CHINESE_INPUT_MODULE_ID,
      moduleName: '中文输入优化',
      origin: 'factory',
      rules: factoryChineseInputRules,
    });

    const { sections, settings } = buildInputRuleSettingsContributions(registry);
    expect(sections.map((s) => s.label)).toEqual(['语法快捷输入', '标点映射']);
    // 17 rules minus 3 companion rules (wiki-link-close, brackets-close, parentheses-close) = 14 switches
    expect(settings).toHaveLength(14);

    const settingsRegistry = createSettingsRegistry();
    const prefs = ref<EditorPreferences>({
      ...defaultEditorPreferences,
      chineseInput: { ...defaultEditorPreferences.chineseInput!, comma: true },
    });
    const builtin = createBuiltinSettingsBundle(
      createWorkbenchBuiltinBindings({
        native: false,
        mobile: false,
        isWebMode: false,
        workspaceId: undefined,
        workspaceSettings: undefined,
        workspacePages: [],
        minimizeToTray: false,
        developerMode: false,
        theme: 'system',
        appearance: undefined,
        selectAppearance: () => {},
        visualFontChoice: 'system',
        customFontName: '',
        splitFontSettings: undefined,
        visualFontSize: 16,
        sourceFontSize: 14,
        get editorPreferences() {
          return prefs.value;
        },
        set editorPreferences(next) {
          prefs.value = next;
        },
        defaultSource: false,
        revealMarkdown: true,
        autoSave: true,
        showPageTitle: true,
        showDocumentProperties: true,
        showDocumentDiscussion: true,
        showOutline: true,
        outlineOnLeft: false,
        toolbarMode: 'selection',
        shortcuts: {} as never,
        patchWorkspaceSetting: () => {},
      }),
    );
    settingsRegistry.registerBatch(builtin, { replace: true });
    settingsRegistry.registerBatch({ sections, settings }, { replace: true });

    // Legacy editor.chineseInput.* is deprecated and read-only
    const legacyComma = settingsRegistry.getDefinition('editor.chineseInput.comma')!;
    expect(legacyComma.deprecated).toBe(true);
    expect(legacyComma.backing?.get()).toBe(true);
    legacyComma.backing?.set(false);
    expect(prefs.value.chineseInput?.comma).toBe(true);

    // Search still finds input rules via "中文输入", "标点", "输入法"
    const entries = buildSettingSearchEntriesFromRegistry(settingsRegistry, {
      context: { mode: 'local', workspace: null, activeFile: null },
      platform: 'web',
      mode: 'registry',
    });
    for (const query of ['中文输入', '标点', '输入法']) {
      const hits = entries.filter((entry) =>
        `${entry.label} ${entry.description ?? ''} ${entry.terms}`.includes(query),
      );
      expect(hits.some((h) => h.id.startsWith('editor.inputRule.tano.editor.chinese-input.'))).toBe(true);
    }
  });

  it('suppresses conflicting rules from two modules and displays conflict reason in PluginDetailPage', async () => {
    const adapter = new DemoAdapter();
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    const registry = createEditorInputRulesRegistry({ storage: localStorage });
    const detach = registerEditorInputRulesRegistry(pinia, registry);

    const disposeFactory = registry.registerProvider({
      moduleId: CHINESE_INPUT_MODULE_ID,
      moduleName: '中文输入优化',
      origin: 'factory',
      rules: factoryChineseInputRules,
    });
    registry.setRuleEnabled(CHINESE_INPUT_MODULE_ID, 'comma', true);

    const disposeOther = registry.registerProvider({
      moduleId: 'custom-typing',
      moduleName: '自定义输入插件',
      origin: 'user',
      rules: [
        {
          id: 'alt-comma',
          label: '中文逗号转顿号',
          input: '，',
          output: '、',
          scope: 'anywhere',
          defaultEnabled: true,
        },
        {
          id: 'arrow',
          label: '右箭头',
          input: '->',
          output: '→',
          scope: 'anywhere',
          defaultEnabled: true,
        },
      ],
    });

    const resolved = registry.resolveRules();
    expect(resolved.conflicts).toHaveLength(1);
    expect(resolved.conflicts[0]!.input).toBe('，');
    // Neither module's `，` rule triggers
    expect(mapTextWithInputRules('测试，', resolved.active, 'rich')).toBe('测试，');
    // Non-conflicting rules still work
    expect(matchInputRuleEdit('-', '>', resolved.active, 'rich')).toEqual({
      deleteBefore: 1,
      insert: '→',
    });

    // Module detail page displays conflict warning and reason
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp(() => h(PluginDetailPage, { pluginId: CHINESE_INPUT_MODULE_ID }));
    app.use(pinia);
    app.mount(host);
    await nextTick();

    const conflictNotice = host.querySelector('[data-input-rule-conflict]');
    expect(conflictNotice).not.toBeNull();
    expect(conflictNotice!.textContent).toContain('中文输入优化');
    expect(conflictNotice!.textContent).toContain('自定义输入插件');
    expect(conflictNotice!.textContent).toContain('，');

    // Disabling the conflicting module resolves the conflict immediately
    disposeOther();
    await nextTick();
    expect(host.querySelector('[data-input-rule-conflict]')).toBeNull();
    expect(mapTextWithInputRules('测试，', registry.resolveRules().active, 'rich')).toBe('测试,');

    app.unmount();
    disposeFactory();
    detach();
    store.dispose();
  });

  it('disables all Chinese input rules when the rule module is unloaded while keeping auto-spacing intact, and recovers on reload', async () => {
    const adapter = new DemoAdapter({ files: { 'note.md': '\n' } });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    const kernel = createKernel({
      sandboxExecutor: createInProcessSandboxExecutor(),
      bootGuard: { read: () => [], setPending() {} },
      sandboxObserveMs: 0,
      factorySeeds: [factoryChineseInputModule],
    });
    const contributions = createWorkbenchContributionRegistry();
    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, contributions);
      },
    });

    const loader = createFactoryModuleLoader(kernel, contributions, context, {
      onError: vi.fn(),
      definitions: [markdownEditorContribution],
    });
    await loader.start();
    const registry = resolveEditorInputRulesRegistry(pinia)!;
    expect(registry).toBeDefined();

    // Load factory Chinese input rules module into the kernel
    await kernel.load(factoryChineseInputModule);
    registry.setRuleEnabled(CHINESE_INPUT_MODULE_ID, 'comma', true);

    const content = ref('');
    const activeRules = ref(registry.resolveRules().active);
    const unsub = registry.onDidChange(() => {
      activeRules.value = registry.resolveRules().active;
    });

    const mountRoot = document.createElement('div');
    document.body.append(mountRoot);
    let editorApi: { undoLastChange: () => boolean; withContext: <T>(fn: (ctx: any) => T) => T } | null = null;
    const ready = ref(false);
    const app = createApp(() =>
      h(MarkdownEditor, {
        ref: (el: any) => {
          editorApi = el;
        },
        documentId: 'note-1',
        modelValue: content.value,
        'onUpdate:modelValue': (v: string) => {
          content.value = v;
        },
        onReady: () => {
          ready.value = true;
        },
        capabilities: defaultCapabilities,
        preferences: { ...defaultEditorPreferences, completeTextSpacing: true },
        inputRules: activeRules.value,
      }),
    );
    app.mount(mountRoot);
    await vi.waitFor(() => expect(ready.value).toBe(true));
    await nextTick();

    const { editorViewCtx } = await import('@milkdown/kit/core');
    const view = editorApi!.withContext((ctx) => ctx.get(editorViewCtx));

    const typeText = (text: string) => {
      const { from, to } = view.state.selection;
      const handled = view.someProp('handleTextInput', (handler: any) =>
        handler(view, from, to, text, () => view.state.tr.insertText(text, from, to)),
      );
      if (!handled) view.dispatch(view.state.tr.insertText(text, from, to));
    };

    // With rule module enabled: `，` maps to `,` and auto-spacing inserts space between 中文 and abc
    typeText('中文');
    typeText('abc');
    typeText('，');
    await nextTick();
    expect(content.value).toBe('中文 abc,\n');

    // Unload rule module -> Chinese input rules ALL stop triggering, auto-spacing STILL works!
    await kernel.unload(CHINESE_INPUT_MODULE_ID);
    await nextTick();
    expect(activeRules.value).toEqual([]);

    typeText('，');
    typeText('测试');
    typeText('xyz');
    await nextTick();
    // `，` stayed full-width Chinese comma, while `测试` + `xyz` still got auto-spaced!
    expect(content.value).toBe('中文 abc,，测试 xyz\n');

    // Reload rule module -> rules return with previous `comma: true` toggle preserved!
    await kernel.load(factoryChineseInputModule);
    await nextTick();
    expect(activeRules.value.length).toBeGreaterThan(0);
    typeText('，');
    await nextTick();
    expect(content.value).toBe('中文 abc,，测试 xyz,\n');

    unsub();
    app.unmount();
    await loader.stop();
    store.dispose();
  });

  it('allows agent.suite to read, add a rule, hot-swap live, reject illegal rules at preflight, and rollback', async () => {
    const adapter = new DemoAdapter();
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    const versions = new Map<string, readonly ModuleVersion[]>();
    const kernel = createKernel({
      factoryAgentSuite,
      factorySeeds: [factoryChineseInputModule],
      approve: async () => true,
      bootGuard: { read: () => [], setPending() {} },
      sandboxObserveMs: 0,
      stageCheck: (pkg) => checkSandboxModule(pkg, pkg.manifest.origin),
      moduleStore: {
        ids: () => [...versions.keys()],
        history: (id) => versions.get(id) ?? [],
        save: (id, entries) => {
          versions.set(id, entries);
        },
      },
      sandboxExecutor: createInProcessSandboxExecutor(),
    });

    const contributions = createWorkbenchContributionRegistry();
    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, contributions);
      },
    });

    const loader = createFactoryModuleLoader(kernel, contributions, context, {
      onError: vi.fn(),
      definitions: [markdownEditorContribution],
    });
    await loader.start();
    await kernel.load(factoryChineseInputModule);
    await kernel.restoreAfterBoot();

    const registry = resolveEditorInputRulesRegistry(pinia)!;
    expect(matchInputRuleEdit('-', '>', registry.resolveRules().active, 'rich')).toBeNull();

    const turn = kernel.harness()!;
    expect(turn).toBeDefined();
    try {
      const { copyId } = (await turn.execute('kernel_checkout', {
        id: CHINESE_INPUT_MODULE_ID,
      })) as { copyId: string };
      const manifestRead = (await turn.execute('kernel_read_module_file', {
        ref: copyId,
        path: 'manifest.json',
      })) as { text: string; baseHash: string };
      expect(manifestRead.text).toContain('"quote-marker"');

      // 1. Add a valid custom rule using kernel_edit_module_file and swap live
      const editVersion = (await turn.execute('kernel_edit_module_file', {
        copyId,
        path: 'manifest.json',
        oldText: '"version": "1.0.0"',
        newText: '"version": "1.1.0"',
        baseHash: manifestRead.baseHash,
      })) as { ok: boolean; baseHash: string };
      expect(editVersion.ok).toBe(true);

      const editRule = (await turn.execute('kernel_edit_module_file', {
        copyId,
        path: 'manifest.json',
        oldText: '"id": "yen-to-dollar",\n            "label": "中文 ￥ 映射为 $",\n            "input": "￥",\n            "output": "$",\n            "scope": "anywhere",\n            "defaultEnabled": false,\n            "group": "标点映射"\n          }',
        newText: '"id": "yen-to-dollar",\n            "label": "中文 ￥ 映射为 $",\n            "input": "￥",\n            "output": "$",\n            "scope": "anywhere",\n            "defaultEnabled": false,\n            "group": "标点映射"\n          },\n          {\n            "id": "arrow-right",\n            "label": "右箭头",\n            "input": "->",\n            "output": "→",\n            "scope": "anywhere",\n            "defaultEnabled": true,\n            "group": "扩展符号"\n          }',
        baseHash: editVersion.baseHash,
      })) as { ok: boolean };
      expect(editRule.ok).toBe(true);

      const staged = (await turn.execute('kernel_stage', { copyId })) as {
        ok: boolean;
        draftId?: string;
        report?: { errors: unknown[] };
      };
      expect(staged.ok).toBe(true);
      expect(staged.report?.errors).toEqual([]);

      const installed = (await turn.execute('kernel_install', {
        draftId: staged.draftId,
      })) as { ok: boolean; version?: string };
      expect(installed).toMatchObject({ ok: true, version: '1.1.0' });

      // New rule is immediately active in the live registry!
      expect(matchInputRuleEdit('-', '>', registry.resolveRules().active, 'rich')).toEqual({
        deleteBefore: 1,
        insert: '→',
      });

      // 2. Submit an ILLEGAL rule (newline in output) -> rejected at preflight (`kernel_stage`)!
      const badCopy = (await turn.execute('kernel_checkout', {
        id: CHINESE_INPUT_MODULE_ID,
      })) as { copyId: string };
      const badManifestRead = (await turn.execute('kernel_read_module_file', {
        ref: badCopy.copyId,
        path: 'manifest.json',
      })) as { text: string; baseHash: string };
      const badVersionEdit = (await turn.execute('kernel_edit_module_file', {
        copyId: badCopy.copyId,
        path: 'manifest.json',
        oldText: '"version": "1.1.0"',
        newText: '"version": "1.2.0"',
        baseHash: badManifestRead.baseHash,
      })) as { ok: boolean; baseHash: string };
      expect(badVersionEdit.ok).toBe(true);
      const badEdit = (await turn.execute('kernel_edit_module_file', {
        copyId: badCopy.copyId,
        path: 'manifest.json',
        oldText: '"output": "→"',
        newText: '"output": "a\\nb"',
        baseHash: badVersionEdit.baseHash,
      })) as { ok: boolean };
      expect(badEdit.ok).toBe(true);

      const badStaged = (await turn.execute('kernel_stage', {
        copyId: badCopy.copyId,
      })) as { ok: boolean; error?: string; report?: { errors: Array<{ code: string; message: string }> } };
      expect(badStaged.ok).toBe(false);
      expect(badStaged.report?.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'invalid_input_rules' })]),
      );

      // Running 1.1.0 rule remains intact after rejected preflight
      expect(matchInputRuleEdit('-', '>', registry.resolveRules().active, 'rich')).toEqual({
        deleteBefore: 1,
        insert: '→',
      });

      // 3. Rollback cleanly restores factory 1.0.0 without the added rule
      const rolledBack = (await turn.execute('kernel_rollback', {
        id: CHINESE_INPUT_MODULE_ID,
      })) as { ok: boolean; version?: string };
      expect(rolledBack).toMatchObject({ ok: true, version: '1.0.0' });
      expect(matchInputRuleEdit('-', '>', registry.resolveRules().active, 'rich')).toBeNull();
      expect(matchInputRuleEdit('》', ' ', registry.resolveRules().active, 'rich')).toEqual({
        deleteBefore: 1,
        insert: '> ',
      });
    } finally {
      await turn.finish(true);
      await loader.stop();
      store.dispose();
    }
  }, 15_000);

  it('merges IME composition mappings into a single undo step for 》 , 【【, 、, and ， in MarkdownEditor', async () => {
    const registry = createEditorInputRulesRegistry({ storage: localStorage });
    registry.registerProvider({
      moduleId: CHINESE_INPUT_MODULE_ID,
      moduleName: '中文输入优化',
      origin: 'factory',
      rules: factoryChineseInputRules,
    });
    registry.setRuleEnabled(CHINESE_INPUT_MODULE_ID, 'comma', true);

    const content = ref('');
    const ready = ref(false);
    let editorApi: { undoLastChange: () => boolean; withContext: <T>(fn: (ctx: any) => T) => T } | null = null;
    const mountRoot = document.createElement('div');
    document.body.append(mountRoot);
    const app = createApp(() =>
      h(MarkdownEditor, {
        ref: (el: any) => {
          editorApi = el;
        },
        documentId: 'ime-undo',
        modelValue: content.value,
        'onUpdate:modelValue': (v: string) => {
          content.value = v;
        },
        onReady: () => {
          ready.value = true;
        },
        capabilities: defaultCapabilities,
        preferences: defaultEditorPreferences,
        inputRules: registry.resolveRules().active,
      }),
    );
    app.mount(mountRoot);
    await vi.waitFor(() => expect(ready.value).toBe(true));
    await nextTick();

    const { editorViewCtx } = await import('@milkdown/kit/core');
    const view = editorApi!.withContext((ctx) => ctx.get(editorViewCtx));

    const commitIme = async (text: string) => {
      view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      view.dispatch(view.state.tr.insertText(text));
      view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
      await new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
      await nextTick();
    };

    // 1. Empty block `、` -> `/` (opens slash menu) in 1 undo step
    await commitIme('、');
    expect(view.state.doc.textContent).toBe('/');
    expect(editorApi!.undoLastChange()).toBe(true);
    expect(view.state.doc.textContent).toBe('');

    // 2. `【【` -> `[[` in 1 undo step
    await commitIme('【【');
    expect(view.state.doc.textContent).toBe('[[');
    expect(editorApi!.undoLastChange()).toBe(true);
    expect(view.state.doc.textContent).toBe('');

    // 3. `，` -> `,` in 1 undo step
    await commitIme('，');
    expect(view.state.doc.textContent).toBe(',');
    expect(editorApi!.undoLastChange()).toBe(true);
    expect(view.state.doc.textContent).toBe('');

    // 4. Line start `》 ` -> blockquote in 1 undo step
    await commitIme('》 ');
    expect(content.value).toContain('>');
    expect(editorApi!.undoLastChange()).toBe(true);
    expect(view.state.doc.textContent).toBe('');

    app.unmount();
  });
});
