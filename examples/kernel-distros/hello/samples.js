// SPDX-License-Identifier: Apache-2.0
const base = { abi: 1, domain: 'sandboxed', origin: 'user', version: '1' };
export const buttonModule = {
  manifest: { ...base, id: 'quick.note', provides: ['hello.actions'],
    requires: [{ name: 'hello.toolbar', config: { label: 'Add quick note' } }, { name: 'hello.notes' }] },
  worker: `const notes = kernel.capability('hello.notes');
await kernel.provide('hello.actions', {
  async add() { const items = await notes.list(); await notes.append('Note ' + (items.length + 1)); }
});`,
};
export const focusModule = {
  manifest: { ...base, id: 'focus', surfaces: ['root'] },
  worker: 'kernel.ui.post("Ready");',
  ui: { html: '<main><h1>Focus timer</h1><output></output></main>', css: 'main{padding:2rem;font-family:system-ui}',
    source: "kernelView.onState(value => document.querySelector('output').textContent = value);" },
};
