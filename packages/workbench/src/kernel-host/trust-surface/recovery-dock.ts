// SPDX-License-Identifier: Apache-2.0
/**
 * Shell-independent trusted recovery dock & headless banner (ADR 0007 S3/S4).
 *
 * Guarantees that recovery (restore factory shell, restore factory agent,
 * rollback previous shell) remains reachable regardless of whether the active
 * shell is the factory shell, an alternative shell, or completely absent.
 */
import type { ShellStatusSnapshot } from '@tano.page/protocol/shell-host';

export interface TrustedRecoveryAction {
  readonly id: string;
  readonly label: string;
  run(): Promise<void> | void;
}

export interface TrustedRecoveryDockOptions {
  readonly document?: Document;
  readonly actions?: readonly TrustedRecoveryAction[];
  readonly onRestoreFactoryShell?: () => Promise<void> | void;
  readonly onRestoreFactoryAgent?: () => Promise<void> | void;
  readonly allowUntrustedForTest?: boolean;
}

export interface TrustedRecoveryDock {
  openRecoveryDialog(): void;
  closeRecoveryDialog(): void;
  setShellStatus(status: ShellStatusSnapshot): void;
  isHeadlessBannerVisible(): boolean;
  isRecoveryDialogOpen(): boolean;
  dispose(): void;
}

export function createTrustedRecoveryDock(options: TrustedRecoveryDockOptions = {}): TrustedRecoveryDock {
  const doc = options.document ?? document;
  let headlessBanner: HTMLElement | null = null;
  let recoveryDialog: HTMLDialogElement | null = null;
  let lastStatus: ShellStatusSnapshot = {
    mode: 'factory',
    activeShellId: 'tano.shell.workbench',
    previousShellId: null,
    factoryShellId: 'tano.shell.workbench',
  };

  function collectActions(): TrustedRecoveryAction[] {
    const list: TrustedRecoveryAction[] = [];
    if (options.onRestoreFactoryShell) {
      list.push({
        id: 'restore-factory-shell',
        label: '恢复出厂外壳',
        run: options.onRestoreFactoryShell,
      });
    }
    if (options.onRestoreFactoryAgent) {
      list.push({
        id: 'restore-factory-agent',
        label: '恢复出厂 Agent',
        run: options.onRestoreFactoryAgent,
      });
    }
    if (options.actions?.length) {
      list.push(...options.actions);
    }
    return list;
  }

  function closeRecoveryDialog() {
    if (!recoveryDialog) return;
    if (typeof recoveryDialog.close === 'function' && recoveryDialog.open) {
      try { recoveryDialog.close(); } catch { /* noop */ }
    }
    recoveryDialog.remove();
    recoveryDialog = null;
  }

  function openRecoveryDialog() {
    closeRecoveryDialog();
    const dialog = doc.createElement('dialog');
    dialog.dataset.tanoTrustSurface = 'recovery';
    dialog.setAttribute('aria-label', '可信恢复入口');
    dialog.style.cssText =
      'width:min(440px,88vw);border:1px solid ButtonBorder;border-radius:12px;' +
      'padding:20px;background:Canvas;color:CanvasText;font:14px/1.5 system-ui,sans-serif;' +
      'box-shadow:0 16px 48px rgba(0,0,0,0.28);z-index:2147483647;';

    const title = doc.createElement('h2');
    title.textContent = '可信恢复入口';
    title.style.cssText = 'margin:0 0 8px;font-size:16px;font-weight:600;';
    dialog.append(title);

    const statusLine = doc.createElement('p');
    statusLine.dataset.tanoTrustStatus = lastStatus.mode;
    statusLine.textContent =
      lastStatus.mode === 'headless'
        ? '当前无活动外壳。业务模块与语义树仍在运行，可随时恢复出厂外壳。'
        : `当前外壳：${lastStatus.activeShellId ?? '无'}（模式：${lastStatus.mode}）`;
    statusLine.style.cssText = 'margin:0 0 14px;font-size:13px;opacity:0.88;';
    dialog.append(statusLine);

    const feedback = doc.createElement('p');
    feedback.setAttribute('role', 'status');
    feedback.style.cssText = 'margin:0 0 10px;font-size:13px;min-height:1em;';
    dialog.append(feedback);

    const list = doc.createElement('div');
    list.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;';
    for (const action of collectActions()) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.dataset.tanoRecoveryAction = action.id;
      btn.textContent = action.label;
      btn.style.cssText =
        'border:1px solid ButtonBorder;border-radius:8px;padding:7px 12px;cursor:pointer;' +
        'background:ButtonFace;color:ButtonText;font:inherit;';
      btn.addEventListener('click', async (event) => {
        if (!event.isTrusted && !options.allowUntrustedForTest) return;
        try {
          await action.run();
          feedback.textContent = `已执行：${action.label}`;
        } catch (error) {
          feedback.textContent = `执行失败：${error instanceof Error ? error.message : String(error)}`;
        }
      });
      list.append(btn);
    }

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.dataset.tanoRecoveryAction = 'close';
    closeBtn.textContent = '关闭';
    closeBtn.style.cssText =
      'border:1px solid ButtonBorder;border-radius:8px;padding:7px 12px;cursor:pointer;' +
      'background:ButtonFace;color:ButtonText;font:inherit;';
    closeBtn.addEventListener('click', () => closeRecoveryDialog());
    list.append(closeBtn);

    dialog.append(list);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      closeRecoveryDialog();
    });
    doc.body.append(dialog);
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    } else {
      dialog.setAttribute('open', '');
    }
    recoveryDialog = dialog;
  }

  function removeHeadlessBanner() {
    headlessBanner?.remove();
    headlessBanner = null;
  }

  function renderHeadlessBanner(status: ShellStatusSnapshot) {
    removeHeadlessBanner();
    const bar = doc.createElement('div');
    bar.dataset.tanoTrustSurface = 'headless-banner';
    bar.dataset.kernelChrome = 'headless-recovery';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', '无外壳可信恢复栏');
    bar.style.cssText =
      'position:fixed;inset:0 0 auto 0;z-index:2147483646;display:flex;align-items:center;' +
      'justify-content:space-between;gap:12px;padding:10px 16px;background:Canvas;color:CanvasText;' +
      'border-bottom:1px solid ButtonBorder;font:13px/1.4 system-ui,sans-serif;';

    const text = doc.createElement('span');
    text.textContent = status.lastError
      ? `当前无活动外壳（${status.lastError}）。模块、审批与语义树仍可用。`
      : '当前无活动外壳。业务模块、审批与语义树仍在运行。';
    bar.append(text);

    const controls = doc.createElement('div');
    controls.style.cssText = 'display:flex;gap:8px;flex-shrink:0;';

    if (options.onRestoreFactoryShell) {
      const restoreBtn = doc.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.dataset.tanoRecoveryAction = 'restore-factory-shell';
      restoreBtn.textContent = '恢复出厂外壳';
      restoreBtn.style.cssText =
        'border:1px solid ButtonBorder;border-radius:6px;padding:4px 10px;cursor:pointer;' +
        'background:ButtonFace;color:ButtonText;font:inherit;';
      restoreBtn.addEventListener('click', (event) => {
        if (!event.isTrusted && !options.allowUntrustedForTest) return;
        void options.onRestoreFactoryShell?.();
      });
      controls.append(restoreBtn);
    }

    const moreBtn = doc.createElement('button');
    moreBtn.type = 'button';
    moreBtn.dataset.tanoRecoveryAction = 'open-recovery';
    moreBtn.textContent = '恢复选项';
    moreBtn.style.cssText =
      'border:1px solid ButtonBorder;border-radius:6px;padding:4px 10px;cursor:pointer;' +
      'background:ButtonFace;color:ButtonText;font:inherit;';
    moreBtn.addEventListener('click', () => openRecoveryDialog());
    controls.append(moreBtn);

    bar.append(controls);
    doc.body.append(bar);
    headlessBanner = bar;
  }

  function setShellStatus(status: ShellStatusSnapshot) {
    lastStatus = status;
    if (status.mode === 'headless') {
      renderHeadlessBanner(status);
    } else {
      removeHeadlessBanner();
    }
  }

  return {
    openRecoveryDialog,
    closeRecoveryDialog,
    setShellStatus,
    isHeadlessBannerVisible: () => Boolean(headlessBanner && headlessBanner.isConnected),
    isRecoveryDialogOpen: () => Boolean(recoveryDialog && recoveryDialog.isConnected),
    dispose() {
      closeRecoveryDialog();
      removeHeadlessBanner();
    },
  };
}
