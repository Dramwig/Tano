// SPDX-License-Identifier: Apache-2.0
import { ready } from '../boot.js';
import { buttonModule, focusModule } from '../samples.js';
import { checkExecutor, conformanceCases } from '@tano.page/kernel/testing';
import { createKernelRepository, createSandboxExecutor } from '@tano.page/kernel/dom';

const assert = (ok, error) => { if (!ok) throw new Error(error); };
async function until(read) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const value = read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for ' + read.toString());
}
async function approve(operation) {
  const button = await until(() => document.querySelector('[data-kernel-chrome=approval]')?.shadowRoot?.querySelector('button:last-child'));
  assert(button.textContent === 'Approve', 'Expected trusted approval');
  button.click();
  return operation;
}
export async function exercise() {
  const { kernel, install } = await ready;
  const button = () => [...document.querySelectorAll('nav button')].find(node => node.textContent === 'Add quick note');
  const version = id => kernel.inspect().modules.find(m => m.manifest.id === id && m.state === 'active')?.manifest.version;
  assert((await approve(install(buttonModule))).ok, 'Quick notes install');
  button().click(); await until(() => document.querySelector('ol li')?.textContent === 'Note 1');
  assert((await approve(install(focusModule))).ok, 'Focus install');
  const bar = document.querySelector('[data-kernel-takeover] header');
  assert(bar?.textContent.includes('focus'), 'Missing takeover');
  bar.querySelector('button').click(); await until(() => !document.querySelector('[data-kernel-takeover]'));
  assert(button(), 'Previous root missing');
  const stalled = { ...buttonModule, manifest: { ...buttonModule.manifest, version: '2' }, worker: 'for (;;) {}' };
  const rejected = await approve(install(stalled));
  assert(!rejected.ok && /heartbeat/i.test(rejected.error) && version('quick.note') === '1', 'Watchdog rollback: ' + JSON.stringify(rejected));
  button().click(); await until(() => document.querySelectorAll('ol li').length === 2);
  for (const [from, to] of [['1', '2'], ['2', '3'], ['3', '4']]) {
    const turn = kernel.harness();
    assert(turn?.version.version === from, 'Unexpected harness before turn');
    const exec = (name, args) => turn.execute('kernel_' + name, args);
    const { copyId } = await exec('checkout', { id: 'agent.suite' });
    const manifest = await exec('read_module_file', { ref: copyId, path: 'manifest.json' });
    const edit = await exec('edit_module_file', { copyId, path: 'manifest.json', oldText: '"version": "' + from + '"', newText: '"version": "' + to + '"', baseHash: manifest.baseHash });
    assert(edit.ok, 'Could not edit version');
    if (to === '4') {
      const file = await exec('read_module_file', { ref: copyId, path: 'worker.js' });
      assert((await exec('edit_module_file', { copyId, path: 'worker.js', oldText: 'async selfTest() {', newText: 'async selfTest() { throw Error("probe fixture");', baseHash: file.baseHash })).ok, 'Could not edit self-test');
    }
    const staged = await exec('stage', { copyId }); assert(staged.ok, staged.error);
    const result = await approve(exec('install', { draftId: staged.draftId }));
    assert(to === '4' ? !result.ok && result.phase === 'self-test' : result.pending === 'turn-end', JSON.stringify(result));
    assert(version('agent.suite') === from, 'Premature switch');
    await turn.finish(true);
    assert(version('agent.suite') === (to === '4' ? from : to), 'Unexpected version after turn');
  }
  assert((await kernel.restoreFactoryAgent()).ok && version('agent.suite') === '1', 'Factory restore');
  const host = document.createElement('div'); document.body.append(host);
  try { for (const scenario of conformanceCases) await checkExecutor(createSandboxExecutor(), host, scenario); }
  finally { host.remove(); }
  createKernelRepository().bootGuard.setPending('quick.note', true);
}
export async function checkRestart() {
  const { kernel } = await ready;
  assert(kernel.inspect().modules.some(m => m.manifest.id === 'agent.suite' && m.manifest.version === '1'), 'Factory suite missing');
  assert(!document.querySelector('nav button'), 'Interrupted module activated');
  assert(document.querySelector('[role=status]').textContent.includes('quick.note'), 'Missing skip notice');
}
