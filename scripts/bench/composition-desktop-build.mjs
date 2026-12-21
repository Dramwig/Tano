// SPDX-License-Identifier: Apache-2.0
// Vite production assets for the Windows matrix. Never use these assets for distribution.
import { expandedProbe } from './composition/expanded-probe.mjs';
import { resolve } from 'node:path';
import { build } from 'vite';
import assert from 'node:assert/strict';

process.env.VITE_TANO_CHANNEL = 'dev';
const plain = process.argv.includes('--plain');
const revision = process.argv.find(arg => arg.startsWith('--revision='))?.slice('--revision='.length);
if (revision) assert.match(revision, /^[a-z0-9-]{1,32}$/);
await build({
  root: 'apps/client',
  build: { outDir: resolve('artifacts/adr5-c6', (plain ? 'plain' : 'desktop') + (revision ? '-' + revision : '')
    + (process.argv.includes('--actions') ? '-actions' : '')) },
  plugins: plain ? [] : [{
    name: 'desktop-read-only-inspection', enforce: 'pre',
    transform(code, id) {
      if (revision === 'retention' && id.endsWith('/packages/distro-docs/src/composables/use-workbench-settings.ts')) {
        const line = 'const unregisterSettingsService = activePinia';
        assert.ok(code.includes(line));
        return code.replace(line, `
          window.__readAfterRefresh = () => {
            const fields = window.__settingFields().filter(f => f.key.startsWith('plugin.'));
            store.installedPlugins = [...store.installedPlugins];
            return fields.map(f => ({key:f.key, value:settingsService.get(f.key)}));
          };
        ` + line);
      }
      if (revision === 'retention' && id.endsWith('/packages/workbench/src/shell/contributions/registry.ts')) {
        const line = 'registries.set(pinia, registry);';
        assert.ok(code.includes(line));
        return code.replace(line, line + `
          window.__settingFields = () => registry.entries('settings').filter(field =>
            ['typeset','kanban','zotero-citations','periodic-notes','daily-report'].some(id =>
              field.key.startsWith('plugin.' + id + '.')));
        `);
      }
      if (process.argv.includes('--mail-loss') && id.endsWith('/mail/distro/MailPane.vue')) {
        // Remount the whole mail view without holding references to its
        // editor, the store, or any part of the unsaved message.
        assert.ok(code.includes('<MailWorkspaceView />'));
        return code.replace('<script setup lang="ts">', `<script setup lang="ts">
          import { ref } from 'vue';
          const revision = ref(0);
          (window as any).__remountMail = () => { revision.value++; };`)
          .replace('<MailWorkspaceView />','<MailWorkspaceView :key="revision" />');
      }
      if (process.argv.includes('--git-loss') && id.endsWith('/git/store.ts')) {
        const wrapped = code.replace('pollTimer = setInterval(() => {', `
          const stats={ticks:0,cleared:false};
          (window.__gitPolls ??= []).push(stats);
          pollTimer = setInterval(() => {
            stats.ticks++;`)
          .replace('clearInterval(pollTimer);', `clearInterval(pollTimer);
            window.__gitPolls.at(-1).cleared=true;`);
        assert.ok(wrapped.includes('stats.ticks++') && wrapped.includes('cleared=true'));
        return wrapped;
      }
      if (process.argv.includes('--expire-plans') && /\/plans\/(state\/store|sync\/store|distro\/contribution)\.ts$/.test(id)) {
        const label = id.split('/plans/').pop();
        const observed = code.replace('setInterval(() => {', 'observedInterval(() => {')
          .replace(/clearInterval\((reminderTimer|timer)\)/, 'observedClear($1)');
        assert.ok(observed.includes('observedInterval') && observed.includes('observedClear'));
        return observed + `
          function observedInterval(run,ms) {
            const clocks = (window.__planClocks ??= []);
            const row = {source:${JSON.stringify(label)},ms,ticks:0,cleared:false};
            const handle = window.setInterval(()=>{row.ticks++;run()},ms);
            clocks.push({...row,handle,get ticks(){return row.ticks}});
            return handle;
          }
          function observedClear(handle) {
            window.clearInterval(handle);
            window.__planClocks.find(t=>t.handle===handle).cleared=true;
          }`;
      }
      if (['surface90','surface119'].includes(revision) && id.endsWith('/packages/workbench/src/composition/profiles.ts')) {
        assert.ok(code.includes('try { await host.restore(previous); }'));
        return code.replace('try { await host.restore(previous); }',
          'window.__profileFailure = String(error); try { await host.restore(previous); }')
          .replace('await host.restore(previous);\n        return outcome;',
            'window.__profileFailure = outcome; await host.restore(previous);\n        return outcome;');
      }
      if (['surface90','surface119'].includes(revision) && (id.endsWith('/packages/workbench/src/runtime.ts') ||
          id.endsWith('/packages/workbench/src/shell/contributions/registry.ts'))) {
        if (id.endsWith('/packages/workbench/src/shell/contributions/registry.ts')) {
          const line = 'registries.set(pinia, registry);';
          assert.ok(code.includes(line));
          const launcher=process.argv.includes('--gateway-loss')
            ? "window.__gatewayLauncher = () => registry.get('commands','models.gateway.manage')?.run;"
            : process.argv.includes('--models-command')
              ? "window.__modelLauncher = key => registry.get('commands',key)?.run;"
              : '';
          const toolProbe = process.argv.includes('--actions') ? `
            {
              const old = new Map();
              window.__retainTools = () => {
                for (const tool of registry.entries('agentTools')) old.set(tool.id, tool);
                return [...old.keys()].sort();
              };
              window.__verifyTools = async (ids, restored) => {
                const input = new Proxy({}, {get() { throw Error('Old tool read its input'); }});
                const rejected = [];
                for (const id of ids) {
                  const tool = old.get(id);
                  const current = registry.get('agentTools', id);
                  if (!tool || current === tool || !!current !== restored) throw Error('Invalid tool generation ' + id);
                  try {
                    if (id === 'execution') {
                      await tool.executeTool('exec.backends', {}, {
                        workspaceId:'fixture', runId:'fixture', readOnly:true, signal:new AbortController().signal,
                      });
                    } else {
                      await tool.execute(input);
                    }
                    throw Error('Retired tool still active: ' + id);
                  } catch (err) {
                    if (err?.message !== '命令已不可用') throw err;
                    rejected.push(id);
                  }
                  if (restored && (id === 'terminal.list' || id === 'browser.list')) {
                    const result = await current.execute({});
                    const list = result.sessions ?? result.tabs;
                    if (!Array.isArray(list) || list.length) throw Error('Unexpected live sessions');
                  }
                }
                return rejected;
              };
            }
          ` : '';
          return code.replace(line, line + 'window.__activeMembers = registry.snapshotMembers;' + launcher + toolProbe)
            .replace('entries, activePoints, get, service,', `
              snapshotMembers: () => Object.fromEntries(groups.value.map(group => [group.id,
                Object.fromEntries(Object.entries(group.contributions).map(([point, items]) =>
                  [point, items.map(contributionItemId).sort()]))])),
              entries, activePoints, get, service,`);
        }
        if (!id.endsWith('/packages/workbench/src/runtime.ts')) return;
        const line = 'uiTreeHosts.set(pinia, host);';
        assert.ok(code.includes(line));
        return code.replace(
          line,
          line +
            `

        ${expandedProbe}
        window.__readShell = async (all = false) => {
          const result = await uiTreeHosts.get(pinia)!.inspect({format:'json',depth:8});
          const ids = [];
          function visit(node) {
            if (!node) return;
            if (all) ids.push([node.id, ...(node.actions ?? []).map(item => item.name).sort()]);
            else if (node.id.startsWith('sidebar:')) ids.push(node.id);
            for (const child of node.children ?? []) visit(child);
          }
          visit(result.root);
          return {revision:result.revision,ids,
            calendar:!!result.root?.actions?.some(action=>action.name==='open_calendar')};
        };`,
        );
      }
      if (process.argv.includes('--withdrawal') && id.endsWith('/packages/workbench/src/platform/native-bridge.ts')) {
        const checked = code.replace("({ token }) => nativeInvoke<void>('host_release_activation', { token }),", `async ({ token }) => {
          await nativeInvoke<void>('host_release_activation', { token });
          // This closure only retries an already retired lease in the isolated build.
          const probe = async () => nativeInvoke('host_renew_activation', { token }).then(() => 'unexpected-renewal',
            error => isNativeCapabilityAbsentError(error) ? 'absent' : 'unexpected-error');
          ((window as any).__retiredProbe ??= {})[moduleId] = probe;
          const reply = await probe();
          ((window as any).__releaseResults ??= []).push([moduleId, reply]);
          if (moduleId === 'tano.browser' || moduleId === 'tano.terminal') {
            const command = moduleId === 'tano.browser' ? 'browser_list' : 'terminal_list';
            const denied = await nativeInvoke(command, {}, {headers:{'x-tano-activation':token}})
              .then(() => false, error => isNativeCapabilityAbsentError(error));
            ((window as any).__retiredCommands ??= []).push([command, denied]);
          }
        },`);
        assert.notEqual(checked, code);
        if (revision === 'surface119' && process.argv.includes('--restore')) {
          const monitored = checked.replace('return { ready, invoke, release };', `
            const probes = ((window as any).__generationChecks ??= {});
            const previous = probes[moduleId];
            const command = moduleId === 'tano.browser' ? 'browser_list' :
              moduleId === 'tano.terminal' ? 'terminal_list' : undefined;
            const list = async () => command ? (await invoke<unknown[]>(command)).length : null;
            probes[moduleId] = async (phase: string) => {
              const lease = await claim;
              if (phase === 'retired') {
                if (!closed) throw Error('Old instance still live');
                if (command) {
                  const refused = await nativeInvoke(command, {}, {headers:{'x-tano-activation':lease.token}})
                    .then(() => false, e => isNativeCapabilityAbsentError(e));
                  if (!refused) throw Error('Old IPC accepted');
                }
                return lease.generation;
              }
              if (closed) throw Error('Fresh instance closed');
              const next = await nativeInvoke<NativeLease>('host_renew_activation', {token:lease.token});
              if (next.token !== lease.token || next.scope !== lease.scope ||
                next.generation !== lease.generation) throw Error('Renewal mismatch');
              return {generation:lease.generation, prior:previous ? await previous('retired') : null,
                sessions:await list()};
            };
            return { ready, invoke, release };`);
          assert.notEqual(monitored,checked);
          const target = process.argv.includes('--git-loss') ? 'tano.git'
            : process.argv.includes('--mail-loss') ? 'tano.mail'
            : process.argv.includes('--gateway-loss') ? 'tano.model-gateway' : null;
          if (target) {
            // One isolated, empty-account fixture. Revoke in Rust and wait
            // for the normal renewal failure path. Never return the token.
            const observed=monitored.replace("const previous = probes[moduleId];", `
              if (moduleId==='${target}') window.__releaseFixture = async () => {
                const {token}=await claim;
                await nativeInvoke<void>('host_release_activation',{token});
                return nativeInvoke('host_renew_activation',{token})
                  .then(()=>false,e=>isNativeCapabilityAbsentError(e));
              };
              const previous = probes[moduleId];`)
              .replace('Math.min(60_000, Math.max(1, lease.ttlMs / 3))',
                `moduleId==='${target}' ? 3000 : Math.min(60_000, Math.max(1, lease.ttlMs / 3))`);
            assert.ok(observed.includes('__releaseFixture') && observed.includes('? 3000'));
            return observed;
          }
          if (!process.argv.includes('--expire-plans')) return monitored;
          // Delay only the first plan renewal. The host clock, TTL, IPC and
          // cancellation code run normally. No token leaves this closure.
          const delayed = monitored.replace(
            'Math.min(60_000, Math.max(1, lease.ttlMs / 3))',
            `moduleId === 'tano.plans' && !window.__planDelay
              ? (window.__planDelay={start:performance.now(),ttl:lease.ttlMs,generation:lease.generation},lease.ttlMs+10000)
              : Math.min(60_000, Math.max(1, lease.ttlMs / 3))`)
            .replace("nativeInvoke<NativeLease>('host_renew_activation', { token: lease.token })",
              `nativeInvoke<NativeLease>('host_renew_activation', { token: lease.token }).catch(error => {
                if (moduleId === 'tano.plans') window.__expiredRenewal = {
                  elapsed: Math.round(performance.now()-window.__planDelay.start),
                  absent: isNativeCapabilityAbsentError(error)
                };
                throw error;
              })`)
            .replace("await nativeInvoke<void>('host_release_activation', { token });",
              `try {
                await nativeInvoke<void>('host_release_activation', { token });
                if (moduleId === 'tano.plans') window.__expiredRelease='success';
              } catch (error) {
                if (moduleId === 'tano.plans') window.__expiredRelease=isNativeCapabilityAbsentError(error)?'absent':'error';
                throw error;
              }`)
            .replace('if (phase === \'retired\') {', `if (phase === 'expired') {
                if (!closed || moduleId !== 'tano.plans') throw Error('Not a retired plan lease');
                const renew = await nativeInvoke('host_renew_activation',{token:lease.token})
                  .then(()=>false,e=>isNativeCapabilityAbsentError(e));
                const ipc = await nativeInvoke('personal_plans_list',{}, {headers:{'x-tano-activation':lease.token}})
                  .then(()=>false,e=>isNativeCapabilityAbsentError(e));
                return {renew,ipc,generation:lease.generation};
              }
              if (phase === 'retired') {`);
          assert.ok(delayed.includes('__expiredRenewal') && delayed.includes('__expiredRelease') && delayed.includes('window.__planDelay') && delayed.includes('personal_plans_list'));
          return delayed;
        }
        if (revision !== 'resources-holder' || !process.argv.includes('--last-holder')) return checked;
        // Disposable fixture only. No token, command name or arguments are exposed.
        const fixture = checked.replace('return { ready, invoke, release };', `
          if (moduleId === 'tano.browser' || moduleId === 'tano.terminal') {
            const probes = ((window as any).__lastHolder ??= {});
            const command = moduleId === 'tano.browser' ? 'browser_list' : 'terminal_list';
            probes[moduleId] = async () => {
              const sessions = await invoke<unknown[]>(command);
              if (sessions.length !== 1) throw new Error('Missing live session');
              await release();
              return sessions.length;
            };
          }
          return { ready, invoke, release };`);
        assert.notEqual(fixture, checked);
        return fixture;
      }
      if (!id.endsWith('/apps/client/src/start.ts')) return;
      if (process.argv.includes('--withdrawal')) {
        code = "import {useWorkbenchContributions} from '@tano.page/workbench/shell/contributions/registry';\n" +
          code.replace('list: booted.listModules,', `list: booted.listModules,
            points: (id: string) => useWorkbenchContributions().activePoints(id),`);
      }
      const inspected = code.replace('if (import.meta.env.DEV) {', '{')
        .replace('load: booted.loadModule,', '').replace('unload: booted.unloadModule,', '');
      assert.match(inspected, /list: booted\.listModules/);
      assert.doesNotMatch(inspected, /booted\.(?:loadModule|unloadModule)/);
      if (revision === 'a3') {
        assert.match(inspected,/if \(booted\.recovered\) return;/);
        return inspected.replace('if (booted.recovered) return;',
          'if (booted.recovered) return; window.__A3_SESSION__ = device?.composition.session;');
      }
      if (revision === 'a7') {
        // Disposable test build only. Expose fixed checks, never a generic
        // adapter or arbitrary caller-controlled paths to the webview.
        assert.match(inspected, /list: booted\.listModules/);
        return inspected.replace('list: booted.listModules,', `list: booted.listModules,
          async verifyFixture() {
            const adapter = device!.storage.adapter;
            const base = await adapter.read('notes.md');
            const stale = await adapter.write('notes.md', 'unexpected write', '0'.repeat(64));
            let refused = false;
            try { await adapter.read('junction/outside.md'); }
            catch { refused = true; }
            return { refused, status: stale.status, hash: base.hash, content: base.content,
              disk: stale.status === 'conflict' ? stale.snapshot.content : null };
          },`);
      }
      return inspected;
    },
  }],
});
