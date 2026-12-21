// SPDX-License-Identifier: Apache-2.0
import { t } from '@tano.page/workbench/i18n';

/** The old host didn't persist its channel. Finish startup with a visible
 * review screen so a hidden native window never waits on the user's reply. */
export function reviewExecutionUpgrade(save: (enabled: boolean) => Promise<void>) {
  const root = document.getElementById('app');
  if (!root) throw new Error('找不到工作台根元素');
  const main = document.createElement('main');
  main.dataset.upgradeReview = 'execution';
  main.style.cssText = 'max-width:34rem;margin:10vh auto;padding:24px;line-height:1.6;overflow:auto;max-height:80vh';
  const title = document.createElement('h1');
  title.textContent = t('确认旧版执行服务设置');
  const detail = document.createElement('p');
  detail.textContent = t('旧版没有记录执行服务开关。若之前使用开发版并启用了执行服务，可继续启用。稳定版用户或不确定时请选择保持停用。运行任务仍需单独授权。');
  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:12px;flex-wrap:wrap';
  main.append(title, detail, actions);
  let pending = false;
  for (const enabled of [false, true]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.executionChoice = String(enabled);
    button.textContent = enabled ? t('继续启用执行服务') : t('保持停用');
    button.style.cssText = 'padding:8px 16px;border:1px solid currentColor;border-radius:6px;cursor:pointer';
    button.onclick = async event => {
      if (!event.isTrusted || pending) return;
      pending = true;
      for (const control of actions.querySelectorAll('button')) control.disabled = true;
      try {
        await save(enabled);
        location.reload();
      } catch {
        detail.setAttribute('role', 'alert');
        detail.textContent = t('档案未能保存，请重新载入后核对设置。');
        button.disabled = false;
        button.textContent = t('重新载入');
        button.onclick = () => location.reload();
      }
    };
    actions.append(button);
  }
  root.replaceChildren(main);
  actions.querySelector('button')!.focus();
}
