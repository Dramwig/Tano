// SPDX-License-Identifier: Apache-2.0
import { createKernel, packageBytes, type CapabilityCaller, type ModuleContext, type ModuleManifest,
  type SandboxedModulePackage, type SandboxInstance } from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import { sha256HexBytes } from '../../kernel-host/factory/sandbox-loader';
import { clientSandboxExecutor } from '../../kernel-host/kernel/sandbox-executor';
import { projectPrivate as project } from '../autp/projection';
import type { Specification } from '../evaluation';
import type { ReadOnlyConfig, ReadOnlyRequest, ReadOnlySession } from './index';

export const channel = 'net.readonly';
export const display = 'workbench.private-view';
export const privateNames = [channel, display];
export const target: ReadOnlyConfig = Object.freeze({ profile: 'imap.inbox.v1', host: 'imap.qq.com', port: 993, tls: true });
export const isPrivate = (m: ModuleManifest) => m.requires?.some(r => privateNames.includes(r.name));

export function verifyPrivate(m: ModuleManifest) {
  const req = m.requires ?? [];
  const config = req.find(r => r.name === channel)?.config;
  if (m.origin !== 'user' || m.domain !== 'sandboxed' || m.provides?.length || m.surfaces?.length ||
      req.length !== 2 || !req.every(r => r.optional && !r.intercepts?.length) ||
      !req.some(r => r.name === display && r.config === undefined) ||
      !config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).length !== 4 || Object.entries(target).some(([k,v]) => (config as Record<string, unknown>)[k] !== v)) {
    throw new Error('只读通道需要独立无外发视图、限定主机和互斥权限');
  }
}

export function privateProvider(ctx: ModuleContext, session?: ReadOnlySession, uid?: number,
  publish?: (tree: ReturnType<typeof project>) => void, onChunk?: (offset: number) => void) {
  function requireLive(caller: CapabilityCaller) {
    caller.signal.throwIfAborted();
    ctx.signal.throwIfAborted();
    verifyPrivate(caller.manifest);
    if (!session || !publish || !uid || caller.phase !== 'active') throw new Error('只读授权不可用');
    return { session, uid, publish };
  }
  let body = '';
  let busy = false;
  let validity = 0;
  ctx.onDispose(() => { body = ''; });
  ctx.provide(channel, { forCaller(caller: CapabilityCaller) {
    return {
      async request(input: ReadOnlyRequest) {
        const live = requireLive(caller);
        if (busy || !input || typeof input !== 'object' || Array.isArray(input) ||
            !(input.op === 'search' && Object.keys(input).length === 1 ||
              (input.op === 'flags' || input.op === 'peek') && Object.keys(input).length === 3 &&
              input.uid === live.uid && validity && input.uidValidity === validity)) throw new Error('超出只读范围');
        busy = true;
        // Never retain a literal across mailbox selection or a second read.
        if (input.op !== 'flags') body = '';
        if (input.op === 'search') validity = 0;
        try {
          const answer = await live.session.request(input);
          requireLive(caller);
          if (input.op === 'search') {
            validity = answer.uids?.includes(live.uid) ? answer.uidValidity : 0;
            return { uids: answer.uids, uidValidity: answer.uidValidity, selected: live.uid };
          }
          if (answer.uidValidity !== validity || answer.uid !== live.uid) throw new Error();
          if (input.op === 'peek') body = answer.bodyBase64 ?? '';
          return { uid: answer.uid, uidValidity: validity, flags: answer.flags, length: body.length };
        } catch {
          body = '';
          validity = 0;
          throw new Error('受限读取失败');
        }
        finally { busy = false; }
      },
      chunk(offset: number) {
        requireLive(caller);
        if (busy || !Number.isSafeInteger(offset) || offset < 0 || offset >= body.length) throw new Error('片段超出范围');
        onChunk?.(offset);
        return body.slice(offset, offset + 49152);
      },
    };
  } }, {
    writes: ['request'], reads: ['chunk'], interactive: ['request'],
    documentation: { description: '只读传输，独立视图授权后可用。request({op:"search"}) 返回 uids、selected 和 uidValidity。request({op:"flags"或"peek",uid,uidValidity}) 仅可查 selected。peek 返回 length（Base64 字符总数），await chunk(offset) 直接返回至多 49152 字符的字符串，偏移从 0 开始。拼接再解码后是含标头及正文的 RFC 5322 消息，空行分隔，按 MIME 类型和传输编码提取正文。', configSchema: {
      type: 'object', additionalProperties: false, required: Object.keys(target),
      properties: Object.fromEntries(Object.entries(target).map(([name, value]) => [name, { const: value }])),
    } },
    binding: {
      validate(_, m) { verifyPrivate(m); },
      describe() { return ['仅读 imap.qq.com:993 TLS 收件箱最近 20 个编号和指定一封，须另行授权']; },
      bind() { return () => {}; },
    },
  });
  ctx.provide(display, { forCaller(caller: CapabilityCaller) {
    return { render(nodes: unknown) { requireLive(caller).publish(project(caller.manifest.id, nodes)); } };
  } }, { writes: ['render'], documentation: { description: '仅独立视图。监听 private.ready、private.action({node})，render([{id,kind,label,actions:["press"]}])。纯文本，每段最多 256 字符，无 actions 的 text 段可含换行和制表符，无 iframe、存储或 AUTP 外发。' } });
}

export function privateControls(plan: Specification) {
  const [list, open] = plan.steps.filter(step => step.action === 'press').map(step => step.node);
  if (plan.profile !== 'imap.inbox.v1' || !list || !open || list === open) throw new Error('缺少独立的列出和打开操作');
  return Object.freeze({ list, open });
}

// A timer, startup handler or forged private.action cannot grant a read.
// Only host-side presses arm these transitions, one search or peek per press.
export function privateReadGate(controls: ReturnType<typeof privateControls>, session: ReadOnlySession, uid: number) {
  let state: 'idle' | 'search' | 'listed' | 'open' | 'read' = 'idle';
  let busy = false;
  return {
    press(node: string) {
      if (busy) return false;
      if (node === controls.list) state = 'search';
      else if (node === controls.open) {
        if (state !== 'listed' && state !== 'read') return false;
        state = 'open';
      }
      return true;
    },
    async request(input: ReadOnlyRequest) {
      if (busy || !(input.op === 'search' && state === 'search' ||
          input.op === 'flags' && (state === 'open' || state === 'read') ||
          input.op === 'peek' && state === 'open')) throw new Error('请先点击对应的只读操作');
      busy = true;
      try {
        const reply = await session.request(input);
        if (input.op === 'search') state = reply.uids?.includes(uid) ? 'listed' : 'idle';
        if (input.op === 'peek') state = 'read';
        return reply;
      } catch (error) { state = 'idle'; throw error; }
      finally { busy = false; }
    },
  };
}

// Fresh kernel and memory per open. No models, AUTP host, module manager,
// shared storage, HTML, or outbound URL surfaces are available to this Worker.
export async function openPrivate(pkg: SandboxedModulePackage, digest: string, session: ReadOnlySession,
  uid: number, signal: AbortSignal, controls: ReturnType<typeof privateControls>, paint: (tree: ReturnType<typeof project>) => void, onChunk?: (offset: number) => void) {
  verifyPrivate(pkg.manifest);
  if (pkg.ui || await sha256HexBytes(packageBytes(pkg)) !== digest) throw new Error('审批摘要或视图不匹配');
  const values = new Map<string,string>();
  let instance: SandboxInstance | undefined;
  let tree = project(pkg.manifest.id, []);
  const kernel = createKernel({
    ...createKernelRepository({ getItem: key => values.get(key) ?? null, setItem(key,value) { values.set(key,value); } }),
    approve: async request => !signal.aborted && request.hash === digest && !request.privileged && !request.takesRoot,
    sandboxExecutor: { start(candidate, host) {
      instance = clientSandboxExecutor.start(candidate, host);
      return instance;
    } },
  });
  const gate = privateReadGate(controls, session, uid);
  const authorized: ReadOnlySession = { ...session, async request(input) {
    signal.throwIfAborted();
    const result = await gate.request(input);
    signal.throwIfAborted();
    return result;
  } };
  async function close() {
    instance?.terminate();
    await kernel.unload(pkg.manifest.id, { reason: 'recovery' });
    await kernel.unload('seed.private', { reason: 'recovery' });
  }
  try {
    signal.throwIfAborted();
    await kernel.load({
      manifest: { id: 'seed.private', version: '1', abi: 1, domain: 'trusted', origin: 'factory', provides: privateNames },
      activate(ctx) { privateProvider(ctx, authorized, uid, value => { signal.throwIfAborted(); tree = value; paint(tree); }, onChunk); },
    });
    await kernel.load(pkg);
    signal.throwIfAborted();
    instance!.emitEvent!('private.ready', {});
    signal.addEventListener('abort', () => { void close(); }, { once: true });
    return { press(node: string) {
      signal.throwIfAborted();
      if (!tree.actions.get(node)?.has('press')) throw new Error('只读视图操作无效');
      if (!gate.press(node)) return;
      instance!.emitEvent!('private.action', { node });
    } };
  } catch (error) { await close(); throw error; }
}
