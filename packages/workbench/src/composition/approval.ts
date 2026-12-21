// SPDX-License-Identifier: Apache-2.0
import { t } from '../i18n/i18n';
import {
  presentTrustedDecision,
  type TrustedDecisionOptions,
} from '../kernel-host/trust-surface/decision-dialog';
import type { ProfileTicket } from './profiles';

/**
 * Host-owned composition approval surface (ADR 0007 S4).
 * Routes both user composition changes and Agent composition proposals through
 * `trust-surface`'s single `presentTrustedDecision` dialog.
 */
export function confirmProfileChange(
  ticket: ProfileTicket,
  reason: string,
  agent: boolean,
  doc: Document = document,
  options?: TrustedDecisionOptions,
): Promise<boolean> {
  const { target, composition } = ticket;
  const { home, modules } = composition.selection;
  const details = [`${t('首页')}  ${home ?? t('自动选择')}`];
  // A preference can change future suite membership without changing the
  // current runtime. Installed packages have a separate, digest-bound notice.
  const installed = new Set(composition.installations.map(item => item.id));
  const manual = Object.keys(modules).filter(id => !installed.has(id));

  for (const [label, list] of [
    [t('套件'), composition.selection.suites],
    [t('手动开'), manual.filter(id => modules[id])],
    [t('手动关'), manual.filter(id => !modules[id])],
    [t('启用'), composition.enable],
    [t('停用'), composition.disable],
    [t('本机缺席'), [...composition.absentModules, ...composition.absentSuites]],
  ] as const) {
    if (list.length) details.push(`${label}  ${list.join('、')}`);
  }

  for (const item of composition.installations) {
    if (item.preference === item.previousPreference) continue;
    const label =
      item.preference === undefined
        ? t('跟随种子')
        : item.preference
          ? t('希望启用')
          : t('希望停用');
    details.push(
      `${t('Agent 生成')} · ${item.id} v${item.version} · ${label}（${t('只保存偏好，不改变授权和运行版本')}）\n${item.digest}`,
    );
  }

  for (const item of composition.modules) {
    if (item.affectedSessions.length) {
      details.push(`${item.id} ${t('影响会话')}  ${item.affectedSessions.join('、')}`);
    }
    if (item.permissions.length) {
      details.push(`${item.id} ${t('申请能力')}  ${item.permissions.join('、')}`);
    }
    if (item.missing.length) {
      details.push(`${item.id} ${t('等待')}  ${item.missing.join('、')}`);
    }
    if (item.denied && item.desired) {
      details.push(`${item.id} ${t('未授权')}`);
    }
  }

  details.push(t('仅保存选择。新增授权需单独确认。已关闭的外部会话可能需要重新连接。'));

  return presentTrustedDecision(
    doc,
    {
      title: agent ? t('Agent 提议调整组合') : t('确认组合变更'),
      ariaLabel: t('确认组合变更'),
      summary: t('档案 · {0} · 版本 {1}', [target.current.name, target.document.revision]),
      quote: reason,
      details,
      rejectLabel: t('取消'),
      approveLabel: t('确认应用'),
      kind: 'profile-approval',
      chromeTag: 'profile-approval',
      timeoutMs: 120_000,
    },
    undefined,
    options,
  );
}
