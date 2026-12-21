// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { ref } from 'vue';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { DemoAdapter } from '@tano.page/workspace/adapter';
import { createWorkbenchContributionRegistry, WORKBENCH_API_VERSION } from '@tano.page/workbench/distro';
import { createAssistantFixture } from '@tano.page/distro-docs/distro/testing';
import { browserAgentInbox, demoAssistantTransport, nativeAssistantTransport } from '@tano.page/distro-docs/distro/runtime';
import { modelIcon, connectionBrandIcons } from '@tano.page/distro-docs/distro/icons';
import { createNativePluginConnections, createNativePluginServices } from '@tano.page/workbench/distro/plugin-host';
import { assistantContribution } from '../assistant/distro/contribution';
import { plansContribution } from '../plans/distro/contribution';
import { createWorkbenchServiceBridges } from '../shell/workbench/service-bridges';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';

function setup() {
  const adapter = new DemoAdapter({ files: { 'note.md': '# Hello' } });
  const assistant = { ...demoAssistantTransport(), transcribe: vi.fn(async () => '文字') };
  const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false, assistant });
  setActivePinia(pinia);
  const store = useWorkspaceStore(pinia);
  const registry = createWorkbenchContributionRegistry();
  for (const definition of [plansContribution, assistantContribution]) {
    const contributions = definition.create({ store, pinia, native: false, mobile: false })!;
    registry.register({ id: definition.id, contributions });
  }
  return { registry, pinia, assistant };
}
let context: ReturnType<typeof setup>;
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('navigator', { locks: { request: (_: string, options: LockOptions | (() => unknown), callback?: () => unknown) => Promise.resolve((typeof options === 'function' ? options : callback!)()) } });
  context = setup();
});
afterEach(() => {
  disposePinia(context.pinia);
  vi.unstubAllGlobals();
});

it('uses source checks and persisted snapshots for personal completion', async () => {
  const plans = context.registry.service('plans')!;
  const record = await plans.createPersonal({
    type: 'event', name: '测试', archived: false, description: '', properties: { checkable: true },
  });
  expect(plans.canEdit(record)).toBe(true);
  const other = { ...record, source: { ...record.source!, id: 'other' } };
  expect(plans.canEdit(other)).toBe(false);
  await expect(plans.setCompleted(other, true)).rejects.toThrow();
  await plans.setCompleted(record, true);
  expect(plans.personal[0]!.object.properties.completed).toBe(true);
  expect(plans.personal[0]!.snapshot.hash).not.toBe(record.snapshot.hash);
  await plans.setCompleted(plans.personal[0]!, false);
  expect(plans.personal[0]!.object.properties.completed).toBe(false);
});

it('uses the existing assistant without starting shell controllers', async () => {
  const service = context.registry.service('assistant')!;
  const handle = service.assistant;
  const fixture = createAssistantFixture(context.pinia);
  await vi.waitFor(() => expect(handle.loading).toBe(false));
  fixture.setConnections([
    { id: 'api', name: '测试', endpoint: 'https://example.invalid', tools: false, hasKey: true, maxOutputTokens: 200 },
    { id: 'cloud', name: '托管助手', endpoint: 'https://cloud.invalid', tools: true, hasKey: true, maxOutputTokens: 200, platformProvider: true, managed: true },
  ]);
  await handle.selectConnection('cloud');
  expect(handle.connection?.platformProvider).toBe(true);
  expect(handle.connection?.managed).toBe(true);
  await handle.selectConnection('api');
  expect(handle.connectionId).toBe('api');
  expect(handle.connections[0]?.name).toBe('测试');
  expect(handle.connections[0]?.endpoint).toBe('https://example.invalid');
  expect(handle.connections[1]?.platformProvider).toBe(true);
  expect(handle.connections[1]?.managed).toBe(true);
  expect(handle.canTranscribeApi).toBe(true);
  const signal = new AbortController().signal;
  const request = { audioBase64: 'test', mimeType: 'audio/webm' };
  expect(await handle.transcribeAudio(request, signal)).toBe('文字');
  expect(context.assistant.transcribe).toHaveBeenCalledWith('api', request, signal);
  expect(service.openForDocument('a00001', '审阅')).toBe(true);
  expect(fixture.draft).toBe('审阅');
  fixture.setBusy(true);
  expect(service.openForDocument('b00002', '覆盖')).toBe(false);
  expect(fixture.draft).toBe('审阅');
});

it('exposes isolated host factories and presentation assets', () => {
  expect(WORKBENCH_API_VERSION).toMatch(/^0[.]/);
  expect(nativeAssistantTransport().transcribe).toBeTypeOf('function');
  expect(browserAgentInbox('test').compareExchange).toBeTypeOf('function');
  expect(modelIcon('gpt-4o')?.svg).toBeTruthy();
  expect(Object.keys(connectionBrandIcons).length).toBeGreaterThan(0);
  expect(createNativePluginConnections().list).toBeTypeOf('function');
  expect(createNativePluginServices()['git.status']).toBeTypeOf('function');
});

it('provides a safe noop butterfly handle before the assistant module registers', async () => {
  const emptyRegistry = createWorkbenchContributionRegistry();
  const store = useWorkspaceStore(context.pinia);
  const win = { id: 'main', label: 'main', window, document, overlays: document.body, native: undefined };
  const bridges = createWorkbenchServiceBridges({
    contributions: emptyRegistry,
    store,
    auxiliaryWindows: { entries: new Map(), open: vi.fn(), close: vi.fn(), closeAll: vi.fn() } as never,
    mainWindow: win,
    activeWindow: ref(win),
    menu: ref(false),
    native: false,
    mobile: false,
  });
  expect(() => bridges.butterfly.setReducedMotion(true)).not.toThrow();
  expect(() => bridges.butterfly.cancel()).not.toThrow();
  await expect(bridges.butterfly.returnHome()).resolves.toBeUndefined();
});
