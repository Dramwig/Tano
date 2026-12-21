// SPDX-License-Identifier: Apache-2.0
import { privateDialog } from './transport/view';
import { bootSeed } from './index';
import { resetWithReview, type SeedProfile, type SeedReview } from './repository';
import panel from './panel.html?raw';
import { isNativeRuntime } from '../platform/native-bridge';
import { authorizeNativeModel, forgetNativeModel } from './models/desktop';
import { SeedModelError, type SeedModelConfig } from './models';

export function mountSeed(container: HTMLElement, initialGoal?: string, review?: SeedReview, profile?: SeedProfile, storage: Storage = localStorage) {
  const block = container.ownerDocument.createElement('div');
  const root = block.attachShadow({ mode: 'open' });
  root.innerHTML = panel;
  container.append(block);
  let disposed = false;
  let shutdown: (() => void) | undefined;
  function dispose() {
    disposed = true;
    shutdown?.();
    block.remove();
  }
  const element = (id: string) => root.getElementById(id)!;
  const output = root.querySelector('output')!;
  const report = root.querySelector('pre')!;
  const status = (text: string) => { output.textContent = text; };
  const receipts: unknown[] = [];
  // Count only, never render arbitrary local storage contents in the trusted UI.
  function unsettled() {
    let count = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith('tano.seed.v1.turn.')) continue;
      try { if (JSON.parse(localStorage.getItem(key)!)?.pendingUsage !== false) count++; }
      catch { count++; }
    }
    return count;
  }
  const notices: string[] = [];
  const native = isNativeRuntime();
  let generation = 0;
  element('reset').onclick = async event => {
    if (!event.isTrusted || disposed) return;
    if (!confirm('停用已安装模块并重启？保留安装记录备份和模块数据，清除本次模型授权。')) return;
    generation++;
    try {
      await resetWithReview(storage, profile, count => !disposed && confirm(
        '发现 ' + count + ' 条缺失或损坏的已提交记录。备份并隔离这些记录后恢复？对应回归用例将不再参与后续评测，已有实验不能据此认定通过。取消会保留现状。'));
    } catch (error) { status(String(error)); return; }
    dispose();
    location.reload();
  };

  async function start() {
    const host = await bootSeed({
      profile, storage, chat: element('chat'), views: element('views'),
      limits: { requests: 12, tokens: 240000, outputPerRequest: 8192, tools: 24, timeoutMs: 300000 },
      record(receipt) { receipts.push(receipt); refresh(); },
      notice(text) { notices.push(text); status(text); },
    });
    if (disposed) { await host.dispose(); return; }
    let lifetime = new AbortController();
    function hide() {
      generation++;
      lifetime.abort();
      host.revoke();
    }
    function show(event: PageTransitionEvent) {
      if (!event.persisted || !lifetime.signal.aborted || disposed) return;
      lifetime = new AbortController();
      refresh();
    }
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    function invalidate(event: StorageEvent) {
      if (event.storageArea !== localStorage || (event.key && !/^tano\.seed\.v1\.(modules|reset|lineage|pending-review)(\.|$)/.test(event.key))) return;
      generation++;
      shutdown?.();
      shutdown = undefined;
      root.querySelectorAll('button').forEach(button => { button.disabled = true; });
      status('其他窗口已更改安装记录，已撤权。请刷新后重新预览。');
    }
    window.addEventListener('storage', invalidate);
    let grantTimer: number | undefined;
    function showGrant(remaining?: number) {
      window.clearTimeout(grantTimer);
      element('grant').textContent = remaining === undefined ? '' : remaining === 0
        ? '本次授权已结束，请重新授权。'
        : '本次桌面授权还可请求至多 ' + remaining + ' 次，30 分钟内有效。切换 Agent 不会重置次数。';
      if (remaining) grantTimer = window.setTimeout(() => {
        if (disposed || lifetime.signal.aborted) return;
        const current = host.inspect().remainingRequests;
        if (current === 0) refresh();
        else showGrant(current);
      }, 5000);
    }
    shutdown = () => {
      window.clearTimeout(grantTimer);
      lifetime.abort();
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('storage', invalidate);
      void host.dispose();
    };
    if (initialGoal?.trim()) {
      const goal = element('goal');
      goal.hidden = false;
      goal.querySelector('p')!.textContent = initialGoal;
      const submit = goal.querySelector('button')!;
      submit.onclick = async event => {
        if (!event.isTrusted) return;
        submit.disabled = true;
        try { status(await host.send(initialGoal)); }
        catch (error) { status(String(error)); }
        finally { submit.disabled = false; }
      };
    }
    function refresh() {
      const snapshot = host.inspect();
      showGrant(snapshot.remainingRequests);
      element('versions').replaceChildren(...snapshot.modules.filter(m => m.canRollback).map(m => {
        const button = document.createElement('button');
        button.textContent = '回滚 ' + m.id;
        button.onclick = async () => {
          button.disabled = true;
          try {
            const result = await host.rollback(m.id);
            refresh();
            if (!result.ok) status(result.error);
          } catch (error) { status(String(error)); }
          finally { button.disabled = false; }
        };
        return button;
      }));
      const draft = snapshot.ready && host.pendingReview();
      if (draft) {
        const button = document.createElement('button');
        button.textContent = '重新评测待审草稿 · ' + draft.id + ' · ' + draft.digest.slice(0, 12);
        button.onclick = async event => {
          if (!event.isTrusted || lifetime.signal.aborted) return;
          generation++;
          const { signal } = lifetime;
          button.disabled = true;
          status('正在核对草稿和生成记录，等待重新评测与审批。');
          let message: string;
          try {
            const result = await host.reviewDraft(draft.proof);
            message = result.ok ? '复审通过，已安装' : result.error;
          } catch (error) { message = String(error); }
          if (!signal.aborted) { refresh(); status(message); }
        };
        element('versions').append(button);
      }
      if (snapshot.privateTransport) for (const m of snapshot.modules) {
        const digest = m.digest;
        if (!m.privateView || !digest || m.state !== 'active') continue;
        const button = document.createElement('button');
        button.textContent = '打开独立只读视图 · ' + m.id;
        button.onclick = async event => {
          if (!event.isTrusted || lifetime.signal.aborted) return;
          generation++;
          const { signal } = lifetime;
          try {
            await host.exclusiveCurrent(async () => {
              signal.throwIfAborted();
              const { pkg, controls } = host.privatePackage(m.id, digest);
              refresh();
              await privateDialog(root, pkg, digest, controls, signal, host.ensureWritable);
            });
          } catch { if (!signal.aborted) status('只读视图已停止，请检查授权与所选范围'); }
          finally { if (!signal.aborted) { host.pause(false); refresh(); } }
        };
        element('versions').append(button);
      }
      element('readonly').textContent = snapshot.privateTransport
        ? '只读传输可申请 · 需另行授权' : '此环境未提供独立只读传输';
      const pending = unsettled();
      element('unsettled').textContent = pending ? '有 ' + pending + ' 轮用量未核实，请先核对账单，勿重复发送。' : '';
      report.textContent = JSON.stringify({ ...snapshot, receipts, notices, lineage: host.lineage() }, null, 2);
      if (native && snapshot.authorized && snapshot.remainingRequests === undefined) {
        element('grant').textContent = '本地开发委托已启用 · 按累计账本预算执行，撤销或退出即结束。';
        const form = root.querySelector('form')!;
        form.querySelector<HTMLButtonElement>('button[type=submit]')!.hidden = true;
        form.querySelectorAll('input,select').forEach(field => field.setAttribute('disabled',''));
        const key = form.querySelector<HTMLInputElement>('input[type=password]')!;
        key.hidden = true;
        root.querySelector('small')!.textContent = '本地开发 · 已绑定指定模型。密钥保存在本地开发文件中。';
      }
      status(snapshot.paused ? '已暂停' : !snapshot.ready ? '缺少能力或模块：' + snapshot.missing.join('、')
        : snapshot.authorized ? '已授权 · 每轮最多 12 次请求、24 次工具调用、24 万 Token、5 分钟' : '种子已就绪 · 模型未授权');
    }
    refresh();
    if (host.inspect().readOnly) {
      status('只读出厂镜像 · 请备份原记录并恢复初始组合');
      return;
    }
    root.querySelectorAll('button').forEach(button => { button.disabled = false; });
    const form = root.querySelector('form')!;
    if (native) {
      root.querySelector('small')!.textContent = '桌面端 · 新密钥写入系统凭据库。留空可使用已保存的凭据，每次启动需重新授权。';
      form.querySelector('input[type=password]')!.removeAttribute('required');
    }
    if (native && container.dataset.localCredentials === 'true') {
      root.querySelector('small')!.textContent = '本地开发 · 密钥由 scripts/bench/local-dev/.env.local 管理。可使用本次启动的模型委托。';
      form.querySelector<HTMLInputElement>('input[type=password]')!.disabled = true;
    } else if (native) {
      const forget = element('forget');
      forget.hidden = false;
      forget.onclick = async event => {
        if (!event.isTrusted) return;
        generation++;
        host.revoke();
        const [url, model, key] = form.querySelectorAll('input');
        key.value = '';
        try {
          await forgetNativeModel({ baseUrl: url.value, model: model.value,
            protocol: form.querySelector('select')!.value === 'openai' ? 'openai' : 'anthropic' });
          status('已删除保存的模型凭据');
        } catch { status('未删除凭据，请核实连接信息或取消操作'); }
      };
    }
    form.onsubmit = event => event.preventDefault();
    form.querySelector<HTMLButtonElement>('button[type=submit]')!.onclick = async event => {
      event.preventDefault();
      if (!event.isTrusted || lifetime.signal.aborted || !form.reportValidity()) return;
      const attempt = ++generation;
      const [url, model, key] = form.querySelectorAll('input');
      try {
        host.revoke();
        host.ensureWritable();
        const config: SeedModelConfig = {
          protocol: form.querySelector('select')!.value === 'openai' ? 'openai' : 'anthropic',
          baseUrl: url.value, model: model.value,
        };
        if (native) {
          const request = authorizeNativeModel(config, key.value);
          key.value = '';
          const transport = await request;
          if (disposed || attempt !== generation) { transport.revoke(); return; }
          host.authorizeDesktop(config, transport);
        } else host.authorizeBrowser(config, key.value);
        refresh();
      } catch { status('连接配置无效，请检查服务地址、模型和密钥'); }
      finally { key.value = ''; }
    };
    const resume = element('resume') as HTMLButtonElement;
    let reviewing = false;
    resume.onclick = async event => {
      if (!event.isTrusted || reviewing || lifetime.signal.aborted) return;
      const attempt = generation;
      const current = () => !disposed && attempt === generation && !lifetime.signal.aborted;
      reviewing = true;
      resume.disabled = true;
      status('正在核对规格并等待本轮结果，请勿重复提交。');
      try {
        const file = (element('plan') as HTMLInputElement).files?.[0];
        if (!file || file.size > 65536) throw new Error('请选择不超过 64 KiB 的验收规格文件');
        const text = await file.text();
        if (!current()) return;
        const result = await host.resume(text);
        if (current()) status(result);
      } catch (error) { if (current()) status(String(error)); }
      finally {
        reviewing = false;
        // A cached page can finish reading while hidden. Only a disposed
        // or invalidated host must keep the control permanently disabled.
        if (!disposed && shutdown) resume.disabled = false;
      }
    };
    element('pause').onclick = () => {
      host.pause(!host.inspect().paused);
      element('pause').textContent = host.inspect().paused ? '继续运行' : '暂停 Agent';
      refresh();
    };
    element('recover').onclick = async () => {
      generation++;
      const result = await host.restoreAgent();
      refresh();
      if (!result.ok) status(result.error);
    };
    element('revoke').onclick = () => { generation++; host.revoke(); refresh(); };
    const exportAgent = element('export-agent') as HTMLButtonElement;
    exportAgent.disabled = false;
    exportAgent.onclick = async event => {
      if (!event.isTrusted || disposed) return;
      try {
        const data = await host.generationEvidence();
        if (disposed) return;
        const link = block.ownerDocument.createElement('a');
        link.download = 'tano-agent-generations.json';
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
        try { link.click(); }
        finally { setTimeout(() => URL.revokeObjectURL(link.href), 30_000); }
        // A successful retry supersedes the previous export error.
        if (!disposed) refresh();
      } catch { status('无法导出，请检查档案和连续两代自举回执是否完整'); }
    };
    element('verify').onclick = async event => {
      if (!event.isTrusted) return;
      try { status('模型工具续轮通过 · agent.suite ' + await host.exclusiveCurrent(() => host.checkConnection())); }
      catch (error) {
        // Browser fetch intentionally hides whether a network failure was a
        // denied preflight. Never infer authentication, delivery or billing.
        if (!native && error instanceof SeedModelError && error.code === 'transport') {
          status('验证未通过 · 浏览器连接失败，请核对地址、网络和服务商跨域设置。请求用量待核实，未自动重试。');
        } else status('验证未通过 · ' + String(error));
      }
    };
    if (review) {
      const { id, digest, operation } = review;
      if (operation === 'toggle') {
        if (await host.toggle(id, digest)) { dispose(); location.reload(); }
      } else {
        const target = host.inspect().modules.find(m => m.id === id);
        if (!target || target.digest !== digest) throw new Error('所选模块未启用或版本已变更');
        if (operation === 'rollback') {
          const result = await host.rollback(id);
          refresh();
          if (!result.ok) status(result.error);
        }
      }
    }
  }
  void start().catch(error => status('启动失败，可恢复初始组合。' + String(error)));
  return dispose;
}
