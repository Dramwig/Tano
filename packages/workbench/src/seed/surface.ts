// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCaller, ModuleContext, SandboxExecutor } from '@tano.page/kernel';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { readView, validateWorkbenchConfig, viewConfigSchema } from '../kernel-host/sandbox-workbench/config';

export function createSeedSurface(container: HTMLElement, storage: Pick<Storage, 'getItem' | 'setItem'>, assertCurrent: () => void = () => {}) {
  const frames = new WeakMap<AbortSignal, HTMLElement>();
  const wrapExecutor = (executor: SandboxExecutor): SandboxExecutor => ({
    start(pkg, host) {
      const config = pkg.manifest.requires?.find(r => r.name === 'workbench.views')?.config;
      if (!config || !readView(config, pkg.manifest)) return executor.start(pkg, host);
      const frame = container.ownerDocument.createElement('section');
      // Observation needs geometry while the uncommitted UI stays noninteractive.
      frame.inert = true;
      frame.style.cssText = 'position:fixed;left:-200vw;width:80vw;visibility:hidden;pointer-events:none';
      frame.dataset.owner = pkg.manifest.id;
      frames.set(host.signal, frame);
      container.append(frame);
      host.signal.addEventListener('abort', () => frame.remove(), { once: true });
      try { return executor.start(pkg, { ...host, uiHost: frame }); }
      catch (error) { frame.remove(); throw error; }
    },
  });

  function privateData(caller: CapabilityCaller) {
    const key = 'tano.seed.v1.data.' + caller.manifest.id;
    async function read() {
      caller.signal.throwIfAborted();
      assertCurrent();
      const content = caller.phase === 'candidate' ? null : storage.getItem(key);
      const hash = content === null ? null : await sha256HexBytes(new TextEncoder().encode(content));
      caller.signal.throwIfAborted();
      assertCurrent();
      return { content, hash };
    }
    return {
      read,
      async writeIfMatch(content: string, baseHash: string | null) {
        if (caller.phase !== 'active') return { ok: false, reason: 'staged' };
        if (typeof content !== 'string' || content.length > 65536) throw new Error('模块数据超过 64 KiB');
        // TextEncoder silently maps unpaired surrogates to U+FFFD. Distinct
        // stored strings must not acquire the same base hash this way.
        if (/[\ud800-\udfff]/u.test(content)) throw new Error('模块数据必须是有效的 UTF-8 文本');
        const bytes = new TextEncoder().encode(content);
        if (bytes.length > 65536) throw new Error('模块数据超过 64 KiB');
        return navigator.locks.request(key, { signal: caller.signal }, async () => {
          const hash = await sha256HexBytes(bytes);
          const before = await read();
          if (before.hash !== baseHash) return { ok: false, reason: 'conflict', current: before };
          if (before.content !== null && /[\ud800-\udfff]/u.test(before.content)) {
            throw new Error('旧数据无法无损编码为 UTF-8，已保留原值');
          }
          caller.signal.throwIfAborted();
          assertCurrent();
          // Web Locks serialize participating writers. Check the stored value again
          // after the async digest, with no suspension before the write.
          if (storage.getItem(key) !== before.content) {
            return { ok: false, reason: 'conflict', current: await read() };
          }
          storage.setItem(key, content);
          return { ok: true, hash };
        });
      },
    };
  }
  function provide(ctx: ModuleContext) {
    ctx.provide('app.data', { forCaller: privateData }, {
      reads: ['read'], writes: ['writeIfMatch'],
      documentation: { description: '当前模块私有数据。read() 返回 {content,hash}，空值均为 null。writeIfMatch(content字符串,baseHash) 条件提交，冲突返回 current，禁止静默覆盖。上限 64 KiB。' },
    });
    ctx.provide('workbench.views', { forCaller(caller: CapabilityCaller) {
      return { open(id: string) {
        const config = caller.manifest.requires?.find(r => r.name === 'workbench.views')?.config;
        const frame = frames.get(caller.signal);
        if (!config || readView(config, caller.manifest)?.id !== id || caller.signal.aborted || !frame) {
          throw new Error('视图不可用');
        }
        frame.scrollIntoView({ block: 'nearest' });
        return { ok: true };
      } };
    } }, {
      writes: ['open'],
      documentation: { description: '在独立沙箱中展示一个带 UI 的视图。', configSchema: viewConfigSchema },
      binding: {
        validate: (config, manifest) => validateWorkbenchConfig('workbench.views', () => readView(config, manifest)),
        describe(config, manifest) { return ['显示视图「' + readView(config, manifest)?.label + '」']; },
        bind(_, config, caller) {
          const view = readView(config, caller.manifest);
          const frame = frames.get(caller.signal);
          if (!frame || !view) throw new Error('缺少视图');
          frame.setAttribute('aria-label', view.label);
          frame.style.cssText = '';
          frame.inert = false;
          return () => { frame.inert = true; frame.hidden = true; };
        },
      },
    });
  }
  return { wrapExecutor, provide };
}
