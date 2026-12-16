// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import { kernelToolGroup } from './assistant-tools';
import type { WorkbenchAgentHarness, WorkbenchKernelBridge } from '@tano.page/workbench/kernel/bridge';
import { buildKernelTools, kernelToolHints } from '@tano.page/workbench/kernel/tool-definitions';

function bridge() {
  return {
    inspect: vi.fn(() => ({ modules: [] })),
    stage: vi.fn(), install: vi.fn(), rollback: vi.fn(), exitTakeover: vi.fn(),
    harness: vi.fn(),
  } satisfies WorkbenchKernelBridge;
}

function harness(version: string): WorkbenchAgentHarness {
  return {
    description: {
      contract: 1, version, promptHints: ['创建或更新模块', '从源码开始'],
      tools: [{ name: 'kernel_from_suite', description: '运行当前版本的工具', parameters: { type: 'object' } }],
    },
    version: { version, hash: 'a'.repeat(64) },
    execute: vi.fn().mockResolvedValue({ version }),
    onSwitched: vi.fn(), finish: vi.fn(),
  };
}

it('takes the prompt, schema and execution from the harness pinned for this turn', async () => {
  const host = bridge();
  const pinned = harness('1');
  const adapter = kernelToolGroup(host, pinned);
  host.harness.mockReturnValue(harness('2'));
  expect(adapter.group).toMatchObject({
    summary: '创建或更新模块', promptHints: ['从源码开始'],
    tools: [{ function: pinned.description.tools[0] }],
  });
  const args = { expected: '1' };
  await expect(adapter.execute('kernel_from_suite', args, new AbortController().signal)).resolves.toEqual({ version: '1' });
  expect(pinned.execute).toHaveBeenCalledWith('kernel_from_suite', args);
  expect(host.harness).not.toHaveBeenCalled();
});

it('keeps trusted inspection available when the harness cannot start', async () => {
  const host = bridge();
  const adapter = kernelToolGroup(host);
  expect(adapter.group.tools.map(tool => tool.function.name)).toEqual(['kernel_inspect']);
  expect(adapter.group.summary).toContain('Agent 工具链不可用');
  await expect(adapter.execute('kernel_inspect', {}, new AbortController().signal)).resolves.toMatchObject({
    inspection: { modules: [] }, notice: expect.stringContaining('恢复出厂 Agent'),
  });
  expect(host.inspect).toHaveBeenCalledOnce();
});

it('uses trusted inspection in a read-only turn with a working harness', async () => {
  const host = bridge();
  const active = harness('2');
  const adapter = kernelToolGroup(host, active, true);
  expect(adapter.group.tools.map(tool => tool.function.name)).toEqual(['kernel_inspect']);
  const signal = new AbortController().signal;
  await expect(adapter.execute('kernel_inspect', {}, signal)).resolves.toEqual({ modules: [] });
  await expect(adapter.execute('kernel_from_suite', {}, signal)).rejects.toThrow('未知的内核工具');
  expect(active.execute).not.toHaveBeenCalled();
});

it('advertises small working-copy edits and keeps the package staging option', () => {
  const schema = new Map(buildKernelTools(false).map(({ function: tool }) => [tool.name, tool]));
  expect(schema.size).toBe(13);
  expect(schema.get('kernel_capabilities')?.description).toContain('JSON Schema');
  expect(schema.get('kernel_stage')?.parameters).toMatchObject({
    oneOf: [{ required: ['copyId'] }, { required: ['pkg'] }],
  });
  expect(schema.get('kernel_edit_module_file')?.parameters.required)
    .toEqual(['copyId', 'path', 'oldText', 'newText', 'baseHash']);
  expect(schema.get('kernel_read_module_source')?.description).toContain('kernel_read_module_file');
  expect(kernelToolHints.join('\n')).toContain('同一个 copyId');
});

it('keeps trusted inspection below the tool output limit even with an older host bridge', async () => {
  const host = bridge();
  host.inspect.mockReturnValue({ modules: Array.from({ length: 1200 }, () => 'module '.repeat(20)) as never[] });
  const result = await kernelToolGroup(host).execute('kernel_inspect', {}, new AbortController().signal);
  expect(result).toMatchObject({ truncationNotice: expect.stringContaining('id') });
  expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThan(64_000);
});
