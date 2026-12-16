<!-- SPDX-License-Identifier: Apache-2.0 -->
# Public kernel contracts

## Compatibility

| Contract | Version | Scope |
| --- | --- | --- |
| Module ABI | `KERNEL_ABI_VERSION = 1` | Manifest, serialized sandbox package, Worker API and view messages |
| Self-hosting | `AGENT_SUITE_CONTRACT = 1` | Harness description, tools, module-management capability and candidate probe |
| Host API | Core package version | Runtime options, adapters, storage, approval, testing and exported types |

Within either numbered contract release, changes are additive. An incompatible change introduces a new contract number. The runtime must continue loading the previous version at least until the next Core major release, with deprecation announced in the changelog at least one Core minor release in advance. Before Core 1.0, a minor release may change the host API incompatibly. Each such change requires a reviewed declaration snapshot and a changelog entry.

## Module ABI 1

A manifest identifies a module by `id`, `version`, `abi`, `domain` and `origin`. It can declare `requires`, `provides` and `surfaces`. A requirement can be optional and carry JSON configuration. Its provider validates that configuration during staging, describes the contribution for approval and binds it at commit. The returned disposer withdraws the contribution.

A sandbox package contains the manifest, classic Worker body and optional `ui: { html, css, source }`. A root takeover requires a UI. A UI without a root requires a configured binding. Standalone validation uses the manifest and package JSON schemas. Register the manifest schema with the validator before compiling the package schema. The runtime also verifies caller-supplied origin, unique requirement names, UTF-8 byte budgets and JSON depth. Canonical package bytes and SHA-256 identify the approved source.

| Worker API | Behavior |
| --- | --- |
| `kernel.manifest` | Immutable id and version |
| `kernel.capability(name)[method](...args)` | Calls a declared capability over RPC |
| `kernel.provide(name, implementation)` | Registers methods for a declared capability |
| `kernel.events.on(name, handler)` | Receives host events and returns an unsubscribe function |
| `kernel.events.subscribe(capability, event, handler)` | Subscribes to named push events on a declared capability (requires `capability` in `manifest.requires`) and returns an unsubscribe function |
| `kernel.ui.post(state)` / `kernel.ui.onMessage(handler)` | Publishes view state and receives view events |
| `kernel.log(level, message, data?)`, `kernel.reportFailure(error)`, `kernel.onDispose(fn)` | Diagnostics, failure notification and bounded cleanup |

In view source, `kernelView.onState(handler)` delivers the latest state and subsequent updates. Until the Worker first calls `kernel.ui.post`, the latest state is `null`, so a view must render an empty or loading state for it. `kernelView.postMessage(payload)` returns a promise for host delivery. `kernelView.theme()` returns a frozen `{ mode, properties }` with CSS custom-property names including the leading `--`. `kernelView.onTheme(handler)` delivers the current theme and updates. Both subscriptions return an unsubscribe function. A distribution may supply its own extended view API in addition to these four methods.

## Self-hosting contract 1

The factory seed and generated versions use the same package format. The reserved module `agent.suite` is headless and sandboxed. It requires `kernel.modules` and provides only `agent.harness`. Its `describe()` returns the contract number, manifest version, prompt hints and tool schemas. It must expose `kernel_inspect`, `kernel_read_module_source`, `kernel_stage` and `kernel_install` through `execute(name, args)`.

`kernel.modules` exposes inspection, capability discovery, source/history, staging, install, rollback and takeover exit. The working-copy methods are `checkout`, `create`, `outline`, `readFile`, `editFile`, `writeFile` and `discard`. Copies belong to the creating module. Overwriting a file requires its base hash. Stage a copy with `{ copyId }` and use the returned draft id for installation.

A candidate must call `readSource('agent.suite')` in its `selfTest()`, stage an otherwise identical package with a different version, and attempt to install that exact draft. It returns the read identity, stage receipt and staged-write denial. The kernel checks the actual calls and receipts. A successful replacement waits for turn completion. A failed probe retains the active version. Factory restore selects the seed again.

## Host API and trust boundary

| Import subpath | Public surface |
| --- | --- |
| `.` | `createKernel`, module/storage/agent constants, `parseSandboxPackage`, `packageBytes`, manifests, capabilities, lifecycle, approval, errors, store and executor interfaces |
| `./dom` | `createSandboxExecutor`, `createApprovalPresenter`, `createTakeoverBar`, `createKernelRepository`, `workerFrame`, `viewFrame` and their option/control/probe types |
| `./sandbox-glue` | `sandboxBootstrap`, `kernelWorkerSource`, `createKernelWorkerPrelude`, `createPackagePackets`, `uiSandboxBootstrap`, `uiSandboxHash`, `uiInnerBootstrap`, `uiInnerHash`, `viewClientSource` |
| `./testing` | `conformanceCases`, `checkExecutor`, `ConformanceCase` |
| `./schema/manifest.json`, `./schema/sandbox-package.json` | ABI 1 JSON Schemas |

The kernel, approval surface, recovery shell, factory seed and history storage form the trusted base. A trusted factory module executes in the host realm and must register cleanup. User modules run in a Worker in an opaque frame. Their views run in a separate opaque iframe with restrictive CSP. The host owns navigation, capability permissions and visible approval. The reference adapter gates message size, rate, concurrency and deadlines. A blocked Worker loses its heartbeat and the candidate is discarded. Browser isolation provides no hard process memory or CPU quota. A native supervisor can additionally restart an unresponsive WebView.

Use `createKernelWorkerPrelude(pkg.manifest, host.interactive)` for the complete classic Worker ABI prelude. The host side of its packet protocol uses `createPackagePackets(SANDBOX_LIMITS, privileged)`, enabling package transfer only for declared module-management clients. The required harness tool names are also exported as `REQUIRED_AGENT_TOOLS`.

To implement `SandboxExecutor.start(pkg, host)`, return a `SandboxInstance` with a readiness promise, RPC methods, heartbeat, view probe and immediate termination. Route declared capability requests through `host.onCall`. Forward logging and fatal errors, retire pending requests and close all realms on teardown. A UI probe must measure an actual render in a connected host. Keep proposal approval outside the candidate. Run every `conformanceCases` entry through `checkExecutor(executor, element, scenario)` in a browser. Test full boot, history and rollback in the host as well.

## Unreleased host API changes

Trusted capability providers can supply `{ forCaller(caller) }` to allocate a handle per consuming scope. `caller.manifest.origin` identifies the source and `caller.phase` changes from `candidate` to `active` at publication. Candidate writes are staged. Configured bindings can implement `probe(id, config, caller)` after observation. A failed or timed-out probe returns phase `probe` with a stage report and preserves the active version.

A capability provider can list methods that wait for a person's decision in `effects.interactive`. The kernel passes those of the module's declared requirements to `SandboxHost.interactive`, and `createKernelWorkerPrelude(manifest, interactive)` gives only those Worker calls the approval deadline. Every other capability call keeps the startup deadline. Custom executors that omit the map keep the startup deadline for all calls. `kernel.modules` declares `install` and `rollback`.

A host may contribute labeled actions to the DOM recovery shell through `recoveryActions`. A view executor may return `textPreview` from its rendered view probe.

Hosts may register optional sandbox packages in `factorySeeds`. Checkout falls back to the supplied source. Enabling a seed uses module approval. Disabling a seed preserves its history. Repositories that persist optional seeds implement the disabled selection. `factoryAgentSuite` keeps its existing bootstrap behavior.

The first standalone release adds the DOM, sandbox-glue, testing and schema entry points. The dialog class also identifies the shadow host. Its dialog is available to host styles through `::part(dialog)`. The observation timer is an internal implementation detail. Default diagnostics and recovery copy are English. Existing ABI 1 packages and the contract 1 harness format remain supported. Hosts can supply localized copy and window controls.

Hosts may declare `protectedModuleIds` in `KernelOptions` so user packages cannot claim reserved host module IDs even before those factory modules finish loading (loaded non-seed `origin: 'factory'` modules are always protected by default). `createKernelRepository(storage, options?)` accepts optional `modulesKey` and `bootKey` overrides while defaulting to the ABI 1 keys (`tano.kernel.modules.v1` and `tano.kernel.boot.v1`).

Sandbox packages may additionally declare named multi-view bundles (`views: Record<string, SandboxUiBundle>`, up to `SANDBOX_LIMITS.maxViews`) and external content-addressed binary assets (`assets: SandboxAssetEntry[]`, up to `SANDBOX_LIMITS.maxAssets`, `maxAssetBytes`, and `maxTotalAssetBytes`), while preserving full compatibility with single-`ui` ABI 1 packages. `parseSandboxPackage(input, origin?)` and `kernel.stage(input)` accept `'user'`, `'workspace'`, and `'community'` sandboxed origins while keeping `'factory'` reserved for host-supplied seeds. Workspace-origin packages (`origin: 'workspace'`) are never persisted in the global cross-workspace `ModuleStore` history and are never auto-restored by `restoreAfterBoot()`; hosts authorize them per `(workspaceId, moduleId, contentHash)` in device-local application data.

Capability providers may declare push event names in `CapabilityEffects.events` and deliver events via `ModuleContext.emitCapabilityEvent(capability, event, payload)`. Sandboxed modules subscribe with `kernel.events.subscribe(capability, event, handler)` (sending `subscribe` / `unsubscribe` `SandboxCall` messages). The kernel verifies that the subscriber declared `capability` in `manifest.requires`, delivers only to active authorized subscribers through `SandboxInstance.emitCapabilityEvent`, and automatically revokes subscriptions when a module unloads or the capability is withdrawn. `./testing` adds the `'capability-events'` conformance case to verify executor support.

`KernelOptions.sandboxObserveMs` optionally configures the sandbox commit observation window (defaulting to `DEFAULT_OBSERVE_MS = 1000`). `createSandboxExecutor(options)` and `createKernelWorkerPrelude(manifest, interactive?, limits?)` accept optional `SandboxExecutorLimits` overrides, and `SandboxInstance.call` accepts an optional per-call `timeoutMs`.

### W3.5 composition semantics (ADR 0003 D7, D9–D11, ABI 1 additive)

- **Dependency graph & waiting lifecycle (D9)**: `@tano.page/kernel` exports product-agnostic graph helpers (`buildDependencyGraph`, `computeDeactivationOrder`, `checkCandidateGraph`, `isBlockingRequirement`, `mergeModuleCapabilities`, `listOptionalDependents`). `ModuleState` adds `'waiting'`, `kernel.load(module, { whenUnavailable })` defaults to `'fail'` and supports `'wait'` for factory/recovery modules, and `inspect()` exposes `missing`, `waitingReason`, and `needsReapproval`. Automatic dependency-driven restarts are throttled to at most 3 within 60 seconds (resetting on window expiry, manual `kernel.load()`, or provider/module fingerprint change). Optional capabilities should be resolved on demand via `ctx.optionalCapability()` rather than cached across swaps.
- **Vetoable cascade deactivation & hot-swap dependent restart (D9)**: `KernelOptions.beforeDeactivate` and `kernel.onBeforeDeactivate(hook)` run once per affected reverse-topological batch before disposal; any veto leaves zero modules disposed. On provider `swap()`, trusted blocking dependents are snapshotted, disposed, and restarted/migrated in topological order, reporting per-dependent results in `SwapResult.dependents` while keeping the provider on V2 if a dependent fails migration.
- **Capability `apiVersion` & `bail` / `waterfall` events (D7, D10)**: `CapabilityEffects.apiVersion` and `CapabilityRequirement.apiVersion` default to `1`. `CapabilityEffects.events` accepts either string names (default `'notify'`) or `CapabilityEventDeclaration` objects (`mode: 'notify' | 'bail' | 'waterfall'`, `deadlineMs` default `250` / max `2000`, `onTimeout: 'pass' | { bail }`). Subscribing to `bail` or `waterfall` requires naming the event in `manifest.requires[].intercepts`; `waterfall` is restricted to the trusted domain. `ModuleContext` adds `onCapabilityEvent` and `dispatchCapabilityEvent`; `SandboxInstance` adds optional `dispatchCapabilityEvent` (legacy executors without it follow `onTimeout`). Sandboxed `bail` subscribers are automatically unsubscribed with a kernel notice after 3 consecutive timeouts. `./testing` adds the `'capability-event-bail'` conformance case.
- **Distro composition (D11)**: Distro entry `order` is deprecated as a within-layer tie-breaker and scheduled for removal in W6; load order is derived topologically from `requires` / `provides`.

## ABI 2 candidates

To preserve byte-level compatibility across ABI 1 hosts, CSP hashes and persisted browser storage, the following legacy product-prefixed wire names remain unchanged in ABI 1 and are queued for neutral naming in ABI 2:

- Reference DOM repository default storage keys: `tano.kernel.modules.v1` and `tano.kernel.boot.v1` (already overridable via `KernelRepositoryOptions` in ABI 1).
- Sandbox bootstrap postMessage types: `tano-plugin-init`, `tano-view-init`, `tano-view-code`, `tano-view-connect`, `tano-view-channel`.
