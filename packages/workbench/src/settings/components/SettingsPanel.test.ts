// @vitest-environment jsdom
import type { AppearanceSnapshot, AppearanceSelection } from '../../appearance/appearance';
import { builtinAppearance } from '../../appearance/appearance';
import { createPinia, setActivePinia } from 'pinia';
import { beforeAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import type { App } from 'vue';
import SettingsPanel from './SettingsPanel.vue';
import { useWorkbenchContributions } from '../../shell/contributions/registry';
import CapabilitySyntax from '@tano.page/workspace/workspace/components/CapabilitySyntax.vue';
import WorkspaceDeletionSettings from '@tano.page/workspace/workspace/components/WorkspaceDeletionSettings.vue';
import WorkspaceGeneralSettings from '@tano.page/workspace/workspace/components/WorkspaceGeneralSettings.vue';
import WorkspaceIcon from '@tano.page/workspace/workspace/components/WorkspaceIcon.vue';
import { defaultCapabilities, defaultEditorPreferences, chineseInputOptions } from '@tano.page/protocol/editor-runtime';
import type { EditorPreferences } from '@tano.page/protocol/editor-runtime';
import type { CapabilityPatch } from '@tano.page/workspace/workspace/workspace-capabilities';
import type { SettingsPageContext } from '../../runtime';
import { defaultWorkspaceSettings } from '@tano.page/workspace/workspace/workspace-settings';
import type { WorkspaceSettingsPatch } from '@tano.page/workspace/workspace/workspace-settings';
import type { ToolbarMode } from '../../shells/workbench/layout/toolbar-preference';
import type { SplitFontSettings, VisualFontChoice } from '../../appearance/editor-font';
import { helpPreferenceKey, readHelpPreferences, useHelpPreferences } from '../../help/help-guidance';
import { setUiLocale, preloadUiLocale } from '../../i18n/i18n';
import { localePreferenceKey, readUiLocale } from '../../i18n/locale';
import { settingsPagePreferenceKey } from '../settings-preference';
import { preloadAllSettingsPages } from '../settings-pages';

vi.mock('../../features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../features')>();
  return {
    ...actual,
    isFeatureEnabled: (name: string) =>
      name === 'settingsRegistry' ? false : actual.isFeatureEnabled(name as never),
  };
});

vi.mock('@tano.page/distro-docs/updates/components/UpdatePanel.vue', () => ({
  default: { template: '<div class="update-panel-stub">应用更新</div>' },
}));

let app: App;
const tabbed = ref(false);
const windowed = ref(false);
const openedTabs: string[] = [];
const openedWindows: string[] = [];
const canOpenWindow = ref(true);
const openingWindow = ref(false);
const panelKey = ref(0);
const initialSettingsPage = ref<string | undefined>('about');
const rememberPage = ref(true);

it('opens the current category in a new window and disables repeated requests while opening', async () => {
  await openPage('快捷键');
  const button = root.querySelector<HTMLButtonElement>('.settings-open-window')!;
  expect(button.getAttribute('aria-label')).toBe('在新窗口打开');
  button.click();
  expect(openedWindows).toEqual(['shortcuts']);
  openingWindow.value = true;
  await nextTick();
  expect(button.disabled).toBe(true);
  button.click();
  expect(openedWindows).toEqual(['shortcuts']);
  canOpenWindow.value = false;
  await nextTick();
  expect(root.querySelector('.settings-open-window')).toBeNull();
});

it('opens the selected settings page as a tab only from the top of the panel', async () => {
  const main = root.querySelector<HTMLElement>('.settings-main')!;
  expect(root.querySelector('.settings-open-tab')).not.toBeNull();
  main.scrollTop = 80;
  main.dispatchEvent(new Event('scroll'));
  await nextTick();
  expect(root.querySelector('.settings-open-tab')?.classList.contains('settings-action-hidden')).toBe(true);
  expect(root.querySelector('.settings-open-window')?.getAttribute('aria-hidden')).toBe('true');
  main.scrollTop = 0;
  main.dispatchEvent(new Event('scroll'));
  await nextTick();
  expect(root.querySelector('.settings-open-tab')?.classList.contains('settings-action-hidden')).toBe(false);
  expect(root.querySelector('.settings-open-window')?.getAttribute('aria-hidden')).toBe('false');
  await openPage('快捷键');
  root.querySelector<HTMLButtonElement>('.settings-open-tab')!.click();
  expect(openedTabs).toEqual(['shortcuts']);
});

it('renders tab settings without modal controls or trapping Escape', async () => {
  tabbed.value = true;
  await nextTick();
  expect(root.querySelector('[role="dialog"]')).toBeNull();
  expect(root.querySelector('[role="region"]')).not.toBeNull();
  expect(root.querySelector('.settings-close')).toBeNull();
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  const propagated = vi.fn();
  root.addEventListener('keydown', propagated, { once: true });
  root.querySelector('.settings-dialog')!.dispatchEvent(event);
  expect(propagated).toHaveBeenCalledOnce();
});

it('hides panel actions in detached settings', async () => {
  windowed.value = true;
  await nextTick();

  expect(root.querySelector('.settings-close')).toBeNull();
  expect(root.textContent).not.toContain('作为标签页打开');
});
let root: HTMLDivElement;
let revealUpdates: boolean[];
let preferenceUpdates: EditorPreferences[];
const editorPreferences = ref<EditorPreferences>({ ...defaultEditorPreferences });
let capabilityUpdates: CapabilityPatch[];
let capabilities = ref(structuredClone(defaultCapabilities));
let revealMarkdown = ref(true);
let autoSave = ref(true);
let minimizeToTray = ref(false);
const appearance = ref<AppearanceSnapshot>();
const appearanceSelections: AppearanceSelection[] = [];
let theme = ref<'light' | 'dark' | 'system'>('system');
let visualFontChoice = ref<VisualFontChoice>('system');
let customFontName = ref('');
let splitFontSettings = ref<SplitFontSettings>();
let showPageTitle = ref(true);
let showDocumentProperties = ref(true);
let outlineOnLeft = ref(false);
let workspaceSettings = ref({ ...defaultWorkspaceSettings });
let workspaceSettingUpdates: { workspaceId: string; patch: WorkspaceSettingsPatch }[];
let visualFontSize = ref(16);
let sourceFontSize = ref(14);
let toolbarMode = ref<ToolbarMode>('selection');
let workspaceMode = ref<'demo' | 'web' | 'local'>('local');
const nativeHost = ref(true);
const mobileHost = ref(false);
const developerMode = ref(false);
let hostWorkspace = ref<SettingsPageContext['workspace']>(null);
let hostFile = ref<SettingsPageContext['activeFile']>(null);
const ExtraSettings = defineComponent({
  props: ['mode', 'workspace', 'activeFile'],
  setup: props => () => h('div', { class: 'extra-settings-mode' },
    `${props.mode}:${props.workspace?.id ?? ''}:${props.activeFile?.id ?? ''}`),
});

async function openPage(label: string) {
  await nextTick();
  const button = [...root.querySelectorAll<HTMLButtonElement>('.settings-nav button')].find(
    (item) => item.textContent?.includes(label),
  );
  expect(button).toBeDefined();
  button!.click();
  await nextTick();
}

beforeEach(() => {
  panelKey.value = 0;
  rememberPage.value = true;
  initialSettingsPage.value = 'about';
  localStorage.removeItem(settingsPagePreferenceKey);
  tabbed.value = false;
  windowed.value = false;
  openedTabs.length = 0;
  openedWindows.length = 0;
  canOpenWindow.value = true;
  openingWindow.value = false;
  setUiLocale('zh-CN');
  localStorage.removeItem(helpPreferenceKey);
  revealUpdates = [];
  preferenceUpdates = [];
  capabilityUpdates = [];
  capabilities = ref(structuredClone(defaultCapabilities));
  revealMarkdown = ref(true);
  autoSave = ref(true);
  minimizeToTray = ref(false);
  editorPreferences.value = { ...defaultEditorPreferences };
  theme = ref('system');
  appearance.value = undefined; appearanceSelections.length = 0;
  visualFontChoice = ref('system');
  customFontName = ref('');
  splitFontSettings = ref<SplitFontSettings>();
  showPageTitle = ref(true);
  showDocumentProperties = ref(true);
  outlineOnLeft = ref(false);
  workspaceSettings = ref({ ...defaultWorkspaceSettings });
  workspaceSettingUpdates = [];
  visualFontSize = ref(16);
  sourceFontSize = ref(14);
  toolbarMode = ref('selection');
  workspaceMode = ref('local');
  nativeHost.value = true;
  mobileHost.value = false;
  developerMode.value = false;
  hostWorkspace = ref(null);
  hostFile = ref(null);
  root = document.createElement('div');
  document.body.append(root);
  const pinia = createPinia();
  setActivePinia(pinia);
  useWorkbenchContributions(pinia).registerPoint('workspace', 'regions', [
    { id: 'workspace-general-settings', component: WorkspaceGeneralSettings },
    { id: 'workspace-deletion-settings', component: WorkspaceDeletionSettings },
    { id: 'capability-syntax', component: CapabilitySyntax },
    { id: 'workspace-icon', component: WorkspaceIcon },
    { id: 'settings-update-panel', component: { template: '<div class="update-panel-stub">应用更新</div>' } },
  ]);
  app = createApp(
    defineComponent(() => () =>
      h(SettingsPanel, {
        key: panelKey.value,
        rememberPage: rememberPage.value,
        tabbed: tabbed.value,
        windowed: windowed.value,
        canOpenTab: true,
        canOpenWindow: canOpenWindow.value,
        openingWindow: openingWindow.value,
        'onOpen-window': (page: string) => openedWindows.push(page),
        'onOpen-tab': (page: string) => openedTabs.push(page),
        workspace: hostWorkspace.value,
        workspaceSettings: workspaceSettings.value,
        'onWorkspace-setting': (workspaceId: string, patch: WorkspaceSettingsPatch) => {
          workspaceSettingUpdates.push({ workspaceId, patch });
          workspaceSettings.value = { ...workspaceSettings.value, [patch.key]: patch.value };
        },
        workspaceDeletionSupported: true,
        activeFile: hostFile.value,
        capabilities: capabilities.value,
        editorPreferences: editorPreferences.value,
        onCapability: (patch: CapabilityPatch) => capabilityUpdates.push(patch),
        mode: workspaceMode.value,
        extraPages: [
          { id: 'account', label: '账号设置', group: '账号', terms: '', component: ExtraSettings },
          { id: 'extra', label: '扩展设置', group: '个人偏好', terms: '', component: ExtraSettings },
          { id: 'online-only', label: '在线专属设置', group: '工作区设置', terms: '', component: ExtraSettings,
            isVisible: context => context.mode === 'web' && !!context.workspace },
        ],
        native: nativeHost.value,
        mobile: mobileHost.value,
        developerMode: developerMode.value,
        'onUpdate:developerMode': (enabled: boolean) => { developerMode.value = enabled; },
        defaultSource: false,
        theme: theme.value,
        appearance: appearance.value,
        onAppearance: (selection: AppearanceSelection) => appearanceSelections.push(selection),
        visualFontChoice: visualFontChoice.value,
        splitFontSettings: splitFontSettings.value,
        customFontName: customFontName.value,
        revealMarkdown: revealMarkdown.value,
        autoSave: autoSave.value,
        minimizeToTray: minimizeToTray.value,
        toolbarMode: toolbarMode.value,
        showPageTitle: showPageTitle.value,
        showDocumentProperties: showDocumentProperties.value,
        showDocumentDiscussion: true,
        showOutline: true,
        outlineOnLeft: outlineOnLeft.value,
        visualFontSize: visualFontSize.value,
        sourceFontSize: sourceFontSize.value,
        historyEnabled: true,
        version: '1.2.3',
        initialPage: initialSettingsPage.value,
        'onUpdate:revealMarkdown': (value: boolean) => revealUpdates.push(value),
        'onUpdate:autoSave': (value: boolean) => { autoSave.value = value; },
        'onUpdate:minimizeToTray': (value: boolean) => { minimizeToTray.value = value; },
        'onUpdate:toolbarMode': (value: ToolbarMode) => { toolbarMode.value = value; },
        'onUpdate:theme': (value: 'light' | 'dark' | 'system') => { theme.value = value; },
        'onUpdate:visualFontChoice': (value: VisualFontChoice) => { visualFontChoice.value = value; },
        'onUpdate:splitFontSettings': (value: SplitFontSettings) => { splitFontSettings.value = value; },
        'onUpdate:customFontName': (value: string) => { customFontName.value = value; },
        'onUpdate:showPageTitle': (value: boolean) => { showPageTitle.value = value; },
        'onUpdate:showDocumentProperties': (value: boolean) => { showDocumentProperties.value = value; },
        'onUpdate:outlineOnLeft': (value: boolean) => { outlineOnLeft.value = value; },
        'onUpdate:editorPreferences': (value: EditorPreferences) => { preferenceUpdates.push(value); editorPreferences.value = value; },
        'onUpdate:visualFontSize': (value: number) => { visualFontSize.value = value; },
        'onUpdate:sourceFontSize': (value: number) => { sourceFontSize.value = value; },
      }),
    ),
  );
  app.mount(root);
});

it('places the account group first without making it the initial page', async () => {
  initialSettingsPage.value = undefined;
  localStorage.removeItem(settingsPagePreferenceKey);
  panelKey.value++;
  await nextTick();
  const accountGroup = root.querySelector('.settings-nav-section');
  expect(accountGroup?.getAttribute('aria-label')).toBe('账号');
  expect(accountGroup?.querySelector('.settings-nav-group')).toBeNull();
  expect(accountGroup?.querySelector('button')?.textContent).toContain('账号设置');
  expect(root.querySelector('.settings-nav-group')?.textContent).toBe('个人偏好');
  expect(root.querySelector('#settings-title')?.textContent).toBe('界面外观');
});

it('restores the last visited page after remounting and honors explicit destinations', async () => {
  await openPage('账号设置');
  expect(localStorage.getItem(settingsPagePreferenceKey)).toBe('account');
  initialSettingsPage.value = undefined;
  panelKey.value++;
  await nextTick();
  expect(root.querySelector('.settings-nav button[aria-current="page"]')?.textContent).toContain('账号设置');
  initialSettingsPage.value = 'shortcuts';
  panelKey.value++;
  await nextTick();
  expect(root.querySelector('#settings-title')?.textContent).toBe('快捷键');
  expect(localStorage.getItem(settingsPagePreferenceKey)).toBe('shortcuts');
});

it.each(['workspace', 'removed-plugin'])('falls back when the saved page %s is unavailable', async savedPage => {
  localStorage.setItem(settingsPagePreferenceKey, savedPage);
  initialSettingsPage.value = undefined;
  panelKey.value++;
  await nextTick();
  expect(root.querySelector('#settings-title')?.textContent).toBe('界面外观');
  expect(localStorage.getItem(settingsPagePreferenceKey)).toBe('appearance');
});

it('does not overwrite the saved page while a settings window is only prewarming', async () => {
  localStorage.setItem(settingsPagePreferenceKey, 'account');
  rememberPage.value = false;
  initialSettingsPage.value = 'appearance';
  panelKey.value++;
  await nextTick();
  expect(localStorage.getItem(settingsPagePreferenceKey)).toBe('account');
  rememberPage.value = true;
  await nextTick();
  expect(localStorage.getItem(settingsPagePreferenceKey)).toBe('appearance');
});

it('shows the Markdown reveal switch enabled and emits a change', async () => {
  await openPage('编辑器');
  const toggle = root.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  toggle.click();
  expect(revealUpdates).toEqual([false]);
});

it('controls interface motion and editor motion with independent master switches', async () => {
  const toggle = (label: string) => root.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!;
  await openPage('界面外观');
  expect(toggle('减少界面动态效果').getAttribute('aria-checked')).toBe('false');
  expect(toggle('页面入场动画').getAttribute('aria-checked')).toBe('true');
  toggle('减少界面动态效果').click();
  await nextTick();
  expect(editorPreferences.value.reduceInterfaceMotion).toBe(true);
  expect(toggle('页面入场动画').disabled).toBe(true);
  expect(toggle('减少界面动态效果').disabled).toBe(false);

  await openPage('文档外观');
  const motionRows = [...root.querySelectorAll('section[aria-label="编辑动效"] [role="switch"]')].map(row => row.getAttribute('aria-label'));
  expect(motionRows[0]).toBe('减少编辑动态效果');
  expect(toggle('减少编辑动态效果').getAttribute('aria-checked')).toBe('false');
  for (const label of ['光标平滑移动', '文字输入与删除动画', '段落增删动画', '段落变高时下方内容平滑移动']) {
    expect(toggle(label).getAttribute('aria-checked')).toBe('true');
    expect(toggle(label).disabled).toBe(false);
  }
  const previous = { ...editorPreferences.value };
  toggle('光标平滑移动').click();
  await nextTick();
  expect(editorPreferences.value).toEqual({ ...previous, smoothCaret: false });
  toggle('段落变高时下方内容平滑移动').click();
  await nextTick();
  expect(editorPreferences.value).toEqual({ ...previous, smoothCaret: false, blockResizeMotion: false });
  expect(toggle('Markdown 源码展开收起动画').getAttribute('aria-checked')).toBe('true');
  toggle('Markdown 源码展开收起动画').click();
  await nextTick();
  expect(editorPreferences.value).toEqual({ ...previous, smoothCaret: false, blockResizeMotion: false, sourceRevealMotion: false });
  toggle('减少编辑动态效果').click();
  await nextTick();
  expect(editorPreferences.value.reduceEditorMotion).toBe(true);
  expect(toggle('文字输入与删除动画').disabled).toBe(true);
  expect(toggle('减少编辑动态效果').disabled).toBe(false);
});

it('toggles automatic text spacing in document appearance without changing other editor preferences', async () => {
  await openPage('文档外观');
  const toggle = root.querySelector<HTMLButtonElement>('[role="switch"][aria-label="正文自动间距"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  const previous = { ...editorPreferences.value };
  toggle.click();
  await nextTick();
  expect(editorPreferences.value).toEqual({ ...previous, autoSpacing: true });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  toggle.click();
  await nextTick();
  expect(editorPreferences.value).toEqual({ ...previous, autoSpacing: false });
});

it('changes the default clipboard format without changing other editor preferences', async () => {
  await openPage('编辑器');
  const select = root.querySelector<HTMLSelectElement>('[aria-label="默认复制格式"]')!;
  expect(select.value).toBe('markdown');
  const previous = { ...editorPreferences.value };
  expect([...select.options].filter(option => option.value === 'rich')).toHaveLength(1);
  expect([...select.options].some(option => option.value === 'word')).toBe(false);
  for (const format of ['rich', 'wechat', 'zhihu', 'html', 'text', 'markdown'] as const) {
    select.value = format;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(editorPreferences.value).toEqual({ ...previous, copyFormat: format });
    expect(select.value).toBe(format);
  }
});

it('moves shortcuts out of About into a searchable preference page', async () => {
  expect(root.querySelector('.shortcut-settings')).toBeNull();
  expect(root.querySelector('.settings-about')!.textContent).not.toContain('键盘快捷键');
  await openPage('快捷键');
  expect(root.querySelector('#settings-title')!.textContent).toBe('快捷键');
  expect(root.querySelector('.shortcut-settings')).not.toBeNull();
  expect(root.querySelector('[aria-label="设置立即保存快捷键"]')).not.toBeNull();
  const input = root.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
  input.value = '快捷键'; input.dispatchEvent(new Event('input')); await nextTick();
  expect([...root.querySelectorAll('.settings-nav-items button')].map(item => item.textContent?.trim())).toEqual(['快捷键']);
});

it('keeps the searchable usage hint switch in appearance settings and preserves hint history', async () => {
  const saved = { ...readHelpPreferences(), seen: ['graph'], count: 1, day: '2026-10-8', lastShown: 1000, snoozedUntil: 5000 };
  localStorage.setItem(helpPreferenceKey, JSON.stringify(saved));
  const input = root.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
  input.value = '使用提示'; input.dispatchEvent(new Event('input')); await nextTick();
  expect(root.querySelector('#settings-title')?.textContent).toBe('界面外观');
  const toggle = root.querySelector<HTMLButtonElement>('[aria-label="偶尔显示使用提示"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  toggle.click(); await nextTick();
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(readHelpPreferences()).toEqual({ ...saved, enabled: false });
  toggle.click(); await nextTick();
  expect(readHelpPreferences()).toEqual({ ...saved, enabled: true });
});

it('toggles auto-save from editing settings and finds it via search', async () => {
  const input = root.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
  input.value = '自动保存';
  input.dispatchEvent(new Event('input'));
  await nextTick();
  expect(root.querySelector('#settings-title')?.textContent).toBe('编辑器');
  const toggle = root.querySelector<HTMLButtonElement>('[aria-label="自动保存"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  toggle.click();
  await nextTick();
  expect(autoSave.value).toBe(false);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  toggle.click();
  await nextTick();
  expect(autoSave.value).toBe(true);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
});

it('shows minimize-to-tray only on desktop and emits toggle updates', async () => {
  await openPage('界面外观');
  const toggle = root.querySelector<HTMLButtonElement>('[aria-label="关闭窗口时最小化到系统托盘"]')!;
  expect(toggle).not.toBeNull();
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  toggle.click();
  await nextTick();
  expect(minimizeToTray.value).toBe(true);
  expect(toggle.getAttribute('aria-checked')).toBe('true');

  nativeHost.value = false;
  await nextTick();
  expect(root.querySelector('[aria-label="关闭窗口时最小化到系统托盘"]')).toBeNull();
  nativeHost.value = true;
  mobileHost.value = true;
  await nextTick();
  expect(root.querySelector('[aria-label="关闭窗口时最小化到系统托盘"]')).toBeNull();
});

it('reflects opt-out from a help bubble and preferences changed in another window', async () => {
  await openPage('界面外观');
  let preferences!: ReturnType<typeof useHelpPreferences>;
  const host = document.createElement('div'); document.body.append(host);
  const preferenceApp = createApp({ setup() { preferences = useHelpPreferences(); return () => null; } });
  preferenceApp.mount(host);
  try {
    const toggle = root.querySelector<HTMLButtonElement>('[aria-label="偶尔显示使用提示"]')!;
    preferences.setEnabled(false); await nextTick();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    toggle.click(); await nextTick();
    expect(preferences.preferences.value.enabled).toBe(true);
    localStorage.setItem(helpPreferenceKey, JSON.stringify({ ...readHelpPreferences(), enabled: false }));
    window.dispatchEvent(new StorageEvent('storage', { key: helpPreferenceKey })); await nextTick();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  } finally { preferenceApp.unmount(); host.remove(); }
});

it('maps legacy formula presets to two formats without rewriting settings on open', async () => {
  hostWorkspace.value = { id: 'local-workspace', name: '本地', path: 'C:/Notes' };
  await openPage('Markdown 与格式');
  const select = root.querySelector<HTMLSelectElement>('select[aria-label="新公式默认格式"]')!;
  expect([...select.options].map(option => option.textContent)).toEqual(['美元符号', '反斜杠括号']);
  for (const preset of ['obsidian', 'github', 'commonmark', 'pandoc'] as const) {
    capabilities.value.markdownDialect = preset;
    await nextTick();
    expect(select.value).toBe(preset === 'pandoc' ? 'pandoc' : 'obsidian');
    expect(root.querySelector('.settings-format-example')?.textContent)
      .toContain(preset === 'pandoc' ? '\\(x^2\\)' : '$x^2$');
  }
  expect(capabilityUpdates).toEqual([]);
  for (const preset of ['obsidian', 'pandoc']) {
    select.value = preset;
    select.dispatchEvent(new Event('change'));
    expect(capabilityUpdates.at(-1)).toEqual({ markdownDialect: preset });
  }
  hostWorkspace.value = { ...hostWorkspace.value, readOnly: true };
  await nextTick();
  expect(select.disabled).toBe(true);
});

it('offers workspace bullet markers under Markdown syntax and disables them without write access', async () => {
  hostWorkspace.value = { id: 'local-workspace', name: '本地', path: 'C:/Notes', readOnly: true };
  await openPage('Markdown 与格式');
  const select = root.querySelector<HTMLSelectElement>('section[aria-label="Markdown 语法"] select[aria-label="无序列表标记"]')!;
  expect(select.disabled).toBe(true);
  expect([...select.options].map(option => option.value)).toEqual(['-', '+', '*']);
  hostWorkspace.value = { id: 'local-workspace', name: '本地', path: 'C:/Notes' };
  capabilities.value.bulletListMarker = '-';
  await nextTick();
  expect(select.disabled).toBe(false);
  expect(select.value).toBe('-');
  select.value = '+';
  select.dispatchEvent(new Event('change'));
  expect(capabilityUpdates).toEqual([{ bulletListMarker: '+' }]);
  hostWorkspace.value = { ...hostWorkspace.value, readOnly: true };
  await nextTick();
  expect(select.disabled).toBe(true);
});
it('offers extension rendering switches in shared document capabilities', async () => {
  hostWorkspace.value = { id: 'local-workspace', name: '本地', path: 'C:/Notes' };
  await openPage('Markdown 与格式');
  const featureLabels = {
    objectReferences: '工作区对象与引用',
    superscript: '上标',
    subscript: '下标',
    underline: '下划线',
    highlight: '高亮',
    inlineComment: '注释',
  };
  for (const [feature, label] of Object.entries(featureLabels)) {
    const control = root.querySelector<HTMLButtonElement>(`[data-settings-key="documents-${feature}"] [role="switch"]`)!;
    expect(control.getAttribute('aria-label')).toBe(label);
    expect(control.getAttribute('aria-checked')).toBe('true');
    control.click();
    expect(capabilityUpdates.at(-1)).toEqual({ feature, enabled: false });
  }
});
it('shows registration-only deletion in local workspace settings and omits it from the browser demo', async () => {
  hostWorkspace.value = { id: 'local-workspace', name: '本地', path: 'C:/Notes', canDelete: true };
  await openPage('基本设置');
  expect(root.querySelector('.workspace-deletion-settings')?.textContent).toContain('本地仓库注册');
  workspaceMode.value = 'demo'; await nextTick();
  expect(root.querySelector('.workspace-deletion-settings')).toBeNull();
});

it('requires management access for shared document rules while keeping personal preferences available', async () => {
  workspaceMode.value = 'web';
  hostWorkspace.value = { id: 'online', name: '在线', path: '', readOnly: false, canManageSettings: false };
  await openPage('Markdown 与格式');
  const select = root.querySelector<HTMLSelectElement>('select[aria-label="无序列表标记"]')!;
  expect(select.disabled).toBe(true);
  expect(root.textContent).toContain('只有工作区所有者和管理者');
  hostWorkspace.value = { ...hostWorkspace.value, canManageSettings: true }; await nextTick();
  expect(select.disabled).toBe(false);
});

it('passes host workspace identity and file context to extension pages and clears them when the host changes', async () => {
  workspaceMode.value = 'web';
  hostWorkspace.value = { id: 'online-workspace', name: '在线', path: 'web' };
  hostFile.value = { id: 'article-1', path: '文章.md' };
  await openPage('扩展设置');
  expect(root.querySelector('.extra-settings-mode')?.textContent).toBe('web:online-workspace:article-1');
  workspaceMode.value = 'local'; hostWorkspace.value = null; hostFile.value = null; await nextTick();
  expect(root.querySelector('.extra-settings-mode')?.textContent).toBe('local::');
});

it('offers all toolbar positions as a device preference even without a workspace', async () => {
  await openPage('文档外观');
  const select = root.querySelector<HTMLSelectElement>('select[aria-label="编辑工具栏"]')!;
  expect(select.disabled).toBe(false);
  expect(select.value).toBe('selection');
  expect([...select.options].map(option => option.textContent)).toEqual(['随选区显示（默认）', '固定在顶部', '吸附在底部', '靠左停靠', '靠右停靠']);
  for (const mode of ['fixed', 'bottom', 'left', 'right', 'selection']) {
    select.value = mode;
    select.dispatchEvent(new Event('change'));
    await nextTick();
    expect(toolbarMode.value).toBe(mode);
    expect(select.value).toBe(mode);
  }
});

it('offers light, dark, and system display modes', async () => {
  await openPage('界面外观');
  const select = root.querySelector<HTMLSelectElement>('select[aria-label="显示模式"]')!;
  expect([...select.options].map(({ textContent }) => textContent)).toEqual(['浅色', '深色', '跟随系统']);
  expect(select.value).toBe('system');
  select.value = 'dark';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  expect(theme.value).toBe('dark');
  expect(select.value).toBe('dark');
});

it.each(['light', 'dark'] as const)('limits display mode options for a %s-only theme and restores the user preference for dual themes', async mode => {
  const selected = { color: 'sample:fixed', icons: 'builtin:tano', layout: 'builtin:tano', material: 'builtin:tano', shape: 'builtin:tano' };
  const palette = mode === 'light' ? { light: {} } : { dark: {} };
  appearance.value = { workspaceId: 'one', mode: 'system', colors: [], icons: [], layouts: [], materials: [], shapes: [], presets: [],
    selected, active: selected, color: { id: 'sample:fixed', label: '单模式', ...palette }, errors: [] };
  await openPage('界面外观');
  const select = root.querySelector<HTMLSelectElement>('[aria-label="显示模式"]')!;
  expect(select.disabled).toBe(true);
  expect([...select.options].map(option => option.value)).toEqual([mode]);
  expect(select.value).toBe(mode);
  expect(root.textContent).toContain(mode === 'light' ? '当前配色主题仅支持浅色' : '当前配色主题仅支持深色');
  expect(theme.value).toBe('system');
  theme.value = mode === 'light' ? 'dark' : 'light'; await nextTick();
  expect(select.value).toBe(mode);
  appearance.value = { ...appearance.value, color: { id: 'sample:dual', label: '双模式', light: {}, dark: {} } }; await nextTick();
  expect(select.disabled).toBe(false);
  expect([...select.options].map(option => option.value)).toEqual(['light', 'dark', 'system']);
  expect(select.value).toBe(theme.value);
  appearance.value = { ...appearance.value, color: undefined }; theme.value = 'system'; await nextTick();
  expect(select.disabled).toBe(false); expect(select.value).toBe('system');
});

it('offers system, serif, handwritten, mono, and a custom local font with a live preview', async () => {
  await openPage('文档外观');
  const fontSection = root.querySelector<HTMLElement>('section[aria-label="字体与字号"]')!;
  expect(fontSection.querySelectorAll('.settings-font-preview-sample')).toHaveLength(2);
  expect(fontSection.querySelector('.settings-font-preview')?.textContent).not.toMatch(/预览|px/);
  expect(root.querySelector('section[aria-label="编辑字号"]')).toBeNull();
  const select = root.querySelector<HTMLSelectElement>('select[aria-label="可视化编辑字体"]')!;
  expect([...select.options].map(({ textContent }) => textContent)).toEqual([
    '系统字体', '衬线字体', '手写字体', '等宽字体', '自定义字体',
  ]);
  select.value = 'serif';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  expect(visualFontChoice.value).toBe('serif');
  expect(root.querySelector<HTMLElement>('.settings-visual-font-sample')?.style.fontFamily).toContain('Georgia');
  expect(root.querySelector<HTMLElement>('.settings-source-font-sample')?.style.fontFamily)
    .toBe(root.querySelector<HTMLElement>('.settings-visual-font-sample')?.style.fontFamily);
  select.value = 'handwritten';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  expect(visualFontChoice.value).toBe('handwritten');
  expect(root.querySelector<HTMLElement>('.settings-visual-font-sample')?.style.fontFamily).toContain('KaiTi');
  select.value = 'mono';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  expect(visualFontChoice.value).toBe('mono');
  expect(root.querySelector<HTMLElement>('.settings-visual-font-sample')?.style.fontFamily).toContain('Maple Mono NF');
  expect(root.querySelector<HTMLElement>('.settings-source-font-sample')?.style.fontFamily)
    .toBe(root.querySelector<HTMLElement>('.settings-visual-font-sample')?.style.fontFamily);
  select.value = 'custom';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  const input = root.querySelector<HTMLInputElement>('[aria-label="自定义字体名称"]')!;
  input.value = '霞鹜文楷';
  input.dispatchEvent(new Event('input'));
  await nextTick();
  expect(customFontName.value).toBe('霞鹜文楷');
  expect(root.querySelector<HTMLElement>('.settings-visual-font-sample')?.style.fontFamily).toContain('霞鹜文楷');
  expect(root.querySelector<HTMLElement>('.settings-source-font-sample')?.style.fontFamily)
    .toBe(root.querySelector<HTMLElement>('.settings-visual-font-sample')?.style.fontFamily);
});

it('toggles independent Chinese and English fonts, previews both, and restores both modes without losing choices', async () => {
  visualFontChoice.value = 'serif';
  await openPage('文档外观');
  const toggle = root.querySelector<HTMLButtonElement>('[role="switch"][aria-label="分别设置中英文字体"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(root.querySelector('[aria-label="中文字体"]')).toBeNull();
  toggle.click(); await nextTick();
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(root.querySelector('[aria-label="可视化编辑字体"]')).toBeNull();
  const chinese = root.querySelector<HTMLSelectElement>('[aria-label="中文字体"]')!;
  expect(chinese.value).toBe('serif');
  chinese.value = 'custom'; chinese.dispatchEvent(new Event('change')); await nextTick();
  const name = root.querySelector<HTMLInputElement>('[aria-label="自定义中文字体名称"]')!;
  name.value = '霞鹜文楷'; name.dispatchEvent(new Event('input')); await nextTick();
  const english = root.querySelector<HTMLSelectElement>('[aria-label="英文字体"]')!;
  english.value = 'mono'; english.dispatchEvent(new Event('change')); await nextTick();
  expect(splitFontSettings.value!.chinese).toEqual({ choice: 'custom', customName: '霞鹜文楷' });
  expect(splitFontSettings.value!.english.choice).toBe('mono');
  const preview = root.querySelector<HTMLElement>('.settings-visual-font-sample')!;
  expect(preview.style.fontFamily).toContain('霞鹜文楷');
  expect(preview.style.fontFamily).toContain('Tano Latin Maple Mono NF');
  expect(root.querySelector<HTMLElement>('.settings-source-font-sample')?.style.fontFamily).toBe(preview.style.fontFamily);
  expect(document.querySelector('style[data-tano-editor-fonts]')?.textContent).toContain('unicode-range');
  toggle.click(); await nextTick();
  expect(document.querySelector('style[data-tano-editor-fonts]')).toBeNull();
  expect(root.querySelector<HTMLSelectElement>('[aria-label="可视化编辑字体"]')?.value).toBe('serif');
  toggle.click(); await nextTick();
  expect(root.querySelector<HTMLSelectElement>('[aria-label="中文字体"]')?.value).toBe('custom');
  expect(root.querySelector<HTMLInputElement>('[aria-label="自定义中文字体名称"]')?.value).toBe('霞鹜文楷');
  expect(root.querySelector<HTMLSelectElement>('[aria-label="英文字体"]')?.value).toBe('mono');
});

it('shows the formula preview setting and emits its change', async () => {
  await openPage('编辑器');
  const modeSection = root.querySelector<HTMLElement>('section[aria-labelledby="settings-editor"]')!;
  const interactionSection = root.querySelector<HTMLElement>('section[aria-label="编辑交互"]')!;
  expect(modeSection.textContent).toContain('编辑时预览公式');
  expect(interactionSection.textContent).toContain('标题与列表折叠');
  expect(interactionSection.textContent).toContain('空白块按空格启动 AI');
  expect(modeSection.textContent).not.toContain('渲染数学公式');
  expect(modeSection.textContent).not.toContain('同时显示公式源码');
  expect(modeSection.querySelectorAll('[role="switch"]')).toHaveLength(3);
  expect(interactionSection.querySelectorAll('[role="switch"]')).toHaveLength(2);
  const preview = modeSection.querySelector<HTMLButtonElement>('[aria-label="编辑时预览公式"]')!;
  expect(preview.getAttribute('aria-checked')).toBe('true');
  preview.click();
  expect(preferenceUpdates).toEqual([{ ...defaultEditorPreferences, previewMathWhileEditing: false }]);
});

it('toggles Mermaid preview independently and disables it while source reveal is off', async () => {
  await openPage('编辑器');
  const preview = root.querySelector<HTMLButtonElement>('[aria-label="编辑时预览 Mermaid"]')!;
  expect(preview.getAttribute('aria-checked')).toBe('true');
  preview.click();
  expect(preferenceUpdates).toEqual([{ ...defaultEditorPreferences, previewMermaidWhileEditing: false }]);
  revealMarkdown.value = false;
  await nextTick();
  expect(preview.disabled).toBe(true);
  expect(preview.getAttribute('aria-checked')).toBe('false');
  expect(root.textContent).toContain('Mermaid 面板仍会实时渲染');
  revealMarkdown.value = true;
  await nextTick();
  expect(preview.disabled).toBe(false);
});

it.each(['页面内标题', '文档属性'])('keeps the %s preference in sync with its current value', async (label) => {
  await openPage('文档外观');
  const preference = label === '页面内标题' ? showPageTitle : showDocumentProperties;
  const toggle = root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  toggle.click();
  await nextTick();
  expect(preference.value).toBe(false);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  preference.value = true;
  await nextTick();
  expect(toggle.getAttribute('aria-checked')).toBe('true');
});

it('toggles the directory position preference', async () => {
  await openPage('文档外观');
  const toggle = root.querySelector<HTMLButtonElement>('[aria-label="目录显示在左侧"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  toggle.click();
  await nextTick();
  expect(outlineOnLeft.value).toBe(true);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  toggle.click();
  await nextTick();
  expect(outlineOnLeft.value).toBe(false);
});

it('saves the page title source for the current workspace independently of title visibility', async () => {
  await openPage('文档外观');
  expect(root.querySelector('[aria-label="页面标题来源"]')).toBeNull();
  root.querySelector<HTMLButtonElement>('[aria-label="页面内标题"]')!.click();
  await nextTick();
  expect(showPageTitle.value).toBe(false);
  hostWorkspace.value = { id: 'local-workspace', name: '本地', path: 'C:/Notes' };
  await openPage('基本设置');
  const select = root.querySelector<HTMLSelectElement>('[aria-label="页面标题来源"]')!;
  expect(select.value).toBe('frontmatter-first');
  expect([...select.options].map(option => option.textContent)).toEqual(['文件名', 'YAML title', 'YAML title 优先']);
  expect(select.disabled).toBe(false);
  select.value = 'frontmatter';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  expect(workspaceSettings.value.pageTitleSource).toBe('frontmatter');
  select.value = 'filename';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  expect(workspaceSettings.value.pageTitleSource).toBe('filename');
  expect(workspaceSettingUpdates).toEqual([
    { workspaceId: 'local-workspace', patch: { key: 'pageTitleSource', value: 'frontmatter', previous: 'frontmatter-first' } },
    { workspaceId: 'local-workspace', patch: { key: 'pageTitleSource', value: 'filename', previous: 'frontmatter' } },
  ]);
});

it.each(['标题来源', 'YAML title', '文件名'])('finds the workspace title setting when searching for %s', async (query) => {
  hostWorkspace.value = { id: 'local-workspace', name: '本地', path: 'C:/Notes' };
  await nextTick();
  const input = root.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
  input.value = query; input.dispatchEvent(new Event('input')); await nextTick();
  expect([...root.querySelectorAll('.settings-nav-items button')].map(item => item.textContent?.trim())).toEqual(['基本设置']);
  expect(root.querySelector('[aria-label="页面标题来源"]')).not.toBeNull();
});

it('keeps home settings personal and removes workspace search results when leaving a workspace', async () => {
  expect(root.querySelector('.settings-nav-foot')?.textContent).toContain('主页');
  expect(root.querySelector('.settings-nav')?.textContent).not.toContain('工作区设置');
  hostWorkspace.value = { id: 'a', name: '工作区 A', path: 'C:/A' };
  await openPage('Markdown 与格式');
  const input = root.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
  input.value = 'YAML title'; input.dispatchEvent(new Event('input')); await nextTick();
  expect(root.querySelector('[aria-label="页面标题来源"]')).not.toBeNull();
  hostWorkspace.value = null;
  await nextTick();
  expect(root.querySelector('[aria-label="页面标题来源"]')).toBeNull();
  expect(root.querySelector('#settings-title')?.textContent).toBe('搜索设置');
  expect(root.querySelector('.settings-nav-setting')).toBeNull();
  expect(root.querySelector('.settings-nav-foot')?.textContent).not.toContain('工作区 A');
  input.value = ''; input.dispatchEvent(new Event('input')); await nextTick();
  hostWorkspace.value = { id: 'b', name: '工作区 B', path: 'C:/B' };
  await openPage('基本设置');
  expect(root.querySelector('.settings-nav-foot')?.textContent).toContain('工作区 B');
});

it('lists matching setting rows and opens the exact row from the search result', async () => {
  const input = root.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
  input.value = '主题'; input.dispatchEvent(new Event('input')); await nextTick();
  expect(root.querySelector('#settings-title')?.textContent).toBe('界面外观');
  expect([...root.querySelectorAll('.settings-nav-setting')].map(item => item.textContent?.trim())).toContain('显示模式');
  expect(root.querySelector('[data-settings-key="appearance-theme"]')).not.toBeNull();
  root.querySelector<HTMLButtonElement>('.settings-nav-setting')!.click();
  await nextTick();
  expect(root.querySelector('.settings-nav-setting.selected')?.textContent?.trim()).toBe('显示模式');
});

it('adjusts each editor font size independently and restores its default', async () => {
  await openPage('文档外观');
  const visualPreview = root.querySelector<HTMLElement>('.settings-visual-font-sample')!;
  const sourcePreview = root.querySelector<HTMLElement>('.settings-source-font-sample')!;
  expect(visualPreview.style.fontSize).toBe('16px');
  expect(sourcePreview.style.fontSize).toBe('14px');
  root.querySelector<HTMLButtonElement>('[aria-label="增大可视化编辑字号"]')!.click();
  await nextTick();
  expect(visualFontSize.value).toBe(17);
  expect(sourceFontSize.value).toBe(14);
  expect(root.querySelector('output[aria-label="可视化编辑字号"]')?.textContent).toBe('17 px');
  expect(visualPreview.style.fontSize).toBe('17px');
  expect(sourcePreview.style.fontSize).toBe('14px');
  const visualReset = root.querySelectorAll<HTMLButtonElement>('.settings-font-reset')[0]!;
  visualReset.click();
  await nextTick();
  expect(visualFontSize.value).toBe(16);
  expect(visualReset.disabled).toBe(true);
  expect(visualPreview.style.fontSize).toBe('16px');
  root.querySelector<HTMLButtonElement>('[aria-label="减小 Markdown 源码字号"]')!.click();
  await nextTick();
  expect(sourceFontSize.value).toBe(13);
  expect(visualFontSize.value).toBe(16);
  expect(sourcePreview.style.fontSize).toBe('13px');
  expect(visualPreview.style.fontSize).toBe('16px');
});

it('disables formula preview when Markdown reveal is off and restores its saved choice', async () => {
  await openPage('编辑器');
  const content = root.querySelector<HTMLElement>('section[aria-labelledby="settings-editor"]')!;
  const preview = content.querySelector<HTMLButtonElement>('[aria-label="编辑时预览公式"]')!;
  const folding = root.querySelector<HTMLButtonElement>('[aria-label="标题与列表折叠"]')!;
  expect(preview.disabled).toBe(false);
  expect(preview.getAttribute('aria-checked')).toBe('true');

  revealMarkdown.value = false;
  await nextTick();
  expect(preview.disabled).toBe(true);
  expect(preview.getAttribute('aria-checked')).toBe('false');
  expect(content.textContent).toContain('公式面板仍会实时渲染');
  preview.click();
  expect(preferenceUpdates).toEqual([]);
  expect(folding.disabled).toBe(false);

  revealMarkdown.value = true;
  await nextTick();
  expect(preview.disabled).toBe(false);
  expect(preview.getAttribute('aria-checked')).toBe('true');
});

afterEach(() => {
  app.unmount();
  root.remove();
  setUiLocale('zh-CN');
  localStorage.removeItem(localePreferenceKey);
});

it('opens directly on the complete about page with the current locale slogan', async () => {
  expect(root.querySelector('h2')?.textContent).toBe('关于同页');
  expect(root.querySelector('.settings-about-brand')?.textContent).toContain('Tano / 同页');
  expect(root.querySelector('.settings-version-pill')?.textContent).toBe('1.2.3');
  expect(root.querySelector('.settings-about-slogan')?.textContent).toBe('人与 Agent，在同一页工作。');
  expect(root.textContent).not.toContain('Humans and agents, on the same page.');
  expect(root.textContent).toContain('这是你的本地 Markdown 工作台');
  expect(root.querySelector('.shortcut-settings')).toBeNull();
  expect(root.querySelector('#settings-about-updates')?.textContent).toBe('版本与更新');
  expect(root.textContent).not.toContain('备份恢复与 Agent 工作流');
  expect(root.querySelector('.settings-about-update .update-panel-stub')).not.toBeNull();
  setUiLocale('en-US');
  await nextTick();
  expect(root.querySelector('.settings-about-slogan')?.textContent).toBe('Humans and agents, on the same page.');
  expect(root.textContent).not.toContain('人与 Agent，在同一页工作。');
});

it('toggles developer mode from the about page on desktop and web, and hides it on mobile', async () => {
  const toggle = root.querySelector<HTMLButtonElement>('[role="switch"][aria-label="开发者模式"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  toggle.click();
  await nextTick();
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  toggle.click();
  await nextTick();
  expect(toggle.getAttribute('aria-checked')).toBe('false');

  nativeHost.value = false;
  mobileHost.value = false;
  await nextTick();
  expect(root.querySelector('[role="switch"][aria-label="开发者模式"]')).not.toBeNull();
  expect(root.textContent).toContain('开启后，可在插件中心访问开发者区（导入插件、工坊、开发监听、运行日志与投稿）。');

  mobileHost.value = true;
  await nextTick();
  expect(root.querySelector('[role="switch"][aria-label="开发者模式"]')).toBeNull();
});

it('links the about page to the website, documentation, releases, feedback, and GitHub repository', () => {
  const href = (id: string) => root.querySelector<HTMLAnchorElement>(`[data-about-link="${id}"]`)?.getAttribute('href');
  expect(href('website')).toBe('https://tano.page/');
  expect(href('docs')).toBe('https://tano.page/zh-cn/docs/');
  expect(href('releases')).toBe('https://github.com/Dramwig/Tano/releases');
  expect(href('issues')).toBe('https://github.com/Dramwig/Tano/issues');
  expect(href('github')).toBe('https://github.com/Dramwig/Tano');
  expect(root.querySelector('.settings-about-copy')?.getAttribute('aria-label')).toBe('复制版本信息');
});

it('keeps the about content inside settings navigation', async () => {
  await openPage('界面外观');
  expect(root.querySelector('h2')?.textContent).toBe('界面外观');
  await openPage('文档外观');
  expect(root.querySelector('h2')?.textContent).toBe('文档外观');
  await openPage('编辑器');
  expect(root.querySelector('h2')?.textContent).toBe('编辑器');
  await openPage('关于同页');
  expect(root.querySelector('h2')?.textContent).toBe('关于同页');
  expect(root.querySelector('.settings-about-brand')).not.toBeNull();
});

it('separates interface appearance, document appearance, and editing controls', async () => {
  await openPage('界面外观');
  expect(root.querySelector('select[aria-label="显示模式"]')).not.toBeNull();
  expect(root.querySelector('select[aria-label="默认编辑模式"]')).toBeNull();
  expect(root.querySelector('[aria-label="页面内标题"]')).toBeNull();
  await openPage('文档外观');
  expect(root.querySelector('select[aria-label="显示模式"]')).toBeNull();
  expect(root.querySelector('[aria-label="页面内标题"]')).not.toBeNull();
  expect(root.querySelector('select[aria-label="编辑工具栏"]')).not.toBeNull();
  await openPage('编辑器');
  expect(root.querySelector('select[aria-label="显示模式"]')).toBeNull();
  expect(root.querySelector('select[aria-label="默认编辑模式"]')).not.toBeNull();
  expect(root.querySelector('[aria-label="页面内标题"]')).toBeNull();
  expect(root.querySelector('select[aria-label="编辑工具栏"]')).toBeNull();
});

it('configures individual selection wrappers and disables them with the master switch', async () => {
  await openPage('编辑器');
  const control = (label: string) => root.querySelector<HTMLButtonElement>('[role="switch"][aria-label="' + label + '"]')!;
  expect(control('输入符号包裹选区').getAttribute('aria-checked')).toBe('true');
  expect(control('高亮').getAttribute('aria-checked')).toBe('false');
  expect(control('上标（扩展）').getAttribute('aria-checked')).toBe('false');
  control('上标（扩展）').click();
  await nextTick();
  expect(editorPreferences.value.selectionWrapping?.superscript).toBe(true);
  control('高亮').click();
  await nextTick();
  expect(editorPreferences.value.selectionWrapping?.highlight).toBe(true);
  control('输入符号包裹选区').click();
  await nextTick();
  expect(control('上标（扩展）').disabled).toBe(true);
  expect(editorPreferences.value.selectionWrapping?.enabled).toBe(false);
  control('输入符号包裹选区').click();
  await nextTick();
  expect(control('上标（扩展）').getAttribute('aria-checked')).toBe('true');
  expect(control('高亮').getAttribute('aria-checked')).toBe('true');
});

it('groups Chinese input mappings separately, defaults them off and keeps them independent of wrapping', async () => {
  await openPage('编辑器');
  const section = root.querySelector<HTMLElement>('section[aria-label="中文输入优化"]')!;
  expect(section.previousElementSibling?.getAttribute('aria-label')).toBe('自动补全');
  expect(root.querySelector('section[aria-label="选区符号包裹"] [aria-label="中文 ￥ 映射为 $"]')).toBeNull();
  for (const option of chineseInputOptions) {
    const control = section.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${option.label}"]`)!;
    expect(control.getAttribute('aria-checked')).toBe('false');
    control.click();
    await nextTick();
    expect(editorPreferences.value.chineseInput?.[option.key]).toBe(true);
  }
  root.querySelector<HTMLButtonElement>('[role="switch"][aria-label="输入符号包裹选区"]')!.click();
  await nextTick();
  expect([...section.querySelectorAll<HTMLButtonElement>('[role="switch"]')].every(control => !control.disabled)).toBe(true);
  const comma = section.querySelector<HTMLButtonElement>('[aria-label="中文逗号"][role="switch"]')!;
  comma.click();
  await nextTick();
  expect(editorPreferences.value.chineseInput?.comma).toBe(false);
  expect(editorPreferences.value.chineseInput?.period).toBe(true);
});

it('switches open pages immediately, keeps workspace content and searches English settings', async () => {
  hostWorkspace.value = { id: 'test', name: '主题', path: '/notes' };
  await openPage('界面外观');
  const language = root.querySelector<HTMLSelectElement>('select[aria-label="界面语言"]')!;
  language.value = 'en-US';
  language.dispatchEvent(new Event('change'));
  await nextTick();
  expect(readUiLocale()).toBe('en-US');
  expect(document.documentElement.lang).toBe('en-US');
  expect(root.querySelector('h2')?.textContent).toBe('Interface');
  expect(root.querySelector('select[aria-label="Display mode"]')).not.toBeNull();
  expect(root.querySelector('.settings-nav-foot')?.textContent).toContain('主题');
  await openPage('Keyboard shortcuts');
  expect(root.querySelector('[data-settings-key="shortcut-save"]')?.textContent).toContain('Save now');
  expect(root.querySelector('[data-settings-key="shortcut-bold"]')?.textContent).toContain('Bold');
  expect(root.textContent).toContain('Save now');
  await openPage('Markdown & formatting');
  expect(root.textContent).toContain('Math formulas');
  const search = root.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!;
  search.value = 'language';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  expect(root.querySelector('h2')?.textContent).toBe('Interface');
  search.value = '';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  const englishLanguage = root.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!;
  englishLanguage.value = 'zh-CN';
  englishLanguage.dispatchEvent(new Event('change'));
  await nextTick();
  expect(root.querySelector('h2')?.textContent).toBe('界面外观');
  expect(root.querySelector('select[aria-label="显示模式"]')).not.toBeNull();
});

it('hides online-only pages and exits them when switching to a local workspace', async () => {
  const navigation = () => root.querySelector('.settings-nav')!.textContent;
  expect(navigation()).not.toContain('在线专属设置');
  workspaceMode.value = 'web';
  await nextTick();
  expect(navigation()).not.toContain('在线专属设置');
  hostWorkspace.value = { id: 'online', name: 'Online', path: 'web' };
  await nextTick();
  await openPage('在线专属设置');
  expect(root.querySelector('.extra-settings-mode')).not.toBeNull();
  workspaceMode.value = 'local';
  await nextTick();
  expect(navigation()).not.toContain('在线专属设置');
  expect(root.querySelector('.extra-settings-mode')).toBeNull();
  expect(root.querySelector('#settings-title')?.textContent).toBe('界面外观');
});

it('offers math recognition separately from output and respects math and write permissions', async () => {
  hostWorkspace.value = { id: 'local-workspace', name: '本地', path: 'C:/Notes' };
  await openPage('Markdown 与格式');
  const select = root.querySelector<HTMLSelectElement>('select[aria-label="识别的公式语法"]')!;
  expect(select.value).toBe('all');
  expect([...select.options].map(option => option.value)).toEqual(['all', 'dollar', 'latex']);
  select.value = 'latex'; select.dispatchEvent(new Event('change'));
  expect(capabilityUpdates.at(-1)).toEqual({ mathRecognition: 'latex' });
  capabilities.value.features.math = false; await nextTick();
  expect(select.disabled).toBe(true);
  capabilities.value.features.math = true;
  hostWorkspace.value = { ...hostWorkspace.value, readOnly: true }; await nextTick();
  expect(select.disabled).toBe(true);
});


it('emits a single complete-preset command and reflects matched or customized state', async () => {
  const selected = { color: 'builtin:tano', icons: 'builtin:tano', layout: 'builtin:tano', material: 'builtin:tano', shape: 'builtin:tano' };
  appearance.value = { workspaceId: 'one', mode: 'system', shapes: [], colors: [], icons: [], layouts: [], materials: [],
    presets: [{ id: 'builtin:tano', label: '同页默认', selected }], presetId: 'builtin:tano', selected, active: selected, errors: [] };
  await openPage('界面外观'); await nextTick();
  const card = root.querySelector<HTMLButtonElement>('[data-preset-id="builtin:tano"]')!;
  expect(card.getAttribute('aria-pressed')).toBe('true');
  expect(root.querySelector('[aria-label="为此工作区单独设置"]')).toBeNull();
  card.click(); expect(appearanceSelections).toEqual([{ workspaceId: 'one', kind: 'preset', id: 'builtin:tano' }]);
  appearance.value = { ...appearance.value, presetId: undefined }; await nextTick();
  expect(root.querySelector('.theme-preset-quick-row [aria-pressed="true"]')?.textContent).toContain('当前搭配');
  appearance.value = { ...appearance.value, presets: [{ ...appearance.value.presets[0]!, unavailable: true,
    missing: [{ kind: 'shape', id: 'builtin:new-shape' }, { kind: 'layout', id: 'builtin:new-layout' }] }] };
  await nextTick();
  // Two choices fit in one row, so the unavailable preset is listed inline instead of behind 更多.
  expect(root.querySelector('button[aria-label="更多主题"]')).toBeNull();
  const unavailable = root.querySelector<HTMLButtonElement>('.theme-preset-quick-row [data-preset-id="builtin:tano"]')!;
  expect(unavailable.disabled).toBe(true);
  const reason = root.querySelector('.theme-preset-missing')!;
  expect(unavailable.getAttribute('aria-describedby')).toBe(reason.id);
  expect(unavailable.contains(reason)).toBe(false);
  expect(reason.textContent).toContain('形态与密度 builtin:new-shape');
  expect(reason.textContent).toContain('布局风格 builtin:new-layout');
  expect(reason.textContent).toContain('请安装或更新宿主');
  expect(root.textContent).toContain('偏好在工作区间共用');
});
it('selects colors and icons independently and explains unavailable selections', async () => {
  const active = { color: 'builtin:tano', icons: 'builtin:tano', layout: 'builtin:tano', material: 'builtin:tano', shape: 'builtin:tano' };
  appearance.value = { workspaceId: 'one', mode: 'system', shapes: [], colors: [{ id: 'paper:paper', label: '纸页' }], icons: [{ id: 'lines:lines', label: '线条' }], layouts: [...builtinAppearance.layouts], materials: [], presets: [],
    selected: { ...active, icons: 'missing' }, active, errors: [] };
  await openPage('界面外观'); await nextTick();
  const color = root.querySelector<HTMLSelectElement>('[aria-label="配色主题"]')!;
  const icons = root.querySelector<HTMLSelectElement>('[aria-label="文件与目录图标"]')!;
  expect(icons.value).toBe('missing');
  expect(root.textContent).toContain('原主题当前不可用，已使用「同页线框」。');
  expect(color.selectedOptions[0]?.textContent).toBe('中性灰');
  expect(icons.options[0]?.textContent).toBe('同页线框');
  expect(root.querySelector('[aria-label="形态与密度"] option')?.textContent).toBe('标准圆角');
  color.value = 'paper:paper'; color.dispatchEvent(new Event('change')); await nextTick();
  icons.value = 'lines:lines'; icons.dispatchEvent(new Event('change')); await nextTick();
  expect(appearanceSelections).toEqual([{ workspaceId: 'one', kind: 'color', id: 'paper:paper' }, { workspaceId: 'one', kind: 'icons', id: 'lines:lines' }]);
  const layout = root.querySelector<HTMLSelectElement>('[aria-label="布局风格"]')!;
  expect(layout.selectedOptions[0]?.textContent).toBe('贴边布局');
  layout.value = 'builtin:paper'; layout.dispatchEvent(new Event('change')); await nextTick();
  expect(appearanceSelections.at(-1)).toEqual({ workspaceId: 'one', kind: 'layout', id: 'builtin:paper' });
  appearance.value = { ...appearance.value, materials: [...builtinAppearance.materials!] };
  await nextTick();
  const material = root.querySelector<HTMLSelectElement>('[aria-label="材质"]')!;
  expect([...material.options].map(option => option.textContent)).toEqual(['平面', '立体卡片', '纸纹', '磨砂玻璃', '液态玻璃']);
  material.value = 'builtin:raised'; material.dispatchEvent(new Event('change')); await nextTick();
  expect(appearanceSelections.at(-1)).toEqual({ workspaceId: 'one', kind: 'material', id: 'builtin:raised' });
});

beforeAll(async () => {
  const { uiLocales } = await import('../../i18n/locale');
  await Promise.all([preloadAllSettingsPages(), ...uiLocales.map(preloadUiLocale)]);
});

it('exposes autocomplete switches and separate Chinese syntax defaults', async () => {
 await openPage('编辑器');
 const section = root.querySelector('section[aria-label="自动补全"]')!;
 expect(section.querySelectorAll('[role="switch"]')).toHaveLength(4);
 const spacing = section.querySelector<HTMLButtonElement>('[aria-label="输入时自动补空格"]')!;
 expect(spacing.getAttribute('aria-checked')).toBe('false');
 spacing.click();
 await nextTick();
 expect(spacing.getAttribute('aria-checked')).toBe('true');
 expect(editorPreferences.value.autoSpacing).toBe(false);
 expect(root.querySelector('[data-settings-key="editing-chinese-input-quoteMarker"] [role="switch"]')?.getAttribute('aria-checked')).toBe('true');
 expect(root.querySelector('section[aria-label="中文输入优化"]')?.textContent).toContain('全局映射');
});

it('forwards the about-extra slot into the about page and matches compatibility searches', async () => {
  const search = root.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
  search.value = '兼容';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  expect(root.querySelector('#settings-title')?.textContent).toBe('关于同页');

  const slotHost = document.createElement('div');
  document.body.append(slotHost);
  const slotApp = createApp(
    defineComponent(() => () =>
      h(
        SettingsPanel,
        {
          workspace: null,
          mode: 'local',
          native: true,
          mobile: false,
          defaultSource: false,
          theme: 'system',
          visualFontChoice: 'system',
          customFontName: '',
          revealMarkdown: true,
          showPageTitle: true,
          showDocumentProperties: true,
          showDocumentDiscussion: true,
          showOutline: true,
          visualFontSize: 16,
          sourceFontSize: 14,
          historyEnabled: false,
          version: '1.2.3',
          initialPage: 'about',
        },
        {
          'about-extra': () => h('section', { class: 'settings-section about-extra-stub' }, '扩展兼容区'),
        },
      ),
    ),
  );
  try {
    slotApp.mount(slotHost);
    await nextTick();
    expect(slotHost.querySelector('.settings-about .about-extra-stub')?.textContent).toBe('扩展兼容区');
  } finally {
    slotApp.unmount();
    slotHost.remove();
  }
});
