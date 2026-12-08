// SPDX-License-Identifier: Apache-2.0

const worker = `
let running = false;
let left = 25 * 60;
function render() { kernel.ui.post({ running, left }); }
kernel.events.on('command', ({ id }) => {
  if (id === 'start') {
    if (left === 0) left = 25 * 60;
    running = true;
    void kernel.capability('workbench.views').open('timer');
  }
  if (id === 'pause') running = false;
  render();
});
const timer = setInterval(() => {
  if (!running) return;
  left--;
  if (left === 0) running = false;
  render();
}, 1000);
kernel.onDispose(() => clearInterval(timer));
render();`;

export function pomodoroDemoPackage(english: boolean) {
  const label = english ? 'Pomodoro' : '番茄钟';
  const waiting = english ? 'Paused' : '已暂停';
  const running = english ? 'Running' : '运行中';
  return {
    manifest: {
      id: 'demo.pomodoro', version: '1.0.0', abi: 1, origin: 'user', domain: 'sandboxed',
      requires: [
        { name: 'workbench.views', config: { views: [{ id: 'timer', label, icon: 'Timer' }] } },
        { name: 'workbench.commands', config: { commands: [
          { id: 'start', title: english ? 'Start' : '开始' },
          { id: 'pause', title: english ? 'Pause' : '暂停' },
        ] } },
      ],
    },
    worker,
    ui: {
      html: `<main><h1>${label}</h1><output>25:00</output><p role="status">${waiting}</p></main>`,
      css: 'main { padding: 32px; } output { font-size: 2rem; font-variant-numeric: tabular-nums; }',
      source: `tanoView.onState(state => {
        if (!state) return;
        const minutes = String(Math.floor(state.left / 60)).padStart(2, '0');
        const seconds = String(state.left % 60).padStart(2, '0');
        document.querySelector('output').textContent = minutes + ':' + seconds;
        document.querySelector('[role="status"]').textContent = state.running ? ${JSON.stringify(running)} : ${JSON.stringify(waiting)};
      });`,
    },
  };
}
