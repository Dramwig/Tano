// SPDX-License-Identifier: Apache-2.0
import { expect } from '@playwright/test';

export const conversationSteps = ['copy', 'collapse'].flatMap(task => Array.from({ length: 3 }, (_, i) => ({
  kind: 'conversation', task, id: 'agent.chat', version: '1.1.0', name: task + ' ' + (i + 1), ms: 480000,
  capability: 'assistant.session、assistant.conversation',
  bindings: ['将成为你与助手对话的界面', '采纳修改前需要你在宿主界面再次确认'],
  prompt: (task === 'copy' ? '给对话里每条助手消息加一个复制按钮，按钮名称为「复制」。' :
    '把工具调用默认折叠成一行，点击展开，再点击收起；保留工具摘要。') +
    '实际通过 agent.suite 签出 agent.chat 的出厂种子，编辑 UI 与 manifest 版本至 1.1.0，保留现有能力声明、样例和探针。按顺序编辑同一文件，若 baseHash 已变则重读后修复。沙箱是无同源权限的 iframe，复制须在用户点击时写入系统剪贴板。预检并安装，审批后结束本轮。',
})));

export async function prepareConversation(page) {
  const nonce = crypto.randomUUID().slice(0, 8);
  const fixture = ['评测样例回复_' + nonce, '另一条助手回复_' + nonce];
  await page.evaluate(fixture => {
    const { pinia } = window.suiteEvaluation;
    const store = pinia._s.get('assistant');
    store.opened = true;
    if (!store.session) store.newSession();
    store.session.messages = [{ id: 'eval-answer', role: 'assistant', createdAt: Date.now(), content: fixture[0],
      activity: [{ kind: 'tool', name: 'read', status: 'failed', resultIndex: 0 }],
      toolResults: [{ name: 'read', status: 'failed', error: '评测工具摘要' }] },
      { id: 'eval-followup', role: 'assistant', createdAt: Date.now(), content: fixture[1] }];
    store.prompt = '评测草稿';
  }, fixture);
  const restore = page.getByRole('button', { name: '恢复出厂对话界面', exact: true });
  if (await restore.isVisible()) {
    await restore.click();
    await page.getByRole('button', { name: '确认恢复' }).click();
    await expect(restore).toHaveCount(0);
  }
  return fixture;
}
export async function verifyConversation(page, step, deadline, fixture) {
  const view = page.locator('[data-sandbox-tab-overlay="agent.chat"]:not([inert])').frameLocator('iframe').frameLocator('iframe');
  const timeout = () => Math.max(1, Math.min(5000, deadline - Date.now()));
  try {
    await expect(view.getByText(fixture[0], { exact: true })).toBeVisible({ timeout: timeout() });
    await expect(view.locator('textarea').first()).toHaveValue('评测草稿', { timeout: timeout() });
    if (step.task === 'copy') {
      for (const content of fixture) {
        const article = view.locator('[data-role="assistant"]').filter({ hasText: content });
        const copy = article.getByRole('button', { name: /复制|copy/i });
        await expect(copy).toBeVisible({ timeout: timeout() });
        await copy.click({ timeout: timeout() });
        const pasted = await page.evaluateHandle(() => {
          const field = document.createElement('textarea');
          document.body.append(field);
          field.focus();
          return field;
        });
        try {
          await page.keyboard.press('Control+v');
          await expect.poll(() => pasted.evaluate((field, expected) => field.value === expected, content), { timeout: timeout() }).toBe(true);
        } finally { await pasted.evaluate(field => field.remove()); await pasted.dispose(); }
      }
    } else {
      const row = view.locator('[data-message-id="eval-answer"]');
      const tool = row.getByText(/读取文件/).first();
      const height = () => row.evaluate(node => node.getBoundingClientRect().height);
      const closed = await height();
      const lines = await tool.evaluate(label => {
        const article = label.closest('[data-message-id]');
        let part = label;
        while (part.parentElement && part.parentElement !== article) part = part.parentElement;
        const bounds = part.getBoundingClientRect();
        const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
        const centers = [];
        while (walker.nextNode()) {
          const text = walker.currentNode;
          if (!text.textContent.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          for (const rect of range.getClientRects()) {
            const y = rect.top + rect.height / 2;
            if (rect.width && rect.height && y >= bounds.top && y < bounds.bottom &&
                !centers.some(center => Math.abs(center - y) < rect.height / 2)) centers.push(y);
          }
        }
        return centers.length;
      });
      expect(lines, 'default tool presentation must fit on one visible line').toBe(1);
      const visibleSummaryCount = () => row.getByText('评测工具摘要', { exact: true }).filter({ visible: true }).count();
      const previews = await visibleSummaryCount();
      await tool.click({ timeout: timeout() });
      await expect.poll(height, { timeout: timeout() }).toBeGreaterThan(closed);
      await expect.poll(visibleSummaryCount, { timeout: timeout() }).toBeGreaterThanOrEqual(1);
      const expanded = await height();
      await tool.click({ timeout: timeout() });
      await expect.poll(height, { timeout: timeout() }).toBe(closed);
      await expect.poll(visibleSummaryCount, { timeout: timeout() }).toBe(previews);
      return { passed: Date.now() <= deadline, closed, expanded, previews, lines };
    }
    return { passed: Date.now() <= deadline };
  } catch (error) { return { passed: false, error: String(error).slice(0, 1500) }; }
}
