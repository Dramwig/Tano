/**
 * Single Tauri IPC / Window / Event / Dialog gateway for `@tano.page/workbench`.
 * All workbench modules must call native APIs through this bridge rather than
 * importing `@tauri-apps/*` directly.
 */
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriDpi from '@tauri-apps/api/dpi';
import * as tauriEvent from '@tauri-apps/api/event';
import * as tauriMenu from '@tauri-apps/api/menu';
import * as tauriWebviewWindow from '@tauri-apps/api/webviewWindow';
import * as tauriWindow from '@tauri-apps/api/window';
import * as tauriDialog from '@tauri-apps/plugin-dialog';

export type { Channel, InvokeArgs, InvokeOptions } from '@tauri-apps/api/core';
export type { EventCallback, Options as EventOptions, UnlistenFn } from '@tauri-apps/api/event';
export type { PhysicalPosition } from '@tauri-apps/api/dpi';
export type { WebviewOptions } from '@tauri-apps/api/webview';
export type { WebviewWindow } from '@tauri-apps/api/webviewWindow';
export type { Window as NativeWindow, WindowOptions } from '@tauri-apps/api/window';
export type { OpenDialogOptions, SaveDialogOptions } from '@tauri-apps/plugin-dialog';

export const NATIVE_CAPABILITY_ABSENT_PREFIX = '[tano-host:capability-absent]';

export interface NativeHostCapabilities {
  readonly hostVersion: string;
  readonly platform: string;
  readonly mobile: boolean;
  readonly modules: readonly string[];
  readonly capabilities: readonly string[];
  readonly commands: readonly string[];
}

let cachedHostCapabilities: Promise<NativeHostCapabilities | null> | undefined;

export function resetNativeHostCapabilitiesCache(): void {
  cachedHostCapabilities = undefined;
}

export function isNativeCapabilityAbsentError(error: unknown): boolean {
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : String(error ?? '');
  return (
    message.includes(NATIVE_CAPABILITY_ABSENT_PREFIX) ||
    /^Command .+ not found$/i.test(message.trim())
  );
}

/**
 * Queries the running `tano-host` for linked native modules, capabilities, and commands.
 * Returns `null` in browser runtimes or when the host does not expose `host_capabilities`.
 */
export function getNativeHostCapabilities(
  forceRefresh = false,
): Promise<NativeHostCapabilities | null> {
  if (!isNativeRuntime()) return Promise.resolve(null);
  if (forceRefresh || !cachedHostCapabilities) {
    cachedHostCapabilities = tauriCore
      .invoke<NativeHostCapabilities>('host_capabilities')
      .catch((error) => {
        if (isNativeCapabilityAbsentError(error)) return null;
        return null;
      });
  }
  return cachedHostCapabilities;
}

export async function hasNativeCapability(capability: string): Promise<boolean> {
  const caps = await getNativeHostCapabilities();
  return Boolean(caps?.capabilities.includes(capability));
}

export async function hasNativeCommand(command: string): Promise<boolean> {
  const caps = await getNativeHostCapabilities();
  return Boolean(caps?.commands.includes(command));
}

/**
 * Invokes an optional native command; if the command is not linked into the
 * current host binary, returns `{ available: false }` instead of throwing.
 */
export async function nativeInvokeOptional<T>(
  command: string,
  args?: tauriCore.InvokeArgs,
  options?: tauriCore.InvokeOptions,
): Promise<{ available: true; value: T } | { available: false }> {
  if (!isNativeRuntime()) return { available: false };
  try {
    const value = await tauriCore.invoke<T>(command, args, options);
    return { available: true, value };
  } catch (error) {
    if (isNativeCapabilityAbsentError(error)) {
      return { available: false };
    }
    throw error;
  }
}

export function isNativeRuntime(): boolean {
  return tauriCore.isTauri();
}

export function nativeInvoke<T>(
  ...args: Parameters<typeof tauriCore.invoke>
): Promise<T> {
  return tauriCore.invoke<T>(...args);
}

interface NativeLease {
  token: string;
  generation: number;
  scope: string;
  commands: string[];
  ttlMs: number;
}

/** A single trusted instance owns this closure. Never look up a newer lease
 * by module ID or pass the bearer token to a sandbox, Pinia or AUTP. */
export function claimNativeActivation(moduleId: string, onLost?: () => void) {
  let closed = false;
  let renewal: ReturnType<typeof setTimeout> | undefined;
  let releasing: Promise<void> | undefined;
  const absent = () => new Error(`${NATIVE_CAPABILITY_ABSENT_PREFIX} ${moduleId}`);
  function schedule(lease: NativeLease) {
    if (closed) return;
    renewal = setTimeout(async () => {
      try {
        const next = await nativeInvoke<NativeLease>('host_renew_activation', { token: lease.token });
        if (next.generation !== lease.generation || next.scope !== lease.scope || next.token !== lease.token) throw absent();
        schedule(lease);
      } catch {
        if (closed) return;
        void release().catch(() => {});
        onLost?.();
      }
    }, Math.min(60_000, Math.max(1, lease.ttlMs / 3)));
  }
  const claim = nativeInvoke<NativeLease>('host_claim_activation', { moduleId }).catch(
    async (error) => {
      if (isNativeCapabilityAbsentError(error)) {
        const caps = await getNativeHostCapabilities();
        if (caps && !caps.commands.includes('host_claim_activation')) {
          return null;
        }
      }
      throw error;
    },
  );
  const ready = claim.then(lease => {
    if (lease) schedule(lease);
  });
  function release(): Promise<void> {
    closed = true;
    clearTimeout(renewal);
    return releasing ??= claim.then(
      (lease) => (lease ? nativeInvoke<void>('host_release_activation', { token: lease.token }) : undefined),
      () => {},
    );
  }
  async function invoke<T>(command: string, args?: tauriCore.InvokeArgs): Promise<T> {
    if (closed) throw absent();
    const lease = await claim;
    if (closed) throw absent();
    if (!lease) {
      const value = args === undefined
        ? await nativeInvoke<T>(command)
        : await nativeInvoke<T>(command, args);
      if (closed) throw absent();
      return value;
    }
    if (!lease.commands.includes(command)) throw absent();
    const value = await nativeInvoke<T>(command, args, { headers: { 'x-tano-activation': lease.token } });
    if (closed) throw absent();
    return value;
  }
  return { ready, invoke, release };
}

export async function openExternalUrl(url: string): Promise<void> {
  await tauriCore.invoke('open_external_url', { url });
}

export function nativeConvertFileSrc(
  ...args: Parameters<typeof tauriCore.convertFileSrc>
): string {
  return tauriCore.convertFileSrc(...args);
}

export function createNativeChannel<T = unknown>(): tauriCore.Channel<T> {
  return new tauriCore.Channel<T>();
}

export function nativeEmit(...args: Parameters<typeof tauriEvent.emit>): Promise<void> {
  return tauriEvent.emit(...args);
}

export function nativeEmitTo(...args: Parameters<typeof tauriEvent.emitTo>): Promise<void> {
  return tauriEvent.emitTo(...args);
}

export function nativeListen<T>(
  event: string,
  handler: tauriEvent.EventCallback<T>,
  ...rest: [tauriEvent.Options?]
): Promise<tauriEvent.UnlistenFn> {
  return tauriEvent.listen<T>(event, handler, ...rest);
}

export function getNativeCurrentWindow(): tauriWindow.Window {
  return tauriWindow.getCurrentWindow();
}

export function getNativeWindowByLabel(label: string): Promise<tauriWindow.Window | null> {
  return tauriWindow.Window.getByLabel(label);
}

export function nativeCursorPosition() {
  return tauriWindow.cursorPosition();
}

export function nativeMonitorFromPoint(x: number, y: number) {
  return tauriWindow.monitorFromPoint(x, y);
}

export function createNativeWebviewWindow(
  ...args: ConstructorParameters<typeof tauriWebviewWindow.WebviewWindow>
): tauriWebviewWindow.WebviewWindow {
  return new tauriWebviewWindow.WebviewWindow(...args);
}

export function createNativePhysicalPosition(
  position: { x: number; y: number },
): tauriDpi.PhysicalPosition {
  return new tauriDpi.PhysicalPosition(position);
}

export function nativeOpenDialog<T extends tauriDialog.OpenDialogOptions>(
  ...args: [T?]
) {
  return tauriDialog.open(...args);
}

export function nativeSaveDialog(...args: Parameters<typeof tauriDialog.save>) {
  return tauriDialog.save(...args);
}

export type NativePopupMenuItem =
  | {
      kind: 'item';
      id?: string;
      text: string;
      enabled?: boolean;
      accelerator?: string;
      action?: () => void;
    }
  | {
      kind: 'check';
      id?: string;
      text: string;
      checked: boolean;
      enabled?: boolean;
      action?: () => void;
    }
  | {
      kind: 'separator';
    }
  | {
      kind: 'submenu';
      id?: string;
      text: string;
      enabled?: boolean;
      items: NativePopupMenuItem[];
    };

type BuiltMenuEntry =
  | tauriMenu.MenuItem
  | tauriMenu.CheckMenuItem
  | tauriMenu.PredefinedMenuItem
  | tauriMenu.Submenu;

let activePopupMenuResources: Array<{ close(): Promise<void> }> = [];

function releaseActivePopupMenuResources(): void {
  if (!activePopupMenuResources.length) return;
  const toClose = activePopupMenuResources;
  activePopupMenuResources = [];
  for (const resource of toClose) {
    void resource.close().catch(() => {});
  }
}

async function buildNativeMenuEntry(
  item: NativePopupMenuItem,
  created: Array<{ close(): Promise<void> }>,
): Promise<BuiltMenuEntry> {
  if (item.kind === 'separator') {
    const entry = await tauriMenu.PredefinedMenuItem.new({ item: 'Separator' });
    created.push(entry);
    return entry;
  }
  if (item.kind === 'submenu') {
    const children = await Promise.all(
      item.items.map((child) => buildNativeMenuEntry(child, created)),
    );
    const entry = await tauriMenu.Submenu.new({
      id: item.id,
      text: item.text,
      enabled: item.enabled,
      items: children,
    });
    created.push(entry);
    return entry;
  }
  if (item.kind === 'check') {
    const entry = await tauriMenu.CheckMenuItem.new({
      id: item.id,
      text: item.text,
      checked: item.checked,
      enabled: item.enabled,
      action: item.action ? () => item.action?.() : undefined,
    });
    created.push(entry);
    return entry;
  }
  const entry = await tauriMenu.MenuItem.new({
    id: item.id,
    text: item.text,
    enabled: item.enabled,
    accelerator: item.accelerator,
    action: item.action ? () => item.action?.() : undefined,
  });
  created.push(entry);
  return entry;
}

/**
 * Displays a native OS popup menu on the current window at the given logical
 * coordinates (relative to the window's top-left corner). Native menus float
 * above child webviews without requiring them to be hidden.
 * Returns `false` when not running inside a native Tauri runtime.
 */
export async function nativePopupMenu(
  items: NativePopupMenuItem[],
  at?: { x: number; y: number },
): Promise<boolean> {
  if (!isNativeRuntime()) return false;
  releaseActivePopupMenuResources();
  const created: Array<{ close(): Promise<void> }> = [];
  try {
    const builtItems = await Promise.all(
      items.map((item) => buildNativeMenuEntry(item, created)),
    );
    const menu = await tauriMenu.Menu.new({ items: builtItems });
    created.push(menu);
    activePopupMenuResources = created;
    const position = at
      ? new tauriDpi.LogicalPosition(Math.round(at.x), Math.round(at.y))
      : undefined;
    await menu.popup(position);
    return true;
  } catch (error) {
    for (const resource of created) {
      void resource.close().catch(() => {});
    }
    if (activePopupMenuResources === created) {
      activePopupMenuResources = [];
    }
    throw error;
  }
}
