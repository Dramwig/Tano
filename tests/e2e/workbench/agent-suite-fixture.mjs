// SPDX-License-Identifier: Apache-2.0
// Scripted model shared by the browser spec and the local desktop model endpoint.
export const suitePrompt = version => `P3 自举验收 v${version}`;

const self = 'agent.suite';
export const versionString = version => version === 1 ? '1.2.0' : `${version}.0.0`;
const providerAnchor = "await kernel.provide('agent.harness',";
const diffTool = {
  name: 'kernel_diff_module', description: '比较两个模块或工作副本的源码文件。',
  parameters: { type: 'object', required: ['left', 'right'], properties: {
    left: { type: 'string' }, right: { type: 'string' },
  } },
};

function workerEdit(version) {
  if (version === 2) {
    return { oldText: providerAnchor, newText: `
tools.push(${JSON.stringify(diffTool)});
handlers.kernel_diff_module = async ({ left, right }) => {
  const current = await modules.outline(left);
  const candidate = await modules.outline(right);
  const paths = new Set([...current.files, ...candidate.files].map(file => file.path));
  return {
    currentVersion: current.manifest.version,
    candidateVersion: candidate.manifest.version,
    changed: [...paths].filter(path => current.files.find(file => file.path === path)?.hash !==
      candidate.files.find(file => file.path === path)?.hash),
  };
};
${providerAnchor}` };
  }
  if (version === 3) {
    return { oldText: providerAnchor, newText: "promptHints.push('在版本变化前，先比较源码再请求审批。');\n" + providerAnchor };
  }
  const oldText = 'async function selfTest() {';
  return { oldText, newText: oldText + '\n  throw new Error("P3 v4 deliberately fails the self-test");' };
}

export function turnReceipts(request) {
  const start = request.messages.findLastIndex(message => message.role === 'user');
  const turn = request.messages.slice(start + 1);
  const calls = new Map(turn.flatMap(message => message.tool_calls ?? []).map(call => [call.id, call.function.name]));
  return turn.filter(message => message.role === 'tool').map(message => ({
    action: calls.get(message.tool_call_id),
    receipt: JSON.parse(message.content),
  }));
}

export function suiteModelFrame(request, question) {
  const match = /(?:^|\s)P3 自举验收 v([234])(?:\s|$)/.exec(question);
  if (!match) return undefined;
  const version = Number(match[1]);
  const names = new Set(request.tools?.map(tool => tool.function.name));
  const entries = turnReceipts(request);
  const receipts = action => entries.filter(entry => entry.action === action).map(entry => entry.receipt);
  const reply = content => ({ choices: [{ index: 0, delta: { content } }] });
  const call = (name, args) => {
    if (!names.has(name)) return reply(`P3 fixture: missing tool ${name}`);
    return { choices: [{ index: 0, delta: { tool_calls: [{
      index: 0, id: crypto.randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) },
    }] } }] };
  };
  if (!names.has('kernel_read_module_source') && !receipts('load_tools').length) return call('load_tools', { groups: ['kernel'] });
  const checked = receipts('kernel_checkout')[0];
  if (!checked) return call('kernel_checkout', { id: self });
  const { copyId } = checked;
  const sources = receipts('kernel_read_module_source');
  if (!sources.length) return call('kernel_read_module_source', { ref: copyId });
  const current = sources[0];
  if (current?.manifest?.id !== self || current.manifest.version !== versionString(version - 1)) {
    return reply('P3 fixture: no expected source was returned');
  }
  const reads = receipts('kernel_read_module_file');
  const edits = receipts('kernel_edit_module_file');
  const manifest = reads.find(file => file.path === 'manifest.json');
  const worker = reads.find(file => file.path === 'worker.js');
  if (!manifest) return call('kernel_read_module_file', { ref: copyId, path: 'manifest.json' });
  if (!edits.length) return call('kernel_edit_module_file', {
    copyId, path: 'manifest.json', baseHash: manifest.baseHash,
    oldText: `"version": "${current.manifest.version}"`, newText: `"version": "${versionString(version)}"`,
  });
  if (!worker) return call('kernel_read_module_file', { ref: copyId, path: 'worker.js' });
  const edit = workerEdit(version);
  if (!worker.text?.includes(edit.oldText)) return reply('P3 fixture: source lacks the expected edit anchor');
  if (edits.length < 2) return call('kernel_edit_module_file', {
    copyId, path: 'worker.js', baseHash: worker.baseHash, ...edit,
  });
  if (edits.some(receipt => !receipt.ok)) return reply('P3 fixture: source edit failed');
  const diff = receipts('kernel_diff_module')[0];
  if (version === 3 && !diff) return call('kernel_diff_module', { left: self, right: copyId });
  if (version === 3 && (!diff.changed?.includes('worker.js') || diff.currentVersion !== '2.0.0' || diff.candidateVersion !== '3.0.0')) {
    return reply('P3 fixture: v2 could not compare the source of v3');
  }
  const stage = receipts('kernel_stage')[0];
  if (!stage) return call('kernel_stage', { copyId });
  if (!stage.ok) return reply(`P3 fixture: stage failed: ${stage.error}`);
  const install = receipts('kernel_install')[0];
  if (!install) return call('kernel_install', { draftId: stage.draftId });
  if (sources.length < 2) return call('kernel_read_module_source', { id: self });
  const pinned = sources[1]?.manifest?.version;
  if (pinned !== current.manifest.version) return reply('P3 fixture: suite switched during the turn');
  if (version === 4 && !install.ok && install.phase === 'self-test') {
    return reply(`P3 v4 rejected by self-test; v${pinned} served the rest of the turn.`);
  }
  return install.ok && install.pending === 'turn-end'
    ? reply(`P3 v${version} approved; v${pinned} served the rest of the turn.`)
    : reply(`P3 fixture: unexpected install response: ${JSON.stringify(install)}`);
}

export function benchmarkBoard(id, version, { broken = false, field = false } = {}) {
  return {
    manifest: {
      id, version, abi: 1, domain: 'sandboxed', origin: 'user',
      requires: [{ name: 'workspace.files' }], surfaces: ['root'],
    },
    worker: broken ? 'throw new Error("P3 fixture board activation failed");' : `
      const entries = await kernel.capability('workspace.files').list();
      kernel.ui.post({ entries });`,
    ui: {
      html: `<main><h1>工作区任务看板</h1>${field ? '<p>优先级</p>' : ''}<ul></ul></main>`,
      css: '',
      source: `tanoView.onState(state => {
        if (!state) return;
        document.querySelector('ul').replaceChildren(...state.entries.map(({ path }) => {
          const item = document.createElement('li');
          item.textContent = path;
          return item;
        }));
      });`,
    },
  };
}
