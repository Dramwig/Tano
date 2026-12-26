// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DISTRO_MANIFEST_VERSION,
  tanoBaseDistroManifest,
  tanoFactoryModuleLoaders,
  tanoMinimalDistroManifest,
  tanoWorkbenchDistroManifest,
  validateDistroManifest,
  type DistroManifest,
} from './distro-manifest';

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '__fixtures__/w35-distro-baseline.json',
);

export function serializeDistroBaseline(manifest: DistroManifest) {
  return {
    manifestVersion: manifest.manifestVersion,
    id: manifest.id,
    name: manifest.name,
    shell: [...manifest.shell],
    modules: manifest.modules.map((entry) => ({
      id: entry.id,
      ...(entry.groupId !== undefined ? { groupId: entry.groupId } : {}),
      ...(entry.name !== undefined ? { name: entry.name } : {}),
      origin: entry.origin ?? 'factory',
      domain: entry.domain ?? 'trusted',
      ...(entry.order !== undefined ? { order: entry.order } : {}),
      ...(entry.optional !== undefined ? { optional: entry.optional } : {}),
      ...(entry.enabledByDefault !== undefined ? { enabledByDefault: entry.enabledByDefault } : {}),
      ...(entry.platforms !== undefined ? { platforms: [...entry.platforms] } : {}),
      ...(entry.feature !== undefined ? { feature: entry.feature } : {}),
      ...(entry.localWorkspaceOnly !== undefined ? { localWorkspaceOnly: entry.localWorkspaceOnly } : {}),
      requires: [...(entry.requires ?? [])],
      provides: [...(entry.provides ?? [])],
      ...(entry.sandboxLoader
        ? {
            sandboxLoader: {
              format: entry.sandboxLoader.format,
              expectedDigest: entry.sandboxLoader.expectedDigest,
              ...(entry.sandboxLoader.system !== undefined ? { system: entry.sandboxLoader.system } : {}),
              hasPluginManifest: Boolean(entry.sandboxLoader.pluginManifest),
            },
          }
        : {}),
    })),
  };
}

export function buildW35DistroBaselineSnapshot() {
  return {
    schema: 'w35-distro-baseline.v1',
    loaderIds: Object.keys(tanoFactoryModuleLoaders),
    manifests: {
      workbench: serializeDistroBaseline(tanoWorkbenchDistroManifest),
      minimal: serializeDistroBaseline(tanoMinimalDistroManifest),
      base: serializeDistroBaseline(tanoBaseDistroManifest),
    },
  };
}

describe('W35-01 pre-migration distro manifest baseline', () => {
  it('matches the frozen pre-D11 workbench, minimal, and base distro manifests', () => {
    const actual = buildW35DistroBaselineSnapshot();
    if (process.env.UPDATE_W35_BASELINE === '1') {
      mkdirSync(dirname(fixturePath), { recursive: true });
      writeFileSync(fixturePath, `${JSON.stringify(actual, null, 2)}\n`, 'utf8');
    }
    const expected = JSON.parse(readFileSync(fixturePath, 'utf8'));
    // ADR 0005 D5 moves the desktop bridge out of the assistant. Keep checking
    // the historical order, full descriptor and absence from the smaller distros.
    const workbench = expected.manifests.workbench.modules;
    expected.loaderIds.splice(expected.loaderIds.indexOf('tano.assistant') + 1, 0, 'tano.agent-gateway');
    workbench.splice(workbench.findIndex(({ id }: { id: string }) => id === 'tano.assistant') + 1, 0, {
      id: 'tano.agent-gateway', groupId: 'agent-gateway', name: '外部 Agent 网关',
      origin: 'factory', domain: 'trusted', order: 52, enabledByDefault: true,
      platforms: ['desktop'],
      requires: ['workbench.agent-tools', { name: 'workspace.session', optional: true }],
      provides: ['agent.gateway'],
    });
    const insert = (before: string, entries: { id: string; [key: string]: unknown }[]) => {
      const pos = workbench.findIndex((m: { id: string }) => m.id === before);
      workbench.splice(pos, 0, ...entries.map(m => ({
        origin: 'factory', domain: 'trusted', enabledByDefault: true, ...m,
      })));
      expected.loaderIds.splice(expected.loaderIds.indexOf(before), 0,
        ...entries.filter(m => !m.sandboxLoader).map(m => m.id));
    };
    // Append the two gated desktop modules explicitly, preserving the frozen
    // fixture and verifying their order, platform, capabilities and loaders.
    insert('tano.execution', [
      { id: 'tano.terminal', groupId: 'terminal', name: '集成终端', order: 111, platforms: ['desktop'],
        feature: 'terminalTabs', provides: ['terminal.sessions'],
        requires: ['workbench.resources', 'workbench.views', 'workbench.factory.commands', 'workbench.agent-tools',
          { name: 'workspace.session', optional: true }] },
      { id: 'tano.browser', groupId: 'browser', name: '内置浏览器', order: 112, platforms: ['desktop'],
        feature: 'browserTabs', provides: ['browser.tabs'],
        requires: ['workbench.resources', 'workbench.views', 'workbench.factory.commands', 'workbench.agent-tools'] },
    ]);
    insert('tano.assistant', [
      { id: 'tano.models', groupId: 'models', name: '模型连接', order: 45,
        requires: ['workbench.factory.commands'], provides: ['models.providers', 'models.completion'] },
      { id: 'tano.models-provider', name: '兼容模型目录', order: 45, domain: 'sandboxed',
        enabledByDefault: false, platforms: ['desktop'], requires: [], provides: ['models.provider'],
        sandboxLoader: { format: 'kernel-sandbox', hasPluginManifest: false,
          expectedDigest: 'fb0bfc42b8b9bedde5fbdb0db2617bfdc976165f8d7ffe18c8aed057128baeef' } },
      { id: 'tano.models-extensions', groupId: 'models-extensions', name: '模型服务商', order: 46,
        requires: ['models.providers', { name: 'models.provider', optional: true }], provides: ['models.catalog'] },
      { id: 'tano.session', groupId: 'session', name: '对话会话', order: 47,
        requires: [{ name: 'models.completion', optional: true }, { name: 'agent.harness', optional: true }],
        provides: ['assistant.session', 'assistant.conversation'] },
      { id: 'tano.agent-harness', groupId: 'agent-harness', name: 'Agent 运行环境', order: 48,
        requires: ['models.completion', 'workbench.factory.commands', { name: 'models.gateway', optional: true }, 'workbench.agent-tools', { name: 'execution.runtime', optional: true }, { name: 'attachments.text', optional: true }],
        provides: ['agent.inbox', 'agent.tasks'] },
    ]);
    const providers = [
      ['google', 'Google 日历', 'b3be781219779ca79cdadb5805252396204e92f61cc869cd359d14f89f689786'],
      ['google-tasks', 'Google Tasks', '5c9b3a8bbe0c1e48b212e41d3cb5d955e84f977199648e39aafe90c31290b66a'],
      ['outlook', 'Outlook 日历', 'c6ceba4a2e4b3596f52ba747856889687e491b3560ebad352fae15ca938c7ae5'],
      ['microsoft', 'Microsoft To Do', '087f65e018cc682f77cedf3de86ba94264ae0b04d72c8040fcc43bbd2db8e2a7'],
      ['caldav', 'CalDAV、飞书与 iCloud', 'f3250e3e6ea1c130b339ca915c829209f10fcb1b9e1d99bd8085ca81327a9bf5'],
      ['ics', 'ICS 与 WebCal', '25c609e892a9419210643c38e429927afa97af701cfb4d45220433e337d7537c'],
      ['ticktick', '滴答清单与 TickTick', '474ec3e200210f552ca92cf86e05543c243ca1527c9087a2e883a060c7120272'],
      ['todoist', 'Todoist', '8371688fd653a3fbe0fa444bfb4107dc0823eb5c375867d04b5424ea0285e041'],
    ] as const;
    insert('tano.plans', providers.map(([key, name, expectedDigest]) => ({
      id: 'tano.plans-provider-' + key, name: name + ' 同步策略', domain: 'sandboxed', order: 19,
      enabledByDefault: false, platforms: ['desktop'], requires: [], provides: ['plans.provider.' + key],
      sandboxLoader: { format: 'kernel-sandbox', hasPluginManifest: false, expectedDigest },
    })));
    insert('tano.templates', [
      { id: 'tano.model-gateway', groupId: 'model-gateway', name: '本地模型网关', order: 53,
        enabledByDefault: false, platforms: ['desktop'], feature: 'modelGateway',
        requires: ['models.providers', 'models.completion', 'workbench.factory.commands'],
        provides: ['models.gateway', 'models.gateway.admin'] },
      { id: 'tano.model-gateway-panel', name: '模型网关面板', order: 54, domain: 'sandboxed',
        enabledByDefault: false, platforms: ['desktop'], feature: 'modelGateway',
        requires: [{ name: 'workbench.views', optional: true }, { name: 'models.gateway.admin', optional: true }],
        provides: [], sandboxLoader: { format: 'kernel-sandbox', hasPluginManifest: false,
          expectedDigest: '1c0fb0fb9f5d8145d0558ea3fef1e7c3f642bf3e973aa7868e81b49d7cfa7841' } },
    ]);
    workbench.splice(workbench.findIndex((entry: { id: string }) => entry.id === 'tano.mail'), 0, {
      id: 'tano.mail-rules', name: '邮箱规则', origin: 'factory', domain: 'sandboxed', order: 29,
      enabledByDefault: true, platforms: ['desktop'], requires: [], provides: ['mail.rule'],
      sandboxLoader: { format: 'kernel-sandbox', hasPluginManifest: false,
        expectedDigest: '4e17643736aeaf8e0cbfd75b019ee3d494a6b121298c9e1fde47265e7e42b41b' },
    });
    // Preserve the historical fixture and account explicitly for W35-19's new blocking edges
    // and graduated stable feature flags removed after their retention cycle.
    const graduatedFeatures = new Set([
      'desktopMailClient',
      'sshRemoteWorkspace',
      'desktopGitSync',
      'workbenchUiTree',
      'editorInputRules',
    ]);
    const workspaceDependencies: Record<string, string> = {
      'tano.editor.markdown': 'workspace.buffers',
      'tano.graph': 'workspace.file-navigation',
      'tano.templates': 'workspace.file-navigation',
      'tano.data-tables': 'workspace.file-handlers',
      'tano.attachments': 'workspace.file-handlers',
      'tano.objects': 'workspace.session',
      'tano.git': 'workspace.session',
      'tano.suggestions': 'workspace.buffers',
      'tano.import': 'workspace.file-navigation',
    };
    for (const manifestSnapshot of Object.values(expected.manifests) as { modules: { id: string; feature?: string; requires: string[] }[] }[]) {
      for (const entry of manifestSnapshot.modules) {
        if (entry.feature && graduatedFeatures.has(entry.feature)) delete entry.feature;
      }
    }
    // C8 moved the whole folder view policy into an approved sandbox seed.
    expected.loaderIds = expected.loaderIds.filter((id: string) => id !== 'tano.folder-home');
    for (const entry of expected.manifests.workbench.modules) {
      if (entry.id === 'tano.workspace') entry.requires.push('workbench.factory.file-handlers',
        { name: 'workbench.collections', optional: true }, { name: 'collection.directory', optional: true });
      if (entry.id === 'tano.folder-home') {
        entry.domain = 'sandboxed';
        entry.requires = [{ name: 'workbench.collections', optional: true }];
        entry.provides = ['collection.directory'];
        entry.sandboxLoader = {
          format: 'kernel-sandbox', hasPluginManifest: false,
          expectedDigest: '7e272296e914c46596c5a3e97f0263dab3117238686706d376b40ab2c7ce32df',
        };
      }
      if (entry.id === 'tano.attachments') entry.provides.push('attachments.text');
      if (entry.id === 'tano.suggestions') entry.provides.push('suggestions.publish');
      if (['tano.plans', 'tano.plugins'].includes(entry.id)) entry.requires.push({ name: 'objects.store', optional: true });
      if (entry.id === 'tano.plans') {
        entry.provides.push('plans.calendar');
        for (const [key] of providers) entry.requires.push({ name: 'plans.provider.' + key, optional: true });
      }
      if (entry.id === 'tano.mail') entry.requires.push('workbench.buffers', { name: 'plans.calendar', optional: true }, { name: 'mail.rule', optional: true });
      if (entry.id === 'tano.data-tables') entry.requires.push('workbench.factory.regions');
      if (entry.id === 'tano.assistant') {
        entry.provides = [];
        for (const name of ['ssh.hosts', 'assistant.session', 'assistant.conversation', 'agent.inbox', 'agent.tasks', 'models.catalog', 'models.providers', 'models.completion', 'attachments.text', 'suggestions.publish']) {
          entry.requires.push({ name, optional: true });
        }
      }
      if (entry.id === 'kanban') entry.sandboxLoader.expectedDigest = '26d662b02bc521578168402dc564aad4ae5ff0d4a13736c50ee141fe4d921276';
      if (entry.id === 'task-insights') entry.sandboxLoader.expectedDigest = '34008e6eab7fa2d96054a59aab46503f57b9bac0634fa5472c4a3335ebb3a03b';
      if (entry.id === 'agent.chat') {
        // ADR 0005 D1: both cross-domain capabilities are optional in the factory image.
        entry.requires = entry.requires.map((name: string) => ({ name, optional: true }));
        entry.sandboxLoader.expectedDigest = 'c8ef5c4743384649ae0ce15274601bec88397d14940b81bc0320cd5b46bfd167';
      }
      const dependency = workspaceDependencies[entry.id];
      if (dependency && !entry.requires.includes(dependency)) entry.requires.unshift(dependency);
    }
    // ADR 0007 S1: migrate factory module requirements from positional contribution points
    // to intent-based capabilities and shell-private optional regions.
    const intentMap: Record<string, string | { name: string; optional: true } | null> = {
      'workbench.factory.tab-views': 'workbench.views',
      'workbench.factory.sidebar-items': 'workbench.navigation',
      'workbench.factory.header-items': 'workbench.navigation',
      'workbench.factory.topbar-items': 'workbench.status',
      'workbench.view-toolbar': null,
      'workbench.factory.regions': { name: 'shell.workbench.regions', optional: true },
    };
    for (const manifestSnapshot of Object.values(expected.manifests) as { modules: { requires: (string | { name: string; optional?: boolean })[] }[] }[]) {
      for (const entry of manifestSnapshot.modules) {
        const seen = new Set<string>();
        const mapped: (string | { name: string; optional?: boolean })[] = [];
        for (const req of entry.requires) {
          const replacement = typeof req === 'string' && Object.hasOwn(intentMap, req) ? intentMap[req] : req;
          if (replacement === null) continue;
          const key = typeof replacement === 'string' ? replacement : replacement.name;
          if (seen.has(key)) continue;
          seen.add(key);
          mapped.push(replacement);
        }
        entry.requires = mapped;
      }
    }
    // ADR 0007 P1: 0.x top-bar items were split by meaning. Pane-scoped
    // controls became view status or view actions; only global status
    // (git, ssh) keeps `workbench.status`.
    const statusSplit: Record<string, readonly string[]> = {
      'tano.workspace': ['workbench.view-status'],
      'tano.plans': ['workbench.view-status', 'workbench.view-actions'],
      'tano.graph': ['workbench.view-actions'],
      'tano.data-tables': ['workbench.view-actions'],
      'tano.suggestions': ['workbench.view-actions'],
    };
    for (const manifestSnapshot of Object.values(expected.manifests) as { modules: { id: string; requires: (string | { name: string; optional?: boolean })[] }[] }[]) {
      for (const entry of manifestSnapshot.modules) {
        const split = statusSplit[entry.id];
        const index = split ? entry.requires.indexOf('workbench.status') : -1;
        if (index < 0) continue;
        const replacement = split!.filter(name => !entry.requires.includes(name));
        entry.requires.splice(index, 1, ...replacement);
      }
    }
    expect(actual).toEqual(expected);
  });

  it('rejects duplicate capability providers and blocking cycles in validateDistroManifest (W35-02)', () => {
    expect(() =>
      validateDistroManifest({
        manifestVersion: DISTRO_MANIFEST_VERSION,
        id: 'test.dup',
        name: 'Dup',
        version: '1.0.0',
        shell: ['tano.workbench'],
        modules: [
          { id: 'mod.a', provides: ['test.cap'] },
          { id: 'mod.b', provides: ['test.cap'] },
        ],
      }),
    ).toThrow(/Duplicate capability provider.*test\.cap.*mod\.a, mod\.b/);

    expect(() =>
      validateDistroManifest({
        manifestVersion: DISTRO_MANIFEST_VERSION,
        id: 'test.cycle',
        name: 'Cycle',
        version: '1.0.0',
        shell: ['tano.workbench'],
        modules: [
          { id: 'mod.a', provides: ['cap.a'], requires: ['cap.b'] },
          { id: 'mod.b', provides: ['cap.b'], requires: ['cap.a'] },
        ],
      }),
    ).toThrow(/Blocking dependency cycle.*mod\.a --\(cap\.b\)--> mod\.b --\(cap\.a\)--> mod\.a/);
  });
});
