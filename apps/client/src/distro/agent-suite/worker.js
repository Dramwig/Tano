// SPDX-License-Identifier: MIT
const modules = kernel.capability('kernel.modules');
const tools = [...baseTools, {
  name: 'kernel_read_module_source',
  description: '读取当前启用的沙箱模块包，包含 manifest、Worker 源码和可选 UI。修改时请沿用 id、更新 version，并用 origin: "user" 提交。',
  parameters: {
    type: 'object', additionalProperties: false, required: ['id'],
    properties: { id: { type: 'string', description: '模块 ID。读取自身时填写 agent.suite。' } },
  },
}];
const promptHints = [
  basePrompt,
  '用 kernel_read_module_source({id:"agent.suite"}) 读取当前 Agent 工具链的完整源码。新版本仍需提供 agent.harness 契约 1 的 describe、execute、selfTest，并保留必需的内核工具。',
  'selfTest 依次通过自己的工具读取当前源码、只改 version、预检并尝试安装。候选期安装应返回 staged。普通安装成功后，在当前对话轮结束时才启用新的工具。',
  '如果需要回到出厂 Agent，可在内核窗口栏或启动跳过提示中选择「恢复出厂 Agent」。',
];

function requiredString(args, field) {
  const value = args[field];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`内核工具缺少 ${field}`);
  return value.trim();
}

const handlers = {
  async kernel_inspect() {
    const snapshot = await modules.inspect();
    return {
      ...snapshot,
      factoryAgentRestore: '内核窗口栏、恢复壳和启动跳过提示提供「恢复出厂 Agent」。',
    };
  },
  kernel_read_module_source: args => modules.readSource(requiredString(args, 'id')),
  kernel_stage: args => modules.stage(args.pkg),
  kernel_install: args => modules.install(requiredString(args, 'draftId')),
  kernel_rollback: args => modules.rollback(requiredString(args, 'id')),
  kernel_exit_takeover: () => modules.exitTakeover(),
};

async function selfTest() {
  const id = 'agent.suite';
  const current = await handlers.kernel_read_module_source({ id });
  if (!current) throw new Error('自举探针无法读取 Agent 源码');
  const version = current.manifest.version === 'probe-1' ? 'probe-2' : 'probe-1';
  const copy = { ...current, manifest: { ...current.manifest, version } };
  const stage = await handlers.kernel_stage({ pkg: copy });
  if (!stage.ok) throw new Error(stage.error);
  const install = await handlers.kernel_install({ draftId: stage.draftId });
  return { readSource: { id, version: current.manifest.version }, stage, install };
}

await kernel.provide('agent.harness', {
  describe: () => ({ contract: 1, version: kernel.manifest.version, promptHints, tools }),
  execute(name, args) {
    if (!Object.hasOwn(handlers, name)) throw new Error(`未知的内核工具：${name}`);
    return handlers[name](args ?? {});
  },
  selfTest,
});
