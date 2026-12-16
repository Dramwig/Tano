// SPDX-License-Identifier: Apache-2.0
import { createApprovalPresenter as createPresenter, type ApprovalCopy } from '@tano.page/kernel/dom';

const ORIGIN_LABELS: Record<string, string> = {
  factory: '出厂',
  user: '用户',
  workspace: '工作区',
  community: '社区',
};

const copy: ApprovalCopy = {
  rollback: '批准切回模块版本',
  install: '批准运行沙箱模块',
  identity: request =>
    `${request.manifest.id} · ${request.manifest.version} · 来源：${ORIGIN_LABELS[request.manifest.origin] ?? '用户'}`,
  takeover: '此模块将接管整个窗口。可从内核窗口栏退出并返回当前工作台。',
  optional: name => `${name}（可选）`,
  capabilities: capabilityNames => `申请能力：${capabilityNames.join('、') || '无'}`,
  bindings: '工作台贡献',
  privileged: '特权能力：可修改其他模块。安装或切换模块版本仍需要你的批准。',
  size: request => `源码大小：${request.bytes.toLocaleString('zh-CN')} 字节`,
  digest: request => `SHA-256：${request.hash}`,
  warning: warning => `预检警告 · ${warning.location} · ${warning.message}`,
  diff: '查看源码差异',
  reject: '拒绝',
  approve: '批准',
};
export const createApprovalPresenter = (doc = document) => createPresenter({
  document: doc, copy,
  notice: request => {
    const notes: string[] = [];
    if (request.manifest.origin === 'workspace') {
      notes.push('此模块来自当前工作区（.tano/modules/），仅在本机绑定当前工作区与内容摘要后以沙箱域运行；任意源码变动都会使授权自动失效。');
    }
    if (request.manifest.requires?.some(cap => cap.name === 'workspace.write')) {
      notes.push('批准后，模块可在接管期间对当前工作区执行条件写入。');
    }
    const intercepts = (request.manifest.requires ?? []).flatMap(cap =>
      (cap.intercepts ?? []).map(event => `${cap.name}:${event}`),
    );
    if (intercepts.length > 0) {
      notes.push(`此模块申请拦截决策事件：${intercepts.join('、')}。`);
    }
    return notes.length ? notes.join(' ') : undefined;
  },
});
