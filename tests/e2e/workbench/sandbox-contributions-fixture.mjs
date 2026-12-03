// SPDX-License-Identifier: MIT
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
