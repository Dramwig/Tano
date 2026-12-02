// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchUiTreeHost } from '../registry';
import { installBenchControl } from './control';

afterEach(() => { vi.unstubAllEnvs(); document.body.innerHTML = ''; });

function fixture() {
  const execute = vi.fn();
  const provide = vi.fn(() => [{ id: 'tab:doc:heading', kind: 'heading', label: 'Domain heading' }]);
  const host = new WorkbenchUiTreeHost({
    supportsVisualFallback: true,
    buildRoot: () => ({ root: { id: 'workbench', kind: 'app', children: [{
      id: 'tab:doc', kind: 'document_tab', actions: [
        { name: 'split_right', description: 'Split', risk: 'reversible' },
        { name: 'close', description: 'Close dirty document', risk: 'confirm' },
      ],
    }] } }),
    executeAction: execute,
  });
  host.registerProvider({ id: 'domain', mountNodeId: 'tab:doc', provideChildren: provide });
  return { host, provide, execute };
}

describe('independent benchmark session controls', () => {
  it('rejects controls and installs no browser hook in normal builds', async () => {
    vi.stubEnv('VITE_AUTP_BENCH', '');
    const { host, execute } = fixture();
    expect(() => host.configureBench({ bypassConfirmationForBench: true })).toThrow('disabled');
    const dispose = installBenchControl(host);
    expect((window as unknown as Record<symbol, unknown>)[Symbol.for('autp-bench.control.v1')]).toBeUndefined();
    expect((await host.act({ nodeId: 'tab:doc', action: 'close' }, { access: 'write' })).code).toBe('confirmation_required');
    expect(execute).not.toHaveBeenCalled();
    dispose();
  });

  it('isolates tier changes and leaves access and MVCC enforcement enabled when confirmations are bypassed', async () => {
    vi.stubEnv('VITE_AUTP_BENCH', '1');
    const { host, provide, execute } = fixture();
    const full = await host.inspect({ nodeId: 'tab:doc', format: 'json' });
    expect(full.root?.children?.[0]?.kind).toBe('heading');
    host.configureBench({ tierMode: 'l0_l1' });
    provide.mockClear();
    const l1 = await host.inspect({ nodeId: 'tab:doc', format: 'json' });
    expect(l1.root?.children).toBeUndefined();
    expect(l1.root?.actions?.some(a => a.name === 'split_right')).toBe(true);
    expect(provide).not.toHaveBeenCalled();
    expect(l1.revision).toBeGreaterThan(full.revision);
    host.configureBench({ bypassConfirmationForBench: true });
    expect((await host.act({ nodeId: 'tab:doc', action: 'close', expectedRevision: l1.revision }, { access: 'write' })).code).toBe('stale_revision');
    expect((await host.act({ nodeId: 'tab:doc', action: 'close' }, { access: 'read' })).code).toBe('access_denied');
    expect((await host.act({ nodeId: 'tab:doc', action: 'close' }, { access: 'write' })).ok).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    host.configureBench({ bypassConfirmationForBench: false, tierMode: 'full' });
    expect((await host.act({ nodeId: 'tab:doc', action: 'close' }, { access: 'write' })).code).toBe('confirmation_required');
  });

  it('L0 executes native DOM controls under explicit annotations without leaking semantic actions/providers', async () => {
    vi.stubEnv('VITE_AUTP_BENCH', '1');
    document.body.innerHTML = '<main data-autp-node="custom"><button id="native" data-autp-node="semantic">Native</button><input id="name" aria-label="Name" /></main><dialog open aria-label="Prompt"><button aria-label="Close">Close</button></dialog>';
    const click = vi.fn();
    document.getElementById('native')!.addEventListener('click', click);
    const { host, provide, execute } = fixture();
    host.getLiveRegistry().register({ id: 'semantic', parent: 'workbench', kind: 'button', element: () => document.getElementById('native'), actions: [{ name: 'semantic_action', run: execute }] });
    host.configureBench({ tierMode: 'l0' });
    const collapsed = await host.inspect({ format: 'compact', depth: 8 });
    expect(collapsed.compact).toContain('*hasMore');
    expect(collapsed.compact).not.toContain('document_tab');
    const query = await host.query({ labelContains: 'Native' });
    expect(query.matches).toHaveLength(1);
    expect(query.matches[0]!.actions).toEqual(['activate']);
    expect((await host.act({ nodeId: query.matches[0]!.ref!, action: 'activate', expectedRevision: query.revision }, { access: 'write' })).ok).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    expect(provide).not.toHaveBeenCalled();
    expect((await host.act({ nodeId: 'tab:doc', action: 'split_right' }, { access: 'write' })).code).toBe('node_not_found');
    const q = await host.query({ labelContains: 'Name' });
    (document.getElementById('name') as HTMLInputElement).value = 'external';
    expect((await host.act({ nodeId: q.matches[0]!.id, action: 'set_value', args: { value: 'overwrite' }, expectedRevision: q.revision }, { access: 'write' })).code).toBe('stale_revision');
  });

  it('restores the existing capture handler after a temporary bench handler fails', async () => {
    vi.stubEnv('VITE_AUTP_BENCH', '1');
    document.body.innerHTML = '<main><button id="native">Native</button></main>';
    const { host } = fixture();
    host.configureBench({ tierMode: 'l0' });
    const q = await host.query({ labelContains: 'Native' });
    const original = vi.fn(async () => ({ mime: 'image/png' as const, base64: 'fixture', width: 10, height: 10 }));
    host.setCaptureHandler(original);
    const receipt = await host.captureForBench({ nodeId: q.matches[0]!.ref!, expectedRevision: q.revision }, async (_node, options) => {
      expect(options.element).toBe(document.getElementById('native'));
      throw new Error('capture error');
    });
    expect(receipt.code).toBe('provider_error');
    expect((await host.capture({ nodeId: q.matches[0]!.id })).ok).toBe(true);
    expect(original).toHaveBeenCalledOnce();
  });
});
