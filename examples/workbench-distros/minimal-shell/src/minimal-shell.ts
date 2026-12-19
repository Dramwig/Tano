// SPDX-License-Identifier: Apache-2.0
/**
 * Minimal alternative shell example (ADR 0007 S3).
 *
 * Pure intent-driven shell without IDE sidebars, multi-pane docking, or
 * `shell.workbench.regions`. Consumes ONLY intent-based contributions:
 * - `views` (`workbench.views`)
 * - `navigation` (`workbench.navigation`)
 * - `status` (`workbench.status`)
 * - `viewStatusItems` (`workbench.view-status`)
 * - `viewActionItems` (`workbench.view-actions`)
 */
import { SHELL_HOST_CAPABILITY, type ShellHostCapability } from '@tano.page/protocol/shell-host';
import manifestJson from '../manifest.json';

export interface MinimalShellManifest {
  readonly id: string;
  readonly version: string;
  readonly origin: 'factory' | 'user' | 'workspace' | 'community';
  readonly domain: 'trusted' | 'sandboxed';
  readonly label: string;
  readonly description: string;
  readonly entry: string;
  readonly provides: readonly string[];
  readonly consumes: readonly string[];
}

export const MINIMAL_SHELL_MANIFEST: MinimalShellManifest = Object.freeze({
  ...(manifestJson as MinimalShellManifest),
  provides: Object.freeze([...manifestJson.provides]),
  consumes: Object.freeze([...manifestJson.consumes]),
});

export interface MinimalShellContributionView {
  readonly id: string;
  readonly label?: string;
  readonly tab?: { readonly label?: string };
}

export interface MinimalShellContributionNav {
  readonly id: string;
  readonly label: string;
  readonly available?: boolean;
  open?(): void;
}

export interface MinimalShellContributionStatus {
  readonly id: string;
  readonly label?: string;
}

export interface MinimalShellContributionViewItem {
  readonly id: string;
  readonly label?: string;
  readonly when?: () => boolean;
  readonly run?: () => void;
}

export interface MinimalShellMountContext {
  readonly container: HTMLElement;
  readonly registry: {
    views(): readonly MinimalShellContributionView[];
    navigation(): readonly MinimalShellContributionNav[];
    statusItems(): readonly MinimalShellContributionStatus[];
    entries?(point: 'viewStatusItems' | 'viewActionItems'): readonly MinimalShellContributionViewItem[];
  };
  readonly trustTrigger: { openRecovery(): void };
}

export interface MinimalShellDefinition {
  readonly id: string;
  readonly label: string;
  readonly manifest: MinimalShellManifest;
  readonly provides: readonly string[];
  mount(ctx: MinimalShellMountContext): { host: ShellHostCapability; unmount(): void };
}

export const MINIMAL_SHELL_ID = 'example.minimal-shell' as const;

export function createMinimalAlternativeShell(): MinimalShellDefinition {
  return {
    id: MINIMAL_SHELL_ID,
    label: MINIMAL_SHELL_MANIFEST.label,
    manifest: MINIMAL_SHELL_MANIFEST,
    provides: [SHELL_HOST_CAPABILITY],
    mount({ container, registry, trustTrigger }) {
      const doc = container.ownerDocument;
      let activeViewId: string | undefined = registry.views()[0]?.id;

      const root = doc.createElement('div');
      root.dataset.minimalShell = 'root';
      root.style.cssText =
        'display:flex;flex-direction:column;height:100%;font:14px/1.5 system-ui,sans-serif;';

      const header = doc.createElement('header');
      header.dataset.minimalShell = 'header';
      header.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;border-bottom:1px solid #ddd;';

      const nav = doc.createElement('nav');
      nav.dataset.minimalShell = 'navigation';
      nav.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';

      const statusBar = doc.createElement('div');
      statusBar.dataset.minimalShell = 'status';
      statusBar.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:12px;';

      const viewBar = doc.createElement('div');
      viewBar.dataset.minimalShell = 'view-bar';
      viewBar.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 14px;border-bottom:1px solid #eee;font-size:12px;';

      const viewStatusSlot = doc.createElement('div');
      viewStatusSlot.dataset.minimalShell = 'view-status';
      viewStatusSlot.style.cssText = 'display:flex;gap:8px;align-items:center;';

      const viewActionsSlot = doc.createElement('div');
      viewActionsSlot.dataset.minimalShell = 'view-actions';
      viewActionsSlot.style.cssText = 'display:flex;gap:6px;align-items:center;';

      const stage = doc.createElement('main');
      stage.dataset.minimalShell = 'stage';
      stage.style.cssText = 'flex:1;padding:16px;overflow:auto;';

      header.append(nav, statusBar);
      viewBar.append(viewStatusSlot, viewActionsSlot);
      root.append(header, viewBar, stage);
      container.append(root);

      function render() {
        nav.replaceChildren();
        for (const item of registry.navigation()) {
          if (item.available === false) continue;
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.dataset.minimalNavId = item.id;
          btn.textContent = item.label;
          btn.addEventListener('click', () => {
            if (item.open) item.open();
            else openView(item.id);
          });
          nav.append(btn);
        }

        statusBar.replaceChildren();
        for (const item of registry.statusItems()) {
          const span = doc.createElement('span');
          span.dataset.minimalStatusId = item.id;
          span.textContent = item.label ?? item.id;
          statusBar.append(span);
        }
        const recoveryBtn = doc.createElement('button');
        recoveryBtn.type = 'button';
        recoveryBtn.dataset.minimalAction = 'open-recovery';
        recoveryBtn.textContent = '恢复';
        recoveryBtn.addEventListener('click', () => trustTrigger.openRecovery());
        statusBar.append(recoveryBtn);

        viewStatusSlot.replaceChildren();
        for (const item of registry.entries?.('viewStatusItems') ?? []) {
          if (item.when && !item.when()) continue;
          const span = doc.createElement('span');
          span.dataset.minimalViewStatusId = item.id;
          span.textContent = item.label ?? item.id;
          viewStatusSlot.append(span);
        }

        viewActionsSlot.replaceChildren();
        for (const item of registry.entries?.('viewActionItems') ?? []) {
          if (item.when && !item.when()) continue;
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.dataset.minimalViewActionId = item.id;
          btn.textContent = item.label ?? item.id;
          if (item.run) btn.addEventListener('click', () => item.run?.());
          viewActionsSlot.append(btn);
        }

        stage.replaceChildren();
        const activeView = registry.views().find((v) => v.id === activeViewId) ?? registry.views()[0];
        if (activeView) {
          activeViewId = activeView.id;
          const card = doc.createElement('section');
          card.dataset.minimalActiveView = activeView.id;
          card.textContent = activeView.tab?.label ?? activeView.label ?? activeView.id;
          stage.append(card);
        } else {
          stage.textContent = '暂无已注册视图';
        }
      }

      function openView(viewId: string) {
        activeViewId = viewId;
        render();
      }

      render();

      return {
        host: {
          shellId: MINIMAL_SHELL_ID,
          label: MINIMAL_SHELL_MANIFEST.label,
          openView,
          closeView(viewId: string) {
            if (activeViewId === viewId) {
              activeViewId = registry.views().find((v) => v.id !== viewId)?.id;
              render();
            }
          },
          focusNavigation(navigationId: string) {
            const item = registry.navigation().find((n) => n.id === navigationId);
            item?.open?.();
          },
        },
        unmount() {
          root.remove();
        },
      };
    },
  };
}
