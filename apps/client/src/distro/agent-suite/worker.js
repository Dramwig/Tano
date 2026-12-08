// SPDX-License-Identifier: Apache-2.0
const modules = kernel.capability('kernel.modules');
const tools = [...baseTools];
const promptHints = [...basePrompt];

function requiredString(args, field) {
  const value = args[field];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`内核工具缺少 ${field}`);
  return value.trim();
}

function exactText(args, field) {
  if (typeof args[field] !== 'string') throw new Error(`内核工具缺少 ${field}`);
  return args[field];
}

const handlers = {
  async kernel_inspect(args) {
    const snapshot = args.id === undefined ? await modules.inspectSummary() : await modules.inspectSummary(requiredString(args, 'id'));
    return {
      ...snapshot,
      factoryAgentRestore: '内核窗口栏、恢复壳和启动跳过提示提供「恢复出厂 Agent」。',
    };
  },
  async kernel_capabilities() {
    return { capabilities: await modules.listCapabilities() };
  },
  async kernel_read_module_source(args) {
    const outline = await modules.outline(requiredString(args, args.ref === undefined ? 'id' : 'ref'));
    return { ...outline, readHint: '用 kernel_read_module_file 按行读取。' };
  },
  kernel_stage: args => modules.stage(args),
  kernel_install: args => modules.install(requiredString(args, 'draftId')),
  kernel_rollback: args => modules.rollback(requiredString(args, 'id')),
  kernel_exit_takeover: () => modules.exitTakeover(),
  kernel_checkout: args => modules.checkout(requiredString(args, 'id')),
  kernel_create_module: args => modules.create(args.manifest),
  kernel_read_module_file: args => modules.readFile(
    requiredString(args, 'ref'), requiredString(args, 'path'), args.offset ?? 1, args.limit ?? 400, args.column ?? 1,
  ),
  kernel_edit_module_file: args => modules.editFile(
    requiredString(args, 'copyId'), requiredString(args, 'path'),
    exactText(args, 'oldText'), exactText(args, 'newText'), requiredString(args, 'baseHash'),
  ),
  kernel_write_module_file: args => args.baseHash === undefined
    ? modules.writeFile(requiredString(args, 'copyId'), requiredString(args, 'path'), exactText(args, 'content'))
    : modules.writeFile(requiredString(args, 'copyId'), requiredString(args, 'path'), exactText(args, 'content'), requiredString(args, 'baseHash')),
  kernel_discard_copy: args => modules.discard(requiredString(args, 'copyId')),
};

async function selfTest() {
  const id = 'agent.suite';
  const current = await modules.readSource(id);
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
