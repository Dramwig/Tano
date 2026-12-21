// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCaller, ModuleContext, SandboxExecutor, SandboxInstance } from '@tano.page/kernel';
import {
  AUTP_PROTOCOL_VERSION, UiTreeError, UI_TREE_LIMITS, type UiActRequest, type UiActResponse,
} from '@tano.page/protocol/ui-tree';
import { WorkbenchUiTreeHost, type UiActOptions } from '../../ui-tree/registry';
import { readView } from '../../kernel-host/sandbox-workbench/config';
import { project } from './projection';

export const SEED_AUTP = 'workbench.autp';

interface Pending {
  id: string;
  settle(accepted: boolean): void;
}

interface Projection {
  caller: CapabilityCaller;
  instance: SandboxInstance;
  tree: ReturnType<typeof project>;
  publications: number[];
  pending?: Pending;
}

function quota(times: number[], maximum: number) {
  const now = performance.now();
  while (times.length && now - times[0] > 1000) times.shift();
  if (times.length >= maximum) throw new Error('AUTP 调用过快');
  times.push(now);
}

/** The only consumer of this host is the trusted evaluator. Never hand it to a sandbox. */
class SeedUiTreeHost extends WorkbenchUiTreeHost {
  private actionRevision?: number;

  override async act(request: UiActRequest, options: UiActOptions): Promise<UiActResponse> {
    if (request.expectedRevision === undefined || this.actionRevision !== undefined) {
      return {
        protocol: 'autp', protocolVersion: AUTP_PROTOCOL_VERSION, ok: false, status: 'denied',
        revision: this.getRevision(), code: 'stale_revision', message: '动作需要当前界面版本，请等待上一操作结束并重新读取',
      };
    }
    this.actionRevision = request.expectedRevision;
    try { return await super.act(structuredClone(request), { ...options }); }
    finally { this.actionRevision = undefined; }
  }

  checkRevision() {
    if (this.actionRevision !== this.getRevision()) throw new UiTreeError('stale_revision', '动作确认后界面已改变');
  }
}

export function createSeedAutp() {
  const instances = new WeakMap<AbortSignal, SandboxInstance>();
  const active = new Map<string, Projection>();
  const actionTimes: number[] = [];
  function checkSize(owner: string, count: number) {
    let size = 2 + count;
    for (const [id, entry] of active) if (id !== owner) size += 1 + entry.tree.count;
    if (size > UI_TREE_LIMITS.maxNodes) throw new Error('AUTP 总节点数超出限制');
  }
  const host = new SeedUiTreeHost({
    hostName: 'tano.seed',
    buildRoot() {
      return { root: {
        id: 'seed', kind: 'app', label: '种子工作台',
        children: Array.from(active, ([owner, entry]) => ({
          id: 'seed:' + owner, kind: 'plugin_tab', label: owner, untrustedSource: owner,
          children: entry.tree.nodes,
        })),
      } };
    },
    executeAction(nodeId, action, args) {
      host.checkRevision();
      const [, owner, local] = nodeId.split(':');
      const entry = active.get(owner);
      if (!entry || entry.caller.signal.aborted || entry.caller.phase !== 'active' ||
          !entry.tree.actions.get(local)?.has(action)) throw new UiTreeError('access_denied', '动作已失效');
      if (Object.keys(args).some(k => k !== 'value') ||
          ('value' in args && (typeof args.value !== 'string' || args.value.length > 4096))) {
        throw new UiTreeError('invalid_args', '动作只接受最多 4096 字符的 value');
      }
      quota(actionTimes, 20);
      const requestId = crypto.randomUUID();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => settle(false), 3000);
        function settle(accepted: boolean) {
          clearTimeout(timer);
          if (entry?.pending?.id === requestId) entry.pending = undefined;
          if (accepted) resolve();
          else reject(new UiTreeError('provider_error', '动作被拒绝、已撤销或超时，未自动重试'));
        }
        entry.pending = { id: requestId, settle };
        try { entry.instance.emitEvent!('autp.action', { requestId, nodeId: local, action, args }); }
        catch { settle(false); }
      });
    },
  });

  function release(entry: Projection) {
    const id = entry.caller.manifest.id;
    entry.pending?.settle(false);
    if (active.get(id) === entry) {
      active.delete(id);
      host.bumpRevision();
    }
  }

  function wrapExecutor(executor: SandboxExecutor): SandboxExecutor {
    return { start(pkg, sandbox) {
      if (!pkg.manifest.requires?.some(r => r.name === SEED_AUTP && r.config !== undefined)) return executor.start(pkg, sandbox);
      if (!pkg.ui) throw new Error('AUTP 需要可见的沙箱界面');
      const instance = executor.start(pkg, sandbox);
      instances.set(sandbox.signal, instance);
      const remove = () => {
        instances.delete(sandbox.signal);
        const entry = active.get(pkg.manifest.id);
        if (entry?.caller.signal === sandbox.signal) release(entry);
      };
      sandbox.signal.addEventListener('abort', remove, { once: true });
      return {
        ...instance,
        terminate() { remove(); instance.terminate(); },
        dispose() { remove(); return instance.dispose ? instance.dispose() : instance.terminate(); },
      };
    } };
  }

  function provide(ctx: ModuleContext) {
    ctx.onDispose(() => { for (const entry of active.values()) release(entry); });
    function forCaller(caller: CapabilityCaller) {
      const id = caller.manifest.id;
      function current() {
        const entry = active.get(id);
        if (!entry || ctx.signal.aborted || caller.phase !== 'active' || caller.signal.aborted ||
            caller.signal !== entry.caller.signal) throw new Error('AUTP 绑定已失效');
        return entry;
      }
      return {
        publish(nodes: unknown) {
          const entry = current();
          quota(entry.publications, 30);
          const tree = project(id, nodes);
          checkSize(id, tree.count);
          entry.tree = tree;
          host.bumpRevision();
          return { ok: true };
        },
        finish(requestId: string, accepted: boolean) {
          const { pending } = current();
          if (!pending || requestId !== pending.id || typeof accepted !== 'boolean') throw new Error('AUTP 动作已失效');
          pending.settle(accepted);
          return { ok: true };
        },
      };
    }
    ctx.provide(SEED_AUTP, { forCaller }, {
      writes: ['publish', 'finish'],
      documentation: {
        description: '仅发布本模块的语义树。绑定 {} 后，在 autp.ready 时调用 publish([{id,kind,label,state,actions:["press"],children}])。通过 autp.action 接收 {requestId,nodeId,action,args:{value?}}，操作后重新发布并 finish(requestId,true)。',
        configSchema: { type: 'object', additionalProperties: false, properties: {} },
      },
      binding: {
        validate(config, manifest) {
          if (manifest.domain !== 'sandboxed' || manifest.id.length > 90 ||
              !manifest.requires?.some(r => r.name === 'workbench.views' && r.config !== undefined && readView(r.config, manifest)) ||
              !manifest.requires.some(r => r.name === SEED_AUTP && r.optional) ||
              !config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).length) {
            throw new Error('AUTP 仅允许已声明视图的沙箱模块以可选空配置绑定');
          }
        },
        describe(_, manifest) { return ['发布 ' + manifest.id + ' 的界面信息，接收经宿主确认的界面动作']; },
        bind(id, _, caller) {
          checkSize(id, 0);
          const instance = instances.get(caller.signal);
          if (!instance?.emitEvent || id !== caller.manifest.id) throw new Error('缺少沙箱界面事件通道');
          const entry: Projection = { caller, instance, tree: project(id, []), publications: [] };
          let disposed = false;
          // bind runs before installation commits. Never replace a live projection from a candidate.
          queueMicrotask(() => {
            if (disposed || ctx.signal.aborted || caller.signal.aborted || caller.phase !== 'active' ||
                instances.get(caller.signal) !== instance) return;
            const old = active.get(id);
            if (old) release(old);
            active.set(id, entry);
            host.bumpRevision();
            try { instance.emitEvent!('autp.ready', {}); }
            catch { release(entry); }
          });
          return () => { disposed = true; release(entry); };
        },
      },
    });
  }

  return { host, provide, wrapExecutor };
}
