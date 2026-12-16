import { expect, it } from 'vitest';
import { advisoryNeedsAttention, newerVersion, resolveUpdateView, type UpdaterState } from './update-view';

const updater = (patch: Partial<UpdaterState> = {}): UpdaterState => ({
  phase: 'current',
  status: { currentVersion: '1.2.3', configured: true, reason: null },
  progress: { downloaded: 0 },
  error: '',
  busy: false,
  ...patch,
});

it('compares product versions and ignores older or invalid server hints', () => {
  expect(newerVersion('1.3.0', '1.2.9')).toBe('1.3.0');
  expect(newerVersion('1.2.3', '1.2.3')).toBeUndefined();
  expect(newerVersion('1.1.9', '1.2.0')).toBeUndefined();
  expect(newerVersion('next', '1.2.0')).toBeUndefined();
});

it('hides the status on hosts without an updater unless the server needs attention', () => {
  expect(resolveUpdateView({ version: '1.2.3' })).toBeUndefined();
  expect(resolveUpdateView({ version: '1.2.3', advisory: { status: 'supported' } })).toBeUndefined();
  expect(advisoryNeedsAttention({ status: 'supported', serverOutdated: true })).toBe(true);
  const web = resolveUpdateView({ version: '1.2.3', advisory: { status: 'recommended', latestVersion: '1.4.0' } })!;
  expect(web).toMatchObject({ tone: 'info', title: '发现新版本 1.4.0', nextVersion: '1.4.0' });
  expect(web.actions.map(action => action.kind)).toEqual(['check']);
});

it('keeps a single recommended action per updater phase', () => {
  const kinds = (patch: Partial<UpdaterState>) =>
    resolveUpdateView({ version: '1.2.3', updater: updater(patch) })!.actions.map(action => `${action.kind}${action.primary ? '*' : ''}`);
  const candidate = { id: 'u', version: '1.3.0', notes: '' };
  expect(kinds({ phase: 'current' })).toEqual(['check']);
  expect(kinds({ phase: 'checking', busy: true })).toEqual([]);
  expect(kinds({ phase: 'available', candidate })).toEqual(['download*']);
  expect(kinds({ phase: 'downloading', busy: true, candidate })).toEqual([]);
  expect(kinds({ phase: 'ready', candidate })).toEqual(['install*']);
  expect(kinds({ phase: 'idle', error: 'offline' })).toEqual(['check']);
  expect(kinds({ phase: 'available', candidate: { ...candidate, manualUrl: 'https://github.com/Dramwig/Tano/releases/tag/core-v1.3.0' } }))
    .toEqual(['open-release*']);
});

it('reports indeterminate progress when the package size is unknown', () => {
  const view = resolveUpdateView({
    version: '1.2.3',
    updater: updater({ phase: 'downloading', busy: true, candidate: { id: 'u', version: '1.3.0', notes: '' }, progress: { downloaded: 3 * 1024 * 1024 } }),
  })!;
  expect(view.progress).toEqual({ value: undefined, text: '3.0 MiB' });
});

it('lets a blocked server verdict override an up-to-date updater', () => {
  const view = resolveUpdateView({
    version: '1.2.3',
    updater: updater(),
    advisory: { status: 'blocked', latestVersion: '1.3.0', reason: '协议已升级。' },
  })!;
  expect(view).toMatchObject({ tone: 'danger', title: '需要更新才能继续使用云服务', nextVersion: '1.3.0' });
  expect(view.actions.map(action => action.kind)).toEqual(['open-downloads', 'check']);
  expect(view.notice?.text).toContain('协议已升级。');
});
