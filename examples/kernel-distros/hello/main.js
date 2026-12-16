// SPDX-License-Identifier: Apache-2.0
import { createKernel } from '@tano.page/kernel';
import { createApprovalPresenter, createKernelRepository, createSandboxExecutor, createTakeoverBar } from '@tano.page/kernel/dom';
import { helloDistroManifest } from './distro.manifest.js';
import { factoryAgentSuite } from './suite.js';
import { buttonModule, focusModule } from './samples.js';

export async function start(root) {
  const shell = document.querySelector('#shell').content.cloneNode(true);
  const toolbar = shell.querySelector('nav'), notes = shell.querySelector('ol'), status = shell.querySelector('[role=status]');
  const show = message => { status.textContent = message; };
  const kernel = createKernel({
    ...createKernelRepository(),
    protectedModuleIds: [...helloDistroManifest.shell],
    factoryAgentSuite,
    sandboxExecutor: createSandboxExecutor(),
    approve: createApprovalPresenter(),
    renderTakeover: createTakeoverBar(),
    onNotice: notice => show(notice.message),
  });
  async function install(pkg) {
    const draft = await kernel.stage(pkg);
    const result = draft.ok ? await kernel.install(draft.draftId) : draft;
    show(result.ok ? 'Installed ' + pkg.manifest.id : result.error);
    return result;
  }
  const factory = { origin: 'factory', domain: 'trusted', abi: 1, version: helloDistroManifest.version };
  shell.querySelector('#quick').onclick = () => install(buttonModule);
  shell.querySelector('#focus').onclick = () => install(focusModule);
  shell.querySelector('#restore').onclick = async () => {
    const result = await kernel.restoreFactoryAgent();
    show(result.ok ? 'Factory tools restored' : result.error);
  };
  kernel.attachRoot(root);
  await kernel.load({
    manifest: { ...factory, id: helloDistroManifest.shell[0], surfaces: ['root'], provides: ['hello.notes'] },
    activate(ctx) {
      const items = [];
      ctx.provide('hello.notes', {
        list: () => [...items],
        append(text) {
          if (typeof text !== 'string' || text.length > 500) throw new Error('Invalid note');
          items.push(text);
          const li = document.createElement('li'); li.textContent = text; notes.append(li);
        },
      }, { reads: ['list'], writes: ['append'] });
      ctx.mount('root', host => { host.append(shell); });
    },
  });

  const moduleLoaders = {
    toolbar: async () => ({
      manifest: { ...factory, id: 'toolbar', provides: ['hello.toolbar'], requires: [{ name: 'hello.actions', optional: true }] },
      activate(ctx) {
        ctx.provide('hello.toolbar', {}, { binding: {
          validate(config) {
            if (typeof config?.label !== 'string' || !config.label.trim() || config.label.length > 80) throw new Error('Expected a short button label');
          },
          describe: config => ['Add button: ' + config.label],
          bind(id, config) {
            const button = document.createElement('button');
            button.textContent = config.label;
            button.onclick = () => ctx.optionalCapability('hello.actions')?.add();
            toolbar.append(button);
            return () => button.remove();
          },
        } });
      },
    }),
  };

  const resolved = [...helloDistroManifest.modules]
    .filter(entry => !entry.platforms || entry.platforms.includes('web'))
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
  for (const entry of resolved) {
    const loadModule = moduleLoaders[entry.id];
    if (loadModule) await kernel.load(await loadModule());
  }

  await kernel.restoreAfterBoot();
  return { kernel, install };
}
