// SPDX-License-Identifier: Apache-2.0
import type { AssistantRequest } from '@tano.page/protocol';
import type { WorkbenchAgentHarness, WorkbenchKernelBridge } from '@tano.page/workbench/kernel/bridge';
import { buildKernelTools } from '@tano.page/workbench/kernel/tool-definitions';

const labels: Record<string, string> = {
  kernel_inspect: '查看内核与模块版本',
  kernel_capabilities: '查看可申请的内核能力',
  kernel_read_module_source: '查看模块源码文件',
  kernel_checkout: '检出模块工作副本',
  kernel_create_module: '创建模块工作副本',
  kernel_read_module_file: '按行读取模块源码',
  kernel_edit_module_file: '局部编辑模块源码',
  kernel_write_module_file: '写入模块源码文件',
  kernel_discard_copy: '丢弃模块工作副本',
  kernel_stage: '预检沙箱模块草稿',
  kernel_install: '请求审批并安装沙箱模块',
  kernel_rollback: '请求切回已知良好版本',
  kernel_exit_takeover: '退出接管并返回工作台',
};

export function kernelToolLabel(name: string) {
  return Object.hasOwn(labels, name) ? labels[name] : undefined;
}

const unavailable = 'Agent 工具链不可用，可从内核窗口栏恢复出厂 Agent';

export function kernelToolGroup(bridge: WorkbenchKernelBridge, harness?: WorkbenchAgentHarness, readOnly = false) {
  const active = readOnly ? undefined : harness;
  const [summary, ...promptHints] = active?.description.promptHints ?? [];
  const tools: NonNullable<AssistantRequest['tools']> = active
    ? active.description.tools.map(schema => ({ type: 'function', function: schema }))
    : buildKernelTools(true);
  return {
    group: {
      id: 'kernel',
      summary: summary ?? (readOnly ? '读取内核的模块与版本状态。' : unavailable),
      promptHints,
      tools,
    },
    async execute(name: string, args: unknown, signal: AbortSignal) {
      signal.throwIfAborted();
      if (active) return active.execute(name, args);
      if (name !== 'kernel_inspect') throw new Error(`未知的内核工具：${name}`);
      const id = (args as { id?: unknown } | null)?.id;
      const inspection = bridge.inspectSummary ? bridge.inspectSummary(typeof id === 'string' ? id : undefined) : bridge.inspect();
      const result = readOnly ? inspection : { inspection, notice: unavailable };
      if (new TextEncoder().encode(JSON.stringify(result)).length < 64_000) return result;
      return { truncationNotice: '内核摘要超过输出上限，请用 kernel_inspect({id}) 查询指定模块。' };
    },
  };
}
