// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive } from 'vue';
import type { App } from 'vue';
import type { UpdateCandidate, UpdatePhase } from '../../../updates/controller';
import type { UpdateAdvisory } from '../../../updates/update-view';
import UpdatePanel from './UpdatePanel.vue';

const openExternalUrl = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock('../../../files/attachments', () => ({ openExternalUrl }));
const mocks = vi.hoisted(() => ({ check: vi.fn(), download: vi.fn(), install: vi.fn() }));
const state = reactive({
  status: { configured: false, currentVersion: '1.2.3', reason: '未配置更新服务' } as Record<string, unknown> | undefined,
  phase: 'idle' as UpdatePhase,
  candidate: undefined as UpdateCandidate | undefined,
  progress: { downloaded: 0 } as { downloaded: number; total?: number; ratio?: number },
  error: '',
  busy: false,
});
vi.mock('../../../stores/updates', () => ({ useUpdatesStore: () => ({ state, ...mocks }) }));
const advisory = reactive({ current: undefined as UpdateAdvisory | undefined, check: vi.fn() });

let app: App;
let root: HTMLDivElement;
const status = () => state.status as Record<string, unknown>;
const title = () => root.querySelector('h4')?.textContent;
const action = (kind: string) => root.querySelector<HTMLButtonElement>(`[data-action="${kind}"]`);
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, {
    status: { configured: true, currentVersion: '1.2.3', reason: null },
    phase: 'idle', candidate: undefined, progress: { downloaded: 0 }, error: '', busy: false,
  });
  advisory.current = undefined;
  root = document.createElement('div');
  document.body.append(root);
  app = createApp({ render: () => h(UpdatePanel, { version: '1.2.3', advisory }) });
  app.mount(root);
});
afterEach(() => {
  app.unmount();
  root.remove();
});

it('explains installs without an updater and links to the official installer without checking an unpinned feed', async () => {
  Object.assign(status(), { configured: false, reason: '此安装包未配置更新源' });
  await nextTick();
  expect(title()).toBe('此安装包不支持自动更新');
  expect(root.textContent).toContain('未配置更新源');
  expect(root.querySelectorAll('button')).toHaveLength(1);
  action('open-downloads')!.click();
  await nextTick();
  expect(openExternalUrl).toHaveBeenCalledWith('https://tano.page/zh-cn/download/');
  expect(mocks.check).not.toHaveBeenCalled();
});

it('promotes the download link when the server knows a newer version the updater cannot deliver', async () => {
  Object.assign(status(), { configured: false, reason: '' });
  advisory.current = { status: 'recommended', latestVersion: '1.3.0' };
  await nextTick();
  expect(title()).toBe('发现新版本 1.3.0');
  expect(action('open-downloads')!.classList.contains('primary')).toBe(true);
  expect(root.textContent).toContain('查看更新说明');
});

it('keeps status failures visible with a working retry action', async () => {
  Object.assign(state, { status: undefined, error: 'status IPC unavailable' });
  await nextTick();
  expect(title()).toBe('检查更新失败');
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('status IPC unavailable');
  const retry = action('check')!;
  expect(retry.disabled).toBe(false);
  retry.click();
  expect(mocks.check).toHaveBeenCalledOnce();
  expect(advisory.check).toHaveBeenCalledOnce();
});

it('keeps Local manual downloads on the Local channel', async () => {
  Object.assign(status(), { configured: false, downloadUrl: 'https://tano.page/zh-cn/download/#local' });
  await nextTick();
  action('open-downloads')!.click();
  await nextTick();
  expect(openExternalUrl).toHaveBeenCalledWith('https://tano.page/zh-cn/download/#local');
});

it('opens the Local release announcement without requesting a native download', async () => {
  Object.assign(status(), { configured: false, manual: true, downloadUrl: 'https://tano.page/zh-cn/download/#local' });
  state.phase = 'available';
  state.candidate = { id: 'core-v1.2.4', version: '1.2.4', notes: '', manualUrl: 'https://github.com/Dramwig/Tano/releases/tag/core-v1.2.4' };
  await nextTick();
  expect(title()).toBe('发现新版本 1.2.4');
  expect(root.textContent).toContain('手动下载安装');
  action('open-release')!.click();
  await nextTick();
  expect(openExternalUrl).toHaveBeenCalledWith(state.candidate.manualUrl);
  expect(mocks.download).not.toHaveBeenCalled();
  expect(mocks.install).not.toHaveBeenCalled();
});

it('reports a failed attempt to open the download page', async () => {
  Object.assign(status(), { configured: false, reason: '' });
  openExternalUrl.mockRejectedValueOnce(new Error('browser unavailable'));
  await nextTick();
  expect(root.textContent).toContain('请从官网下载安装包覆盖安装');
  action('open-downloads')!.click();
  await nextTick(); await nextTick();
  expect(root.textContent).toContain('browser unavailable');
});

it('walks through check, download with progress, and install as one status', async () => {
  action('check')!.click();
  expect(mocks.check).toHaveBeenCalledOnce();

  state.phase = 'current';
  await nextTick();
  expect(title()).toBe('已是最新版本');

  state.candidate = { id: 'update', version: '1.2.4', notes: '修复与改进' };
  state.phase = 'available';
  await nextTick();
  expect(title()).toBe('发现新版本 1.2.4');
  expect(root.textContent).toContain('修复与改进');
  action('download')!.click();
  expect(mocks.download).toHaveBeenCalledOnce();

  Object.assign(state, { phase: 'downloading', busy: true, progress: { downloaded: 2 * 1024 * 1024, total: 8 * 1024 * 1024 } });
  await nextTick();
  expect(title()).toBe('正在下载 1.2.4');
  expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25');
  expect(root.textContent).toContain('2.0 / 8.0 MiB');
  expect(root.querySelectorAll('.update-button')).toHaveLength(0);

  Object.assign(state, { phase: 'ready', busy: false });
  await nextTick();
  expect(title()).toBe('新版本 1.2.4 已准备就绪');
  expect(root.textContent).toContain('先保存所有文档');
  action('install')!.click();
  expect(mocks.install).toHaveBeenCalledOnce();

  state.error = '还有未保存内容或冲突，请先保存或另存副本。';
  await nextTick();
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('冲突');
});

it('merges server compatibility verdicts into the same status', async () => {
  state.phase = 'current';
  advisory.current = { status: 'blocked', minimumVersion: '1.3.0', latestVersion: '1.3.2' };
  await nextTick();
  expect(title()).toBe('需要更新才能继续使用云服务');
  expect(root.querySelector('.update-status')?.getAttribute('data-tone')).toBe('danger');
  expect(root.querySelector('.update-notice')?.textContent).toContain('最低支持版本：1.3.0');
  expect(action('open-downloads')!.classList.contains('primary')).toBe(true);

  advisory.current = { status: 'deprecated', deprecatedAfter: '2027-03-01' };
  await nextTick();
  expect(title()).toBe('此版本即将停止支持');
  expect(root.querySelector('.update-notice')?.textContent).toContain('2027-03-01');

  advisory.current = { status: 'supported', serverOutdated: true };
  await nextTick();
  expect(title()).toBe('已是最新版本');
  expect(root.querySelector('.update-notice')?.textContent).toContain('服务器管理员');
});

it('links unpackaged Microsoft Store builds to the Store listing instead of the EXE installer page', async () => {
  Object.assign(status(), {
    channel: 'microsoft-store',
    configured: false,
    reason: '此版本由 Microsoft Store 管理更新',
    downloadUrl: 'https://apps.microsoft.com/detail/9P3925SGRTB0',
  });
  await nextTick();
  expect(title()).toBe('需要从 Microsoft Store 启动才能检查更新');
  const button = action('open-downloads')!;
  expect(button.textContent).toContain('打开 Microsoft Store');
  button.click();
  await nextTick();
  expect(openExternalUrl).toHaveBeenCalledWith('https://apps.microsoft.com/detail/9P3925SGRTB0');
});

it('checks, downloads, and installs packaged Microsoft Store updates in the app', async () => {
  Object.assign(status(), { channel: 'microsoft-store', configured: true, downloadUrl: 'https://apps.microsoft.com/detail/9P3925SGRTB0' });
  state.phase = 'current';
  await nextTick();
  expect(title()).toBe('已是最新版本');
  action('check')!.click();
  expect(mocks.check).toHaveBeenCalledOnce();

  // The Store may not report a product version for the pending package.
  state.candidate = { id: 'store', version: '', notes: '' };
  state.phase = 'available';
  await nextTick();
  expect(title()).toBe('Microsoft Store 有可用更新');
  expect(root.textContent).toContain('系统窗口');
  action('download')!.click();
  expect(mocks.download).toHaveBeenCalledOnce();

  Object.assign(state, { phase: 'downloading', busy: true, progress: { downloaded: 0, ratio: 0.42 } });
  await nextTick();
  expect(title()).toBe('正在下载更新');
  expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('42');
  expect(root.textContent).toContain('42%');

  Object.assign(state, { phase: 'ready', busy: false });
  await nextTick();
  expect(title()).toBe('更新已准备就绪');
  action('install')!.click();
  expect(mocks.install).toHaveBeenCalledOnce();
  expect(openExternalUrl).not.toHaveBeenCalled();
});
