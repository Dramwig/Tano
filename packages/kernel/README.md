<!-- SPDX-License-Identifier: Apache-2.0 -->
# Kernel

Build an application from trusted factory modules and replaceable sandbox modules. The runtime manages capability handles, candidate activation, approval, rollback, root surfaces and a self-hosting tool suite. It has no runtime dependencies. The host supplies the application's UI and data model.

## Install and start

The public package name is `@tano.page/kernel`. For the import spelling used by the example, install it as an alias. During release preparation, use the locally exported archive.

```sh
npm install @tano.page/kernel@npm:@tano.page/kernel
# For an unpublished development build:
npm install /absolute/path/to/tano-kernel-VERSION-HASH.tgz
```

A browser host needs a root element and reference adapters. Run on localhost or HTTPS for Web Crypto.

```js
import { createKernel } from '@tano.page/kernel';
import {
  createApprovalPresenter, createKernelRepository, createSandboxExecutor, createTakeoverBar,
} from '@tano.page/kernel/dom';

const runtime = createKernel({
  ...createKernelRepository(),
  approve: createApprovalPresenter(),
  sandboxExecutor: createSandboxExecutor(),
  renderTakeover: createTakeoverBar(),
});
runtime.attachRoot(document.querySelector('#app'));
await runtime.load({
  manifest: { id: 'hello', version: '1', abi: 1, domain: 'trusted', origin: 'factory', surfaces: ['root'] },
  activate(ctx) { ctx.mount('root', element => { element.textContent = 'Hello'; }); },
});
await runtime.restoreAfterBoot();

const draft = await runtime.stage({
  manifest: { id: 'focus', version: '1', abi: 1, domain: 'sandboxed', origin: 'user', surfaces: ['root'] },
  worker: 'kernel.ui.post("Ready");',
  ui: { html: '<p>Hello</p>', css: '', source: "kernelView.onState(s => { if (s) document.querySelector('p').textContent = s; });" },
});
if (draft.ok) await runtime.install(draft.draftId);
```

For a headless host, import the root entry in Node ESM, load factory modules, and supply a `StorageDriver` when modules need conditional writes. DOM access starts when you attach or render a surface. The portable Hello Notes example includes installation, bindings, rollback and an editable factory suite. Within the source checkout run `npm run kernel:example`. Outside the checkout copy `examples/kernel-distros/hello`, install the exported archive there, then run `npm run build`, `npm test`, and `npm start`. Its tests use Node's built-in test runner and a local Chromium browser. Set `CHROME_BIN` to select the executable.

## Host integration

Call `stage` and display the trusted approval prompt before applying a user package. The reference repository accepts a Web Storage-compatible object with `getItem` and `setItem`. Scope this store to one application/profile. Saved history uses content hashes and approval receipts. The boot guard records interrupted activation and starts the factory distribution on the next boot. Call `restoreAfterBoot()` after trusted providers are ready.

Supply a factory package named `agent.suite` to enable self-hosting. Open a turn with `harness()`, dispatch tools through that session and call `finish(completed)` when the turn ends. The active toolchain stays available while a candidate is tested. Keep an independent host action for `restoreFactoryAgent()`.

The DOM adapters require sandboxed iframes, Workers, MessageChannel, blob URLs and modal dialogs. Hosts with a document CSP must authorize the fixed bootstrap hashes and blob Workers/scripts as required by their browser. Local storage and UI approval belong to trusted host code. An embedded hostile top-level page, a compromised host or unsandboxed trusted code can control both. A headless or native host can implement its own executor, storage and approval policy.

See the [ABI and executor guide](ABI.md).
