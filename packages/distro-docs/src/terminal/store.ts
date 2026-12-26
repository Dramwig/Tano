// SPDX-License-Identifier: Apache-2.0
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { t } from '@tano.page/workbench/i18n';
import { decodeBase64Bytes, extractShellLabel, normalizeTerminalTitle, stripAnsi } from './ansi';
import {
  terminalTabId,
  type TerminalBackend,
  type TerminalEvent,
  type TerminalSessionState,
  type TerminalSessionSummary,
  type TerminalSpawnOptions,
} from './types';

const MAX_REPLAY_BYTES = 128 * 1024;
const MAX_PLAIN_TAIL_CHARS = 16 * 1024;

type OutputListener = (bytes: Uint8Array) => void;

export const useTerminalStore = defineStore('terminal', () => {
  const sessions = ref<Record<string, TerminalSessionState>>({});
  const error = ref('');
  let backend: TerminalBackend | undefined;
  const listeners = new Map<string, Set<OutputListener>>();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const instances = new Map<string, symbol>();
  const spawning = new Map<string, Promise<TerminalSessionState>>();

  function bind(next: TerminalBackend) {
    backend = next;
    error.value = '';
  }

  function unbind() {
    backend = undefined;
  }

  function requireBackend(): TerminalBackend {
    if (!backend) {
      throw new Error(t('集成终端原生能力不可用，请确认在桌面端启用了终端模块。'));
    }
    return backend;
  }

  function handleEvent(event: TerminalEvent) {
    const session = sessions.value[event.id];
    if (!session) return;
    if (event.kind === 'output') {
      const bytes = decodeBase64Bytes(event.dataBase64);
      if (!bytes.length) return;
      session.replayChunks.push(bytes);
      session.replayBytes += bytes.length;
      while (session.replayBytes > MAX_REPLAY_BYTES && session.replayChunks.length > 1) {
        const dropped = session.replayChunks.shift()!;
        session.replayBytes -= dropped.length;
      }
      const text = stripAnsi(decoder.decode(bytes, { stream: true }));
      if (text) {
        const combined = session.plainTail + text;
        session.plainTail =
          combined.length > MAX_PLAIN_TAIL_CHARS
            ? combined.slice(combined.length - MAX_PLAIN_TAIL_CHARS)
            : combined;
      }
      const subs = listeners.get(event.id);
      if (subs) {
        for (const listener of subs) listener(bytes);
      }
    } else if (event.kind === 'exit') {
      session.running = false;
      session.exitCode = event.exitCode;
    }
  }

  function registerSummary(summary: TerminalSessionSummary, customTitle?: string): TerminalSessionState {
    const label = normalizeTerminalTitle(customTitle ?? '') || extractShellLabel(summary.shell);
    const next: TerminalSessionState = {
      id: summary.id,
      tabId: terminalTabId(summary.id),
      title: label,
      shell: summary.shell,
      cwd: summary.cwd,
      cols: summary.cols,
      rows: summary.rows,
      running: summary.running,
      exitCode: summary.exitCode,
      startedAt: summary.startedAt,
      error: '',
      replayChunks: [],
      replayBytes: 0,
      plainTail: '',
    };
    sessions.value = { ...sessions.value, [summary.id]: next };
    return next;
  }

  async function createSession(options: TerminalSpawnOptions = {}): Promise<TerminalSessionState> {
    const id = options.id?.trim() || crypto.randomUUID().replaceAll('-', '').slice(0, 12);
    const existing = sessions.value[id];
    if (existing && existing.running) return existing;
    const inflight = spawning.get(id);
    if (inflight) return inflight;

    const instance = Symbol(id);
    instances.set(id, instance);
    const task = (async () => {
      const activeBackend = requireBackend();
      const summary = await activeBackend.spawn(
        {
          id,
          cwd: options.cwd,
          shell: options.shell,
          cols: options.cols,
          rows: options.rows,
        },
        event => {
          if (backend === activeBackend && event.id === id && instances.get(id) === instance) handleEvent(event);
        },
      );
      if (backend !== activeBackend || instances.get(id) !== instance || summary.id !== id) {
        throw new Error(t('命令已不可用'));
      }
      return registerSummary(summary, options.title);
    })();
    spawning.set(id, task);
    try {
      return await task;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      error.value = message;
      throw cause;
    } finally {
      if (spawning.get(id) === task) spawning.delete(id);
    }
  }

  async function ensureSession(
    id: string,
    options: Omit<TerminalSpawnOptions, 'id'> = {},
  ): Promise<TerminalSessionState> {
    const existing = sessions.value[id];
    if (existing) return existing;
    return createSession({ ...options, id });
  }

  async function restartSession(id: string, options?: { cwd?: string; cols?: number; rows?: number }) {
    const previous = sessions.value[id];
    const cwd = options?.cwd ?? previous?.cwd;
    const shell = previous?.shell;
    const cols = options?.cols ?? previous?.cols;
    const rows = options?.rows ?? previous?.rows;
    const title = previous?.title;
    if (backend) {
      await backend.kill(id).catch(() => {});
    }
    if (sessions.value[id]) {
      const next = { ...sessions.value };
      delete next[id];
      sessions.value = next;
    }
    return createSession({ id, cwd, shell, cols, rows, title });
  }

  async function write(id: string, data: string): Promise<void> {
    const activeBackend = requireBackend();
    await activeBackend.write(id, data);
  }

  async function resize(id: string, cols: number, rows: number): Promise<void> {
    const session = sessions.value[id];
    if (!session || !session.running) return;
    if (session.cols === cols && session.rows === rows) return;
    const activeBackend = requireBackend();
    await activeBackend.resize(id, cols, rows);
    session.cols = cols;
    session.rows = rows;
  }

  async function closeSession(id: string): Promise<void> {
    instances.delete(id);
    spawning.delete(id);
    listeners.delete(id);
    if (sessions.value[id]) {
      const next = { ...sessions.value };
      delete next[id];
      sessions.value = next;
    }
    if (backend) {
      await backend.kill(id).catch(() => {});
    }
  }

  function subscribeOutput(id: string, listener: OutputListener): () => void {
    let set = listeners.get(id);
    if (!set) {
      set = new Set();
      listeners.set(id, set);
    }
    set.add(listener);
    return () => {
      const current = listeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) listeners.delete(id);
    };
  }

  function readOutput(id: string, maxLines = 120): string {
    const session = sessions.value[id];
    if (!session) return '';
    const lines = session.plainTail.split('\n');
    return lines.slice(-Math.max(1, maxLines)).join('\n');
  }

  function setTitle(id: string, title: string) {
    const session = sessions.value[id];
    if (!session) return;
    const clean = normalizeTerminalTitle(title);
    if (clean) session.title = clean;
  }

  function listSummaries(): TerminalSessionSummary[] {
    return Object.values(sessions.value)
      .map((s) => ({
        id: s.id,
        shell: s.shell,
        cwd: s.cwd,
        cols: s.cols,
        rows: s.rows,
        running: s.running,
        exitCode: s.exitCode,
        startedAt: s.startedAt,
      }))
      .sort((a, b) => a.startedAt - b.startedAt);
  }

  async function disposeAll(): Promise<void> {
    const ids = Object.keys(sessions.value);
    listeners.clear();
    sessions.value = {};
    instances.clear();
    spawning.clear();
    const retiring = backend;
    backend = undefined;
    if (retiring) await Promise.all(ids.map(id => retiring.kill(id).catch(() => {})));
    error.value = '';
  }

  return {
    sessions,
    error,
    bind,
    unbind,
    createSession,
    ensureSession,
    restartSession,
    write,
    resize,
    closeSession,
    subscribeOutput,
    readOutput,
    setTitle,
    listSummaries,
    disposeAll,
  };
});
