// SPDX-License-Identifier: Apache-2.0
// This function is serialized into a classic Worker body with no host references.
async function activate() {
  const modules = kernel.capability('kernel.modules');
  const handlers = {
    kernel_inspect: () => modules.inspectSummary(),
    kernel_read_module_source: ({ ref }) => modules.outline(ref),
    kernel_stage: input => modules.stage(input),
    kernel_install: ({ draftId }) => modules.install(draftId),
    kernel_checkout: ({ id }) => modules.checkout(id),
    kernel_create_module: ({ manifest }) => modules.create(manifest),
    kernel_read_module_file: ({ ref, path, offset, limit, column }) => modules.readFile(ref, path, offset ?? 1, limit ?? 400, column ?? 1),
    kernel_edit_module_file: ({ copyId, path, oldText, newText, baseHash }) => modules.editFile(copyId, path, oldText, newText, baseHash),
    kernel_write_module_file: ({ copyId, path, content, baseHash }) => baseHash === undefined
      ? modules.writeFile(copyId, path, content) : modules.writeFile(copyId, path, content, baseHash),
    kernel_discard_copy: ({ copyId }) => modules.discard(copyId),
  };
  const fields = {
    kernel_inspect: [], kernel_read_module_source: ['ref'], kernel_stage: ['copyId'], kernel_install: ['draftId'],
    kernel_checkout: ['id'], kernel_create_module: ['manifest'], kernel_read_module_file: ['ref', 'path'],
    kernel_edit_module_file: ['copyId', 'path', 'oldText', 'newText', 'baseHash'],
    kernel_write_module_file: ['copyId', 'path', 'content'], kernel_discard_copy: ['copyId'],
  };
  const tools = Object.entries(fields).map(([name, required]) => ({
    name, description: name.slice(7).replaceAll('_', ' '),
    parameters: { type: 'object', required, properties: Object.fromEntries(required.map(key => [key, { type: key === 'manifest' ? 'object' : 'string' }])) },
  }));
  await kernel.provide('agent.harness', {
    describe: () => ({ contract: 1, version: kernel.manifest.version, promptHints: ['Edit a working copy, stage it, then request approval.'], tools }),
    execute(name, args) {
      if (!Object.hasOwn(handlers, name)) throw new Error('Unknown tool');
      return handlers[name](args);
    },
    async selfTest() {
      const id = 'agent.suite';
      const source = await modules.readSource(id);
      const version = source.manifest.version === 'probe' ? 'probe-next' : 'probe';
      const stage = await modules.stage({ pkg: { ...source, manifest: { ...source.manifest, version } } });
      if (!stage.ok) throw new Error(stage.error);
      const install = await modules.install(stage.draftId);
      return { readSource: { id, version: source.manifest.version }, stage, install };
    },
  });
}
export const factoryAgentSuite = {
  manifest: { id: 'agent.suite', version: '1', origin: 'factory', domain: 'sandboxed', abi: 1,
    requires: [{ name: 'kernel.modules' }], provides: ['agent.harness'] },
  worker: `await (${activate.toString()})();`,
};
