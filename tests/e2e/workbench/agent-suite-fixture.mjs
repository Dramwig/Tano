// SPDX-License-Identifier: MIT
// Scripted model shared by the browser spec and the local desktop model endpoint.
export const suitePrompt = version => `P3 自举验收 v${version}`;

const self = 'agent.suite';
const versionString = version => `${version}.0.0`;
const providerAnchor = "await kernel.provide('agent.harness',";
const diffTool = {
  name: 'kernel_diff_module', description: '比较当前模块与候选的 Worker 源码。',
  parameters: { type: 'object', required: ['pkg'], properties: { pkg: { type: 'object' } } },
};

function insertWorkerSource(worker, anchor, addition) {
  if (!worker.includes(anchor)) throw new Error('Factory source lacks the expected extension point');
  return worker.replace(anchor, addition + '\n' + anchor);
}

function nextPackage(current, version) {
  if (current.manifest.id !== self || current.manifest.version !== versionString(version - 1)) {
    throw new Error('Model did not read the expected active suite version');
  }
  let worker = current.worker;
  if (version === 2) {
    worker = insertWorkerSource(worker, providerAnchor, `
tools.push(${JSON.stringify(diffTool)});
handlers.kernel_diff_module = async ({ pkg }) => {
  const current = await modules.readSource(pkg.manifest.id);
  if (!current) throw new Error('找不到运行中的对照模块');
  return {
    currentVersion: current.manifest.version,
    candidateVersion: pkg.manifest.version,
    workerChanged: current.worker !== pkg.worker,
  };
};
`);
  }
  if (version === 3) {
    worker = insertWorkerSource(worker, providerAnchor, "promptHints.push('在版本变化前，先比较源码再请求审批。');");
  }
  if (version === 4) {
    const anchor = 'async function selfTest() {';
    if (!worker.includes(anchor)) throw new Error('The active source has no self-test');
    worker = worker.replace(anchor, anchor + '\n  throw new Error("P3 v4 deliberately fails the self-test");');
  }
  return { ...current, manifest: { ...current.manifest, version: versionString(version), origin: 'user' }, worker };
}

function turnReceipts(request) {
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
  const sources = receipts('kernel_read_module_source');
  if (!sources.length) return call('kernel_read_module_source', { id: self });
  const current = sources[0];
  if (!current?.manifest) return reply('P3 fixture: no source was returned');
  const pkg = nextPackage(current, version);
  const diff = receipts('kernel_diff_module')[0];
  if (version === 3 && !diff) return call('kernel_diff_module', { pkg });
  if (version === 3 && (!diff.workerChanged || diff.currentVersion !== '2.0.0' || diff.candidateVersion !== '3.0.0')) {
    return reply('P3 fixture: v2 could not compare the source of v3');
  }
  const stage = receipts('kernel_stage')[0];
  if (!stage) return call('kernel_stage', { pkg });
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
