// SPDX-License-Identifier: Apache-2.0
import { turnReceipts } from './agent-suite-fixture.mjs';

export const pomodoroId = 'fixture.pomodoro';
export const pomodoroPrompt = '在工作台里加一个番茄钟标签页，并提供开始和暂停命令';

export function pomodoroPackage(version = '1', { icon = 'Timer', empty = false } = {}) {
  return {
    manifest: {
      id: pomodoroId, version, abi: 1, domain: 'sandboxed', origin: 'user',
      requires: [
        { name: 'workbench.views', config: { views: [{ id: 'timer', label: '番茄钟', icon }] } },
        { name: 'workbench.commands', config: { commands: [{ id: 'start', title: '开始' }, { id: 'pause', title: '暂停' }] } },
      ],
    },
    worker: `
const opening = await kernel.capability('workbench.views').open('timer');
if (opening?.reason !== 'staged') throw new Error('Candidate opened a tab before commit');
let started = false;
let ticks = 0;
let workspace = '';
const render = () => kernel.ui.post({ started, ticks, workspace });
kernel.events.on('command', ({ id }) => {
  if (id === 'start') started = true;
  if (id === 'pause') started = false;
  render();
});
kernel.events.on('workspaceChanged', ({ id }) => {
  workspace = id ?? '';
  render();
});
const interval = setInterval(() => {
  if (started) { ticks++; render(); }
}, 150);
kernel.onDispose(() => clearInterval(interval));
render();`,
    ui: {
      html: empty ? '' : `<main><h1>番茄钟 v${version}</h1><p id="status"></p><p id="ticks"></p><p id="workspace"></p><p id="load"></p></main>`,
      css: 'main { padding: 16px; }',
      source: empty ? '' : `
document.querySelector('#load').textContent = crypto.randomUUID();
tanoView.onState(state => {
  if (!state) return;
  document.querySelector('#status').textContent = state.started ? '运行中' : '已暂停';
  document.querySelector('#ticks').textContent = String(state.ticks);
  document.querySelector('#workspace').textContent = state.workspace;
});`,
    },
  };
}

export function pomodoroModelFrame(request, question) {
  if (!question.includes(pomodoroPrompt)) return undefined;
  const history = turnReceipts(request);
  const results = name => history.filter(({ action }) => action === name).map(({ receipt }) => receipt);
  const tools = new Set(request.tools?.map(tool => tool.function.name));
  const reply = content => ({ choices: [{ index: 0, delta: { content } }] });
  const call = (name, args) => tools.has(name) ? ({
    choices: [{ index: 0, delta: { tool_calls: [{
      index: 0, id: crypto.randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) },
    }] } }],
  }) : reply(`P4 fixture missing tool: ${name}`);
  if (!tools.has('kernel_capabilities') && !results('load_tools').length) return call('load_tools', { groups: ['kernel'] });
  const discovery = results('kernel_capabilities')[0];
  if (!discovery) return call('kernel_capabilities', {});
  const byName = new Map(discovery.capabilities?.map(item => [item.name, item]));
  if (!byName.get('workbench.views')?.writes.includes('open') ||
      !byName.get('workbench.views')?.configSchema?.properties.views ||
      byName.get('workbench.commands')?.configSchema?.properties.commands.maxItems !== 8) {
    return reply('P4 fixture did not receive the declarative capability schemas');
  }
  const pkg = pomodoroPackage();
  const created = results('kernel_create_module')[0];
  if (!created) return call('kernel_create_module', { manifest: pkg.manifest });
  const { copyId } = created;
  const writes = results('kernel_write_module_file');
  if (!copyId || writes.some(result => !result.ok)) return reply('P4 fixture could not write the working copy');
  if (!writes.length) return call('kernel_write_module_file', { copyId, path: 'worker.js', content: pkg.worker });
  if (writes.length === 1) return call('kernel_write_module_file', { copyId, path: 'ui.html', content: pkg.ui.html });
  const outline = results('kernel_read_module_source')[0];
  if (!outline) return call('kernel_read_module_source', { ref: copyId });
  if (writes.length === 2) return call('kernel_write_module_file', {
    copyId, path: 'ui.js', content: pkg.ui.source, baseHash: outline.files.find(file => file.path === 'ui.js')?.hash,
  });
  const stage = results('kernel_stage')[0];
  if (!stage) return call('kernel_stage', { copyId });
  if (!stage.ok) return reply(`P4 fixture preflight failed: ${stage.error}`);
  const install = results('kernel_install')[0];
  if (!install) return call('kernel_install', { draftId: stage.draftId });
  return reply(install.ok ? 'P4 番茄钟已安装。' : `P4 fixture install failed: ${install.error}`);
}
