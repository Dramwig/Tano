// SPDX-License-Identifier: Apache-2.0
import type { ApprovalPresenter, ModuleApproval } from '@tano.page/kernel';
import { visibleText } from '../trust-surface/visible-text';
import {
  presentTrustedDecision,
  type TrustedDecisionOptions,
  type TrustedDecisionRequest,
} from '../trust-surface/decision-dialog';

const ORIGIN_LABELS: Record<string, string> = {
  factory: '出厂',
  user: '用户',
  workspace: '工作区',
  community: '社区',
};

/**
 * Formats a kernel sandbox module or plugin permission approval into a
 * `TrustedDecisionRequest` presented via `trust-surface`.
 */
export function buildModuleApprovalDecision(request: ModuleApproval): TrustedDecisionRequest {
  const highlights: string[] = [];
  const details: string[] = [];
  const { id, version, origin } = request.manifest;
  const compact = /^[a-zA-Z0-9._+-]+$/.test(version);
  const code = request.diff && visibleText(request.diff, true);
  if (code !== request.diff) highlights.push('源码差异中含控制或格式字符，已用转义形式显示。');

  if (request.takesRoot) {
    highlights.push('此模块将接管整个窗口。可从内核窗口栏退出并返回当前工作台。');
  }

  const capabilities = request.manifest.requires ?? [];
  const capabilityNames = capabilities.map(({ name, optional }) =>
    optional ? `${name}（可选）` : name,
  );
  details.push(`申请能力：${capabilityNames.join('、') || '无'}`);

  const intercepts = capabilities.flatMap(({ name, intercepts: events }) =>
    (events ?? []).map((event) => `${name}:${event}`),
  );
  if (intercepts.length > 0) {
    highlights.push(`此模块申请拦截决策事件：${intercepts.join('、')}。`);
  }

  if (request.privileged) {
    highlights.push('特权能力：可修改其他模块。安装或切换模块版本仍需要你的批准。');
  }

  if (request.manifest.origin === 'workspace') {
    details.push(
      '此模块来自当前工作区（.tano/modules/），仅在本机绑定当前工作区与内容摘要后以沙箱域运行；任意源码变动都会使授权自动失效。',
    );
  }
  if (capabilities.some((cap) => cap.name === 'workspace.write')) {
    details.push('批准后，模块可在接管期间对当前工作区执行条件写入。');
  }

  details.push(`源码大小：${request.bytes.toLocaleString('zh-CN')} 字节`);
  details.push(`SHA-256：${request.hash}`);
  for (const warning of request.report.warnings) {
    details.push(`预检警告 · ${warning.location} · ${warning.message}`);
  }

  return {
    title: request.operation === 'rollback' ? '批准切回模块版本' : '批准运行沙箱模块',
    summary: [visibleText(id), compact ? version : '版本声明见下方', '来源：' + (ORIGIN_LABELS[origin] ?? '未知')].join(' · '),
    summarySeparator: ' · ',
    ...(!compact && { quote: '模块声明的版本 ' + visibleText(JSON.stringify(version)) }),
    highlights: highlights.map(text => visibleText(text)),
    list: request.bindings.length
      ? { label: '工作台贡献', items: request.bindings.map(text => visibleText(text)) }
      : undefined,
    details: details.map(text => visibleText(text)),
    collapsible: code
      ? { summary: '查看源码差异', code }
      : undefined,
    rejectLabel: '拒绝',
    approveLabel: '批准',
    kind: 'module-approval',
    chromeTag: 'approval',
  };
}

export function createApprovalPresenter(
  doc: Document = document,
  options?: TrustedDecisionOptions,
): ApprovalPresenter {
  let pending = false;
  return async (request, signal) => {
    if (pending || signal?.aborted) return false;
    pending = true;
    try {
      return await presentTrustedDecision(
        doc,
        buildModuleApprovalDecision(request),
        signal,
        options,
      );
    } finally {
      pending = false;
    }
  };
}
