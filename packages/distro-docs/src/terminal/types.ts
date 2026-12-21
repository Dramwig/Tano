// SPDX-License-Identifier: Apache-2.0
import type { InvokeArgs } from '@tano.page/workbench/platform/native-bridge';

export const TERMINAL_SCHEME = 'terminal';
export const TERMINAL_TAB_PREFIX = `${TERMINAL_SCHEME}:`;
export const TERMINAL_VIEW_ID = 'view:terminal';

export function terminalTabId(sessionId: string): string {
  return `${TERMINAL_TAB_PREFIX}${sessionId}`;
}

export function isTerminalTab(tabId: string): boolean {
  return tabId.startsWith(TERMINAL_TAB_PREFIX) && tabId.length > TERMINAL_TAB_PREFIX.length;
}

export function parseTerminalSessionId(tabId: string): string | undefined {
  if (!isTerminalTab(tabId)) return undefined;
  return tabId.slice(TERMINAL_TAB_PREFIX.length);
}

export interface TerminalSessionSummary {
  readonly id: string;
  readonly shell: string;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly running: boolean;
  readonly exitCode: number | null;
  readonly startedAt: number;
}

export type TerminalEvent =
  | {
      readonly kind: 'output';
      readonly id: string;
      readonly dataBase64: string;
    }
  | {
      readonly kind: 'exit';
      readonly id: string;
      readonly exitCode: number | null;
    };

export interface TerminalSessionState {
  id: string;
  tabId: string;
  title: string;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  running: boolean;
  exitCode: number | null;
  startedAt: number;
  error: string;
  /** Recent raw chunks kept so re-mounting (e.g. pane drag) replays terminal output. */
  replayChunks: Uint8Array[];
  replayBytes: number;
  /** Plain-text rolling tail for AUTP summaries and Agent tools. */
  plainTail: string;
}

export interface TerminalSpawnOptions {
  readonly id?: string;
  readonly cwd?: string;
  readonly shell?: string;
  readonly cols?: number;
  readonly rows?: number;
  readonly title?: string;
}

export type TerminalNativeInvoke = <T>(command: string, args?: InvokeArgs) => Promise<T>;

export interface TerminalBackend {
  spawn(
    options: {
      id?: string;
      cwd?: string;
      shell?: string;
      cols?: number;
      rows?: number;
    },
    onEvent: (event: TerminalEvent) => void,
  ): Promise<TerminalSessionSummary>;
  write(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  kill(id: string): Promise<void>;
  list(): Promise<TerminalSessionSummary[]>;
}
