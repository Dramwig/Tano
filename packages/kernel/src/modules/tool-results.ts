// SPDX-License-Identifier: Apache-2.0
import type { KernelInspection } from '../types';
import type { StageIssue, StageResult } from './index';
import { encoder } from './working-copy';

// Leave space for the Worker RPC envelope, as well as for the assistant's
// 64,000-byte result budget.
const RESULT_BYTES = 60_000;
const INSPECT_LIMIT = 24;

function clip(text: string, max = 400) {
  return text.length <= max ? text : text.slice(0, max) + '… [已截断]';
}

export function summarizeInspection(snapshot: KernelInspection, id?: string) {
  const matches = ({ manifest }: KernelInspection['modules'][number]) => id === undefined || manifest.id === id;
  const modules = snapshot.modules.filter(matches);
  const histories = snapshot.moduleHistory.filter(item => id === undefined || item.id === id);
  const recentErrors = snapshot.recentErrors.filter(item => id === undefined || item.moduleId === id);
  const capabilities = Object.entries(snapshot.capabilities).filter(([, owner]) => id === undefined || owner === id);
  const surfaces = Object.entries(snapshot.surfaces).filter(([, owner]) => id === undefined || owner === id);
  const bindings = snapshot.bindings.filter(({ moduleId }) => id === undefined || moduleId === id);
  return {
    modules: modules.slice(0, INSPECT_LIMIT).map(({ manifest, state }) => ({
      manifest: { id: clip(manifest.id, 120), version: clip(manifest.version, 80), origin: manifest.origin, domain: manifest.domain },
      state,
    })),
    moduleHistory: histories.slice(0, id === undefined ? 8 : 1).map(item => ({
      id: clip(item.id, 120),
      versions: item.versions.slice(0, 5).map(version => ({
        version: clip(version.version, 80), hash: clip(version.hash, 64), bytes: version.bytes, approvedAt: version.approvedAt,
      })),
    })),
    rootStack: snapshot.rootStack.slice(-8).map(owner => clip(owner, 120)),
    capabilities: Object.fromEntries(capabilities.slice(0, 12).map(([name, owner]) => [clip(name, 120), clip(owner, 120)])),
    surfaces: Object.fromEntries(surfaces.slice(0, 12).map(([name, owner]) => [clip(name, 120), clip(owner, 120)])),
    bindings: bindings.slice(0, INSPECT_LIMIT).map(({ moduleId, capability }) => ({
      moduleId: clip(moduleId, 120), capability: clip(capability, 120),
    })),
    recentErrors: recentErrors.slice(-5).map(({ message, moduleId }) => ({ moduleId: clip(moduleId, 120), message: clip(message) })),
    moduleCount: modules.length,
    ...((modules.length > INSPECT_LIMIT || histories.length > (id === undefined ? 8 : 1) ||
      recentErrors.length > 5 || capabilities.length > 12 || surfaces.length > 12 ||
      bindings.length > INSPECT_LIMIT || snapshot.rootStack.length > 8) && {
        truncationNotice: '仅显示部分内核摘要；可用 kernel_inspect({id}) 查询指定模块。',
      }),
  };
}

export function summarizeStage(result: StageResult): StageResult {
  const issueLimit = 6;
  const issues = (all: readonly StageIssue[]) => all.slice(0, issueLimit).map(({ code, location, message }) => ({
    code: clip(code, 80), location: clip(location, 120), message: clip(message),
  }));
  const { errors, warnings } = result.report;
  const keptWarnings = issues(warnings);
  if (errors.length > issueLimit || warnings.length > issueLimit) {
    keptWarnings.push({ code: 'truncated', location: 'package', message: '预检诊断已截断，请修复已列出的问题后重新预检。' });
  }
  const report = { errors: issues(errors), warnings: keptWarnings };
  return result.ok ? { ...result, report } : { ...result, report, error: clip(result.error) };
}

export function boundToolResult(result: unknown) {
  if (result === undefined || encoder.encode(JSON.stringify(result)).length <= RESULT_BYTES) return result;
  return { ok: false, code: 'result_too_large', error: '内核工具结果已超过上限，请按模块 ID 或文件行号分段查询。' };
}
