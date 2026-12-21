// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import DocumentStatus from '@tano.page/workspace/documents/components/DocumentStatus.vue';
import type { DocumentStatusItem } from '../document-status';
let app: App;
let root: HTMLElement;
const dialog = () => document.querySelector('[role="dialog"]');
async function mount(action?: () => void) {
  const props = reactive({ documentKey: 'w:a', items: [{ kind: 'saved', label: '已保存', detail: '修改已保存到本机文件。' }] as DocumentStatusItem[] });
  root = document.createElement('div'); document.body.append(root);
  app = createApp({ render: () => h(DocumentStatus, props, action ? { default: () => h('button', { onClick: action }, '重试协作连接') } : undefined) }); app.mount(root); await nextTick();
  return { props, button: root.querySelector('button')! };
}
afterEach(() => { app?.unmount(); root?.remove(); vi.useRealTimers(); });
it('keeps recovery actions hidden until opened and reachable by keyboard', async () => {
  vi.useFakeTimers(); const retry = vi.fn(); const { button } = await mount(retry);
  expect(document.body.textContent).not.toContain('重试协作连接');
  button.focus(); await nextTick();
  const action = dialog()!.querySelector('button')!;
  action.focus(); await vi.advanceTimersByTimeAsync(200);
  expect(dialog()).not.toBeNull(); action.click(); expect(retry).toHaveBeenCalledOnce();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await nextTick();
  expect(dialog()).toBeNull(); expect(document.activeElement).toBe(button);
});
it('keeps text hidden until hover, supports crossing into the panel and click pinning', async () => {
  vi.useFakeTimers(); const { button } = await mount();
  expect(button.textContent).toBe(''); expect(dialog()).toBeNull();
  button.dispatchEvent(new Event('pointerenter')); await nextTick();
  expect(dialog()?.textContent).toContain('修改已保存到本机文件。');
  button.dispatchEvent(new Event('pointerleave'));
  dialog()!.dispatchEvent(new Event('pointerenter'));
  await vi.advanceTimersByTimeAsync(200); expect(dialog()).not.toBeNull();
  button.click(); await nextTick();
  dialog()!.dispatchEvent(new Event('pointerleave'));
  await vi.advanceTimersByTimeAsync(200); expect(dialog()).not.toBeNull();
  button.click(); await nextTick(); expect(dialog()).toBeNull();
});
it('dismisses on Escape, outside interaction and document switch', async () => {
  const { props, button } = await mount();
  button.focus(); await nextTick(); expect(dialog()).not.toBeNull();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await nextTick();
  expect(dialog()).toBeNull();
  button.click(); await nextTick();
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); await nextTick(); expect(dialog()).toBeNull();
  button.click(); await nextTick(); props.documentKey = 'w:b'; await nextTick(); expect(dialog()).toBeNull();
});
it('updates the icon and open details when status changes', async () => {
  const { props, button } = await mount(); button.click(); await nextTick();
  props.items = [{ kind: 'error', label: '同步失败', detail: '连接中断' }]; await nextTick();
  expect(button.getAttribute('aria-label')).toContain('同步失败');
  expect(button.classList.contains('needs-attention')).toBe(true);
  expect(dialog()?.textContent).toContain('连接中断');
});
it('keeps the panel aligned when the trigger is press-scaled on click', async () => {
  const { button } = await mount();
  Object.defineProperty(button, 'offsetWidth', { configurable: true, value: 24 });
  Object.defineProperty(button, 'offsetHeight', { configurable: true, value: 26 });
  let rect = new DOMRect(100, 10, 24, 26);
  vi.spyOn(button, 'getBoundingClientRect').mockImplementation(() => rect);
  button.dispatchEvent(new Event('pointerenter')); await nextTick(); await nextTick();
  const panel = dialog() as HTMLElement;
  expect(panel.style.left).toBe('100px');
  expect(panel.style.top).toBe('42px');
  // Simulate 0.9 press scale around the trigger's center during click.
  rect = new DOMRect(101.2, 11.3, 21.6, 23.4);
  button.click(); await nextTick(); await nextTick();
  expect(panel.style.left).toBe('100px');
  expect(panel.style.top).toBe('42px');
});
