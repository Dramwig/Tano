// SPDX-License-Identifier: Apache-2.0
import { createApprovalPresenter as createPresenter, type ApprovalCopy } from '@tano/kernel/dom';

const copy: ApprovalCopy = {
  rollback: '批准切回模块版本',
  install: '批准运行沙箱模块',
  identity: request => `${request.manifest.id} · ${request.manifest.version} · 来源：${request.manifest.origin === 'factory' ? '出厂' : '用户'}`,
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
  notice: request => request.manifest.requires?.some(cap => cap.name === 'workspace.write')
    ? '批准后，模块可在接管期间对当前工作区执行条件写入。' : undefined,
});
