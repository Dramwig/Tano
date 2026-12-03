// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchUiTreeHost } from '../registry';
import {
  computeContrastRatio,
  createDefaultUiCaptureHandler,
  createDefaultUiVisualStateProvider,
  withSensitiveRedaction,
} from './index';

afterEach(() => {
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('style');
});

describe('Tano Core UI Tree built-in visual capabilities', () => {
  it('inspects global tokens, WCAG contrast, windows, and node-scoped computed styles', async () => {
    expect(computeContrastRatio('#000000', '#ffffff')).toBe(21);
    expect(computeContrastRatio('#1f2328', '#ffffff')).toBeGreaterThan(14);

    document.documentElement.dataset.theme = 'light';
    document.documentElement.style.setProperty('--paper', '#ffffff');
    document.documentElement.style.setProperty('--text', '#1f2328');
    document.documentElement.style.setProperty('--surface', '#f6f8fa');
    document.documentElement.style.setProperty('--text-secondary', '#57606a');
    document.body.innerHTML = `
      <aside data-workbench-region="sidebar"></aside>
      <div class="ProseMirror" style="font-size: 16px; line-height: 26px;">
        <h1>Overview</h1>
        <p>Body paragraph</p>
      </div>
    `;

    const host = new WorkbenchUiTreeHost({
      hostName: 'Tano Core Test',
      buildRoot: () => ({
        root: {
          id: 'workbench',
          kind: 'app',
          children: [
            { id: 'sidebar', kind: 'sidebar', label: '侧边栏' },
            { id: 'tab:doc:d1', kind: 'document_tab', label: 'Doc 1' },
          ],
        },
      }),
      executeAction: () => {},
    });

    host.setVisualStateProvider(
      createDefaultUiVisualStateProvider({
        listWindows: async () => [{ label: 'main', title: 'Tano', focused: true, width: 1280, height: 800 }],
      }),
    );

    const globalRes = await host.visualState();
    expect(globalRes.ok).toBe(true);
    expect(globalRes.data).toMatchObject({
      available: true,
      themeMode: 'light',
      tokens: expect.objectContaining({ paper: '#ffffff', text: '#1f2328' }),
      editor: expect.objectContaining({ mounted: true, blockCount: 2 }),
      windows: [{ label: 'main', title: 'Tano', focused: true, width: 1280, height: 800 }],
    });

    const nodeRes = await host.visualState({ nodeId: 'tab:doc:d1' });
    expect(nodeRes.ok).toBe(true);
    expect(nodeRes.data).toMatchObject({
      available: true,
      mounted: true,
      nodeId: 'tab:doc:d1',
      blockCount: 2,
    });
  });

  it('captures arbitrary visible nodes (including heading nodes) with sensitive field redaction', async () => {
    document.body.innerHTML = `
      <div class="workbench-shell">
        <aside data-workbench-region="sidebar"></aside>
        <main>
          <input type="password" value="secret" />
          <div class="ProseMirror">
            <h1>Intro</h1>
            <h2>Architecture</h2>
            <p>Detail text</p>
          </div>
        </main>
      </div>
    `;
    for (const el of document.querySelectorAll('input[type="password"], .ProseMirror > *, aside, main, .workbench-shell')) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        x: 10,
        y: 20,
        left: 10,
        top: 20,
        right: 310,
        bottom: 120,
        width: 300,
        height: 100,
        toJSON: () => ({}),
      });
    }

    let maskPresent = false;
    await withSensitiveRedaction(async () => {
      maskPresent = document.querySelectorAll('[data-tano-redaction-mask="true"]').length === 1;
    });
    expect(maskPresent).toBe(true);
    expect(document.querySelectorAll('[data-tano-redaction-mask="true"]')).toHaveLength(0);

    const captureNativeWindow = vi.fn(async () => ({
      windowLabel: 'main',
      mime: 'image/png' as const,
      base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      width: 300,
      height: 100,
    }));

    const host = new WorkbenchUiTreeHost({
      hostName: 'Tano Core Capture Test',
      buildRoot: () => ({
        root: {
          id: 'workbench',
          kind: 'app',
          children: [
            { id: 'sidebar', kind: 'sidebar', label: '侧边栏' },
            {
              id: 'tab:doc:d1',
              kind: 'document_tab',
              label: 'Doc 1',
              children: [{ id: 'tab:doc:d1:h1', kind: 'heading', label: 'Architecture' }],
            },
          ],
        },
      }),
      executeAction: () => {},
    });

    host.setCaptureHandler(createDefaultUiCaptureHandler({ captureNativeWindow }));

    const headingRes = await host.capture({ nodeId: 'tab:doc:d1:h1' });
    expect(headingRes.ok).toBe(true);
    expect(headingRes.mime).toBe('image/png');
    expect(headingRes.redacted).toBe(true);
    expect(captureNativeWindow).toHaveBeenCalledTimes(1);

    const sidebarRes = await host.capture({ nodeId: 'sidebar' });
    expect(sidebarRes.ok).toBe(true);
    expect(captureNativeWindow).toHaveBeenCalledTimes(2);
  });
});
