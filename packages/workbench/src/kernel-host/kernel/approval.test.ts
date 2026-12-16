// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { KERNEL_ABI_VERSION, type ModuleApproval } from '@tano.page/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { createApprovalPresenter } from './approval';
import { createFactoryAgentRestore } from './restore-agent';
import { createKernelHostChrome, createTakeoverBar } from './window-bar';

const request: ModuleApproval = {
  operation: 'install',
  manifest: { id: 'local.board', version: '1.0.0', origin: 'user', domain: 'sandboxed', abi: KERNEL_ABI_VERSION,
    requires: [{ name: 'workspace.files' }, { name: 'workspace.write', optional: true }], surfaces: ['root'] },
  takesRoot: true, bytes: 120, hash: 'a'.repeat(64), diff: '+const title = "<h1>Board</h1>";',
  bindings: [],
  report: { errors: [], warnings: [{ code: 'example', location: 'worker', message: '请审阅' }] },
};

afterEach(() => document.body.replaceChildren());

it('shows approval details, defaults focus to reject, reveals the literal diff and declines on Escape', async () => {
  const present = createApprovalPresenter();
  const result = present(request);
  const layer = document.querySelector<HTMLElement>('[data-kernel-chrome="approval"]')!;
  const dialog = layer.shadowRoot!.querySelector('dialog')!;
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain('接管整个窗口');
  expect(dialog.textContent).toContain('local.board · 1.0.0 · 来源：用户');
  expect(dialog.textContent).toContain('workspace.write（可选）');
  expect(dialog.textContent).toContain(request.hash);
  expect(dialog.textContent).toContain('120 字节');
  expect(dialog.textContent).toContain('预检警告 · worker · 请审阅');
  expect(layer.shadowRoot!.activeElement?.textContent).toBe('拒绝');
  const details = dialog.querySelector('details')!;
  expect(details.open).toBe(false);
  details.querySelector('summary')!.click();
  expect(details.open).toBe(true);
  expect(details.querySelector('pre')?.textContent).toBe(request.diff);
  expect(details.querySelector('h1')).toBeNull();
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await expect(result).resolves.toBe(false);
  expect(layer.isConnected).toBe(false);
});

it('approves from the trusted dialog and cancels a pending prompt when the caller aborts', async () => {
  const present = createApprovalPresenter();
  const approved = present(request);
  const shadow = document.querySelector('[data-kernel-chrome="approval"]')!.shadowRoot!;
  [...shadow.querySelectorAll('button')].find(node => node.textContent === '批准')!.click();
  await expect(approved).resolves.toBe(true);
  const controller = new AbortController();
  const canceled = present(request, controller.signal);
  controller.abort();
  await expect(canceled).resolves.toBe(false);
});

it('highlights module-management privilege while keeping reject focused', async () => {
  const present = createApprovalPresenter();
  const outcome = present({ ...request, privileged: true });
  const shadow = document.querySelector('[data-kernel-chrome="approval"]')!.shadowRoot!;
  expect(shadow.querySelector('dialog')?.textContent).toContain('可修改其他模块');
  expect(shadow.activeElement?.textContent).toBe('拒绝');
  (shadow.activeElement as HTMLButtonElement).click();
  await expect(outcome).resolves.toBe(false);
});

it('lists each binding as literal text in the approval dialog', async () => {
  const bindings = ['添加标签页「<番茄钟>」', '添加命令「开始」', '添加命令「暂停」'];
  const result = createApprovalPresenter()({ ...request, takesRoot: false, bindings });
  const dialog = document.querySelector('[data-kernel-chrome="approval"]')!.shadowRoot!;
  expect([...dialog.querySelectorAll('ul[aria-label="工作台贡献"] li')].map(item => item.textContent)).toEqual(bindings);
  expect(Array.from(dialog.querySelectorAll('li')).every(item => item.childElementCount === 0)).toBe(true);
  (dialog.activeElement as HTMLButtonElement).click();
  await expect(result).resolves.toBe(false);
});
it('provides an exit on the browser window bar', () => {
  const bar = document.createElement('header');
  const exit = vi.fn();
  createTakeoverBar()(bar, request.manifest, exit);
  expect(bar.textContent).toContain('local.board');
  const buttons = bar.querySelectorAll('button');
  expect(buttons).toHaveLength(1);
  buttons[0].click();
  expect(exit).toHaveBeenCalledOnce();
});

it('asks once before resetting the agent and lets the user cancel without changing it', async () => {
  const restore = vi.fn().mockResolvedValue({ ok: true, version: '1.0.0' });
  const report = vi.fn();
  const requestRestore = createFactoryAgentRestore(restore, report);
  const chrome = createKernelHostChrome(document, requestRestore);
  chrome.onNotice({ kind: 'boot-skip', id: 'agent.suite', message: 'Interrupted' });
  const notice = document.querySelector('[data-kernel-chrome="notice"]')!;
  const entry = notice.querySelector('button')!;
  expect(entry.textContent).toBe('恢复出厂 Agent');
  entry.click();
  const query = () => document.querySelector('[data-kernel-chrome="restore-agent"]')!.shadowRoot!;
  expect(query().activeElement?.textContent).toBe('取消');
  (query().activeElement as HTMLButtonElement).click();
  expect(restore).not.toHaveBeenCalled();
  entry.click();
  entry.click();
  expect(document.querySelectorAll('[data-kernel-chrome="restore-agent"]')).toHaveLength(1);
  [...query().querySelectorAll('button')].find(button => button.textContent === '确认恢复')!.click();
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith('已恢复出厂 Agent 1.0.0。', true));
  expect(restore).toHaveBeenCalledOnce();
});
