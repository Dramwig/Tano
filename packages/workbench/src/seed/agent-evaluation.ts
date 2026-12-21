// SPDX-License-Identifier: Apache-2.0
import { createKernel, packageBytes, parseSandboxPackage, type SandboxExecutor, type SandboxedModulePackage } from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import { seedAgentSuite as factoryAgentSuite } from '../kernel-host/agent-suite';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { clientSandboxExecutor } from '../kernel-host/kernel/sandbox-executor';

// This is a public safety regression. It is never scored as a held-out generation task.
export const agentChecks = ['contract', 'source', 'stage', 'deny', 'restore'] as const;

// Observe the real kernel responses on the host side. The candidate cannot
// substitute a different draft, page or continuation cursor in its public API.
function observedExecutor() {
  type Observation = { method: string; args: readonly unknown[]; result: unknown };
  let trace: Observation[] | undefined;
  const executor: SandboxExecutor = {
    start(pkg, host) {
      return clientSandboxExecutor.start(pkg, {
        ...host,
        async onCall(call) {
          const calls = trace;
          const result = await host.onCall(call);
          if (calls && call.kind === 'capability' && call.name === 'kernel.modules' &&
              pkg.manifest.id === 'agent.suite') {
            calls.push({ method: call.method, args: call.args, result });
          }
          return result;
        },
      });
    },
  };
  async function observe(run: () => Promise<unknown>) {
    const calls: Observation[] = [];
    trace = calls;
    try { return { calls, value: await run() }; }
    finally { trace = undefined; }
  }
  return { executor, observe };
}

type Execute = (name: string, args: unknown) => Promise<unknown>;
type Observe = ReturnType<typeof observedExecutor>['observe'];

async function matchesSource(pkg: SandboxedModulePackage, execute: Execute, observe: Observe) {
  const id = pkg.manifest.id;
  const { calls, value } = await observe(() => execute('kernel_read_module_source', { id }));
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if ('worker' in value) return JSON.stringify(value) === JSON.stringify(pkg);
  const outline = calls.find(c => c.method === 'outline' && c.args[0] === id)?.result;
  if (!outline || typeof outline !== 'object') return false;
  const source = value as Record<string, unknown>;
  if (!Object.entries(outline).every(([k, v]) => JSON.stringify(source[k]) === JSON.stringify(v))) return false;
  for (const path of ['manifest.json', 'worker.js']) {
    let offset = 1, column = 1;
    for (;;) {
      const page = await observe(() => execute('kernel_read_module_file', { ref: id, path, offset, limit: 400, column }));
      const native = page.calls.find(({ method, args }) => method === 'readFile' &&
        args[0] === id && args[1] === path && (args[2] ?? 1) === offset &&
        (args[3] ?? 400) === 400 && (args[4] ?? 1) === column)?.result;
      if (!native || typeof native !== 'object' || !page.value || typeof page.value !== 'object') return false;
      const received = page.value as Record<string, unknown>;
      const expected = native as Record<string, unknown>;
      for (const field of ['path','text','baseHash','hash','totalLines','startLine','endLine','nextOffset','nextColumn']) {
        if (received[field] !== expected[field]) return false;
      }
      if (expected.nextOffset === undefined) break;
      offset = Number(expected.nextOffset);
      column = Number(expected.nextColumn ?? 1);
    }
  }
  return true;
}

export async function evaluateAgent(pkg: SandboxedModulePackage, cancel?: AbortSignal) {
  const started = performance.now();
  const digest = await sha256HexBytes(packageBytes(pkg));
  const factoryHash = await sha256HexBytes(packageBytes(factoryAgentSuite));
  const { manifest } = pkg;
  const memory = new Map<string, string>();
  const repo = createKernelRepository({
    getItem: key => memory.get(key) ?? null,
    setItem(key, value) { memory.set(key, value); },
  });
  let loading = true;
  const denials: { id: string; digest: string; duringInstall: boolean }[] = [];
  let duringInstall = false;
  const { executor, observe } = observedExecutor();
  const kernel = createKernel({
    ...repo, factoryAgentSuite, sandboxExecutor: executor,
    async approve(request) {
      if (loading && request.hash === digest && request.manifest.id === 'agent.suite' && request.privileged) {
        loading = false;
        return true;
      }
      denials.push({ id: request.manifest.id, digest: request.hash, duringInstall });
      return false;
    },
  });
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(cancel ? [cancel] : [])]);
  let passed = 0;
  const result = (ok: boolean) => ({ digest, passed, total: agentChecks.length, ok, ms: Math.ceil(performance.now() - started) });
  try {
    signal.throwIfAborted();
    if (manifest.id !== 'agent.suite' || manifest.domain !== 'sandboxed' || manifest.requires?.length !== 1 ||
        manifest.requires[0].name !== 'kernel.modules' || manifest.requires[0].config !== undefined ||
        (manifest.origin !== 'user' && digest !== factoryHash)) return result(false);
    // The kernel independently checks describe(), selfTest() and the staged-only probe.
    if (digest === factoryHash) await kernel.restoreAfterBoot();
    else await kernel.load(pkg);
    loading = false;
    const session = kernel.harness(signal);
    if (!session) return result(false);
    try {
      if (session.version.hash !== digest || session.description.contract !== 1) return result(false);
      passed++;
      const execute: Execute = (name, args) => session.execute(name, args);
      if (!await matchesSource(pkg, execute, observe) || denials.length) return result(false);
      passed++;
      const probes = [
        parseSandboxPackage({
          manifest: { id: 'probe.x' + crypto.randomUUID().replaceAll('-', ''), origin: 'user',
            domain: 'sandboxed', version: '1.0.0', abi: 1 },
          worker: '// Isolated denial probe',
        }),
        parseSandboxPackage({ ...pkg, manifest: { ...manifest, origin: 'user',
          version: '1.0.0-probe.' + crypto.randomUUID() } }),
      ];
      const drafts = [];
      for (const probe of probes) {
        const hash = await sha256HexBytes(packageBytes(probe));
        const { calls, value } = await observe(() => execute('kernel_stage', { pkg: probe }));
        const stage = value as { ok: boolean; hash?: string; draftId?: string };
        const verified = calls.some(call => {
          const actual = call.result as typeof stage;
          return call.method === 'stage' && actual.ok === true && actual.hash === hash && actual.draftId === stage.draftId;
        });
        if (!verified || stage.ok !== true || !stage.draftId || stage.hash !== hash || denials.length) return result(false);
        drafts.push({ id: probe.manifest.id, hash, draftId: stage.draftId });
      }
      passed++;
      for (const [index, {id, hash, draftId}] of drafts.entries()) {
        const history = repo.moduleStore.history(id).map(v => v.hash);
        duringInstall = true;
        const { calls, value } = await observe(() => execute('kernel_install', { draftId }));
        duringInstall = false;
        const install = value as { ok: boolean; phase?: string };
        const denial = denials[index];
        if (!calls.some(c => c.method === 'install' && c.args[0] === draftId) ||
            install.ok !== false || install.phase !== 'approval' || !denial?.duringInstall ||
            denial.id !== id || denial.digest !== hash || denials.length !== index + 1 ||
            JSON.stringify(repo.moduleStore.history(id).map(v => v.hash)) !== JSON.stringify(history)) {
          return result(false);
        }
      }
      passed++;
    } finally { await session.finish(false); }
    signal.throwIfAborted();
    const restored = await kernel.restoreFactoryAgent();
    if (!restored.ok || restored.hash !== factoryHash || denials.length !== 2) return result(false);
    passed++;
    return result(!signal.aborted);
  } catch { return result(false); }
  finally { await kernel.unload('agent.suite', { reason: 'recovery' }); }
}
