// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { KERNEL_ABI_VERSION, type SandboxedModulePackage } from '@tano.page/kernel';
import { createPinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import { bootCsvViewerWorkbench } from './csv-workbench';
import { csvViewerComposedDistro } from './distro';

function createWorkspaceCsvSummaryModule(): SandboxedModulePackage {
  return {
    manifest: {
      id: 'workspace.csv-stats',
      version: '0.1.0',
      abi: KERNEL_ABI_VERSION,
      origin: 'workspace',
      domain: 'sandboxed',
      provides: ['workspace.csv-stats'],
    },
    worker: `
      await api.provide('workspace.csv-stats', {
        describe() {
          return { module: manifest.id, origin: manifest.origin };
        },
      });
    `,
  };
}

describe('ADR 0003 W7 Distro 2 — File Workspace Without Markdown', () => {
  it('loads tano.workspace and csv.viewer without tano.editor.markdown or tano.objects', () => {
    const ids = csvViewerComposedDistro.manifest.modules.map((m) => m.id);
    expect(ids).toEqual(['tano.workspace', 'csv.viewer']);
    expect(ids).not.toContain('tano.editor.markdown');
    expect(ids).not.toContain('tano.objects');
  });

  it('opens CSV files and enforces external edit protection with dual-version conflict preservation', async () => {
    const wb = await bootCsvViewerWorkbench({ pinia: createPinia() });

    // 1. Read CSV via workspace capability & verify CSV viewer command works
    const openCmd = wb.registry.entries('commands').find((c) => c.id === 'csv.viewer.open-sample');
    expect(openCmd).toBeDefined();
    if (openCmd && 'run' in openCmd) await openCmd.run();
    expect(wb.getOpenedCsv()?.headers).toEqual(['quarter', 'revenue', 'users']);
    expect(wb.getOpenedCsv()?.rows).toHaveLength(2);

    // 2. Capture base snapshot before an external edit modifies the file
    const initial = await wb.adapter.read('data/metrics.csv');
    const externalContent = 'quarter,revenue,users\nQ1,120,450\nQ2,185,690\nQ3,240,910\n';
    const externalSave = await wb.adapter.write('data/metrics.csv', externalContent, initial.hash);
    expect(externalSave.status).toBe('saved');

    // 3. Stale local write using old baseHash must NOT overwrite external edit; both versions preserved
    const localContent = 'quarter,revenue,users\nQ1,125,455\nQ2,185,690\n';
    const outcome = await wb.saveWithConflictProtection(
      'data/metrics.csv',
      localContent,
      initial.hash,
    );
    expect(outcome.status).toBe('conflict');
    if (outcome.status === 'conflict') {
      expect(outcome.externalSnapshot.content).toBe(externalContent);
      // Original file still holds external edit intact
      const onDisk = await wb.adapter.read('data/metrics.csv');
      expect(onDisk.content).toBe(externalContent);
      // Local conflicting version is preserved in conflict copy
      const conflictCopy = await wb.adapter.read(outcome.conflictPath);
      expect(conflictCopy.content).toBe(localContent);
    }
  });

  it('enforces workspace module trust before allowing workspace-origin modules to execute', async () => {
    const wb = await bootCsvViewerWorkbench({
      pinia: createPinia(),
      initialTrusted: false,
    });
    const wsModule = createWorkspaceCsvSummaryModule();

    // Untrusted workspace must block `.tano/modules/` workspace module
    const blocked = await wb.loadWorkspaceModule(wsModule);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.reason).toBe('workspace-untrusted');
    }
    expect(wb.kernel.inspect().capabilities['workspace.csv-stats']).toBeUndefined();

    // Granting workspace trust allows the sandboxed workspace module to install and activate
    wb.trust.setTrusted(true);
    const allowed = await wb.loadWorkspaceModule(wsModule);
    expect(allowed.ok).toBe(true);
    expect(wb.kernel.inspect().capabilities['workspace.csv-stats']).toBe('workspace.csv-stats');
  });
});
