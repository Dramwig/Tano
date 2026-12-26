// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { decodeBase64Bytes, extractShellLabel, normalizeTerminalTitle, stripAnsi } from './ansi';
import { useTerminalStore } from './store';
import { buildTerminalTheme, contrastRatio } from './theme';
import { terminalContribution } from './distro/contribution';
import {
  isTerminalTab,
  parseTerminalSessionId,
  terminalTabId,
  type TerminalBackend,
  type TerminalEvent,
} from './types';

function createMockBackend() {
  const listeners = new Map<string, (event: TerminalEvent) => void>();
  const killed: string[] = [];
  const written: { id: string; data: string }[] = [];
  const resized: { id: string; cols: number; rows: number }[] = [];

  const backend: TerminalBackend = {
    spawn: vi.fn(async (options, onEvent) => {
      const id = options.id ?? 'mock-1';
      listeners.set(id, onEvent);
      return {
        id,
        shell: options.shell ?? '/bin/zsh',
        cwd: options.cwd ?? '/workspace',
        cols: options.cols ?? 80,
        rows: options.rows ?? 24,
        running: true,
        exitCode: null,
        startedAt: Date.now(),
      };
    }),
    write: vi.fn(async (id, data) => {
      written.push({ id, data });
    }),
    resize: vi.fn(async (id, cols, rows) => {
      resized.push({ id, cols, rows });
    }),
    kill: vi.fn(async (id) => {
      killed.push(id);
      listeners.delete(id);
    }),
    list: vi.fn(async () => []),
  };

  function emitOutput(id: string, text: string) {
    const base64 = Buffer.from(text, 'utf8').toString('base64');
    listeners.get(id)?.({ kind: 'output', id, dataBase64: base64 });
  }

  function emitExit(id: string, exitCode: number | null) {
    listeners.get(id)?.({ kind: 'exit', id, exitCode });
  }

  return { backend, listeners, killed, written, resized, emitOutput, emitExit };
}

describe('terminal helpers and store', () => {
  it('parses terminal resource URIs and strips ANSI sequences', () => {
    const uri = terminalTabId('abc123');
    expect(uri).toBe('terminal:abc123');
    expect(isTerminalTab(uri)).toBe(true);
    expect(isTerminalTab('terminal:')).toBe(false);
    expect(parseTerminalSessionId(uri)).toBe('abc123');
    expect(stripAnsi('\x1b[32mhello\x1b[0m\r\nworld')).toBe('hello\nworld');
    expect(extractShellLabel('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')).toBe('powershell');
    expect(extractShellLabel('/bin/zsh')).toBe('zsh');
    expect(
      normalizeTerminalTitle(
        'C:\\Program Files\\WindowsApps\\Microsoft.PowerShell_7.7.1.0_x64__8wekyb3d8bbwe\\pwsh.exe',
      ),
    ).toBe('pwsh');
    expect(normalizeTerminalTitle('Administrator: C:\\Windows\\System32\\cmd.exe')).toBe('cmd');
    expect(normalizeTerminalTitle('C:\\Windows\\system32\\cmd.exe - npm run dev')).toBe('npm run dev');
    expect(normalizeTerminalTitle('/opt/homebrew/bin/fish')).toBe('fish');
    expect(normalizeTerminalTitle('npm run dev')).toBe('npm run dev');
    expect(new TextDecoder().decode(decodeBase64Bytes(Buffer.from('ok').toString('base64')))).toBe('ok');
  });

  it('manages multiple sessions, replay buffer, dynamic titles, and cleanup on dispose', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useTerminalStore(pinia);
    const mock = createMockBackend();
    store.bind(mock.backend);

    const s1 = await store.createSession({ id: 'term-1', cwd: '/repo/a' });
    const s2 = await store.createSession({ id: 'term-2', cwd: '/repo/b', title: '构建日志' });

    expect(s1.title).toBe('zsh');
    expect(s2.title).toBe('构建日志');

    const received: string[] = [];
    const unsub = store.subscribeOutput('term-1', (bytes) => {
      received.push(new TextDecoder().decode(bytes));
    });

    mock.emitOutput('term-1', '\x1b[36mready\x1b[0m\r\n');
    expect(received).toEqual(['\x1b[36mready\x1b[0m\r\n']);
    expect(store.readOutput('term-1')).toContain('ready');

    store.setTitle(
      'term-1',
      'C:\\Program Files\\WindowsApps\\Microsoft.PowerShell_7.7.1.0_x64__8wekyb3d8bbwe\\pwsh.exe',
    );
    expect(store.sessions['term-1'].title).toBe('pwsh');
    store.setTitle('term-1', 'npm run dev');
    expect(store.sessions['term-1'].title).toBe('npm run dev');

    await store.write('term-1', 'ls\n');
    await store.resize('term-1', 120, 40);
    expect(mock.written).toEqual([{ id: 'term-1', data: 'ls\n' }]);
    expect(mock.resized).toEqual([{ id: 'term-1', cols: 120, rows: 40 }]);

    mock.emitExit('term-1', 0);
    expect(store.sessions['term-1'].running).toBe(false);
    expect(store.sessions['term-1'].exitCode).toBe(0);

    unsub();
    await store.disposeAll();
    expect(mock.killed.sort()).toEqual(['term-1', 'term-2']);
    expect(Object.keys(store.sessions)).toHaveLength(0);
  });

  it('only registers contributions on desktop native runtime and resolves dynamic tab labels', () => {
    const pinia = createPinia();
    setActivePinia(pinia);

    expect(
      terminalContribution.create?.({ pinia, native: false, mobile: false, demo: true } as never),
    ).toBeUndefined();
    expect(
      terminalContribution.create?.({ pinia, native: true, mobile: true, demo: false } as never),
    ).toBeUndefined();

    const created = terminalContribution.create?.({
      pinia,
      native: true,
      mobile: false,
      demo: false,
    } as never);
    expect(created?.resources?.[0]?.scheme).toBe('terminal');
    expect(created?.views?.[0]?.multiInstance).toBe(true);
    expect(created?.views?.[0]?.lifetime).toBe('open');
    expect(created?.views?.[0]?.topbar).toBeUndefined();
    expect(created?.commands?.some((c) => c.id === 'terminal.new' && c.placement === 'new-tab')).toBe(true);
    expect(
      created?.agentTools?.map((tool) => ('name' in tool ? tool.name : tool.id)),
    ).toEqual([
      'terminal_list_sessions',
      'terminal_read_output',
      'terminal_create_session',
      'terminal_send_input',
    ]);
  });
});

it('rejects queued output and exit events from a closed session with a reused ID', async () => {
  const store = useTerminalStore(createPinia());
  const mock = createMockBackend();
  store.bind(mock.backend);
  await store.createSession({ id: 'reused' });
  const late = mock.listeners.get('reused')!;
  await store.closeSession('reused');
  await store.createSession({ id: 'reused' });
  late({ kind: 'output', id: 'reused', dataBase64: 'b2xk' });
  late({ kind: 'exit', id: 'reused', exitCode: 9 });
  expect(store.sessions.reused.running).toBe(true);
  expect(store.readOutput('reused')).toBe('');
  mock.emitOutput('reused', 'current');
  expect(store.readOutput('reused')).toBe('current');
  await store.disposeAll();
});

describe('terminal theme palette', () => {
  const ansiKeys = [
    'black',
    'red',
    'green',
    'yellow',
    'blue',
    'magenta',
    'cyan',
    'white',
    'brightBlack',
    'brightRed',
    'brightGreen',
    'brightYellow',
    'brightBlue',
    'brightMagenta',
    'brightCyan',
    'brightWhite',
  ] as const;

  it('provides a complete high-contrast ANSI palette and visible cursor on light backgrounds', () => {
    const theme = buildTerminalTheme({
      mode: 'light',
      background: '#ffffff',
      foreground: '#1f2328',
    });

    expect(theme.cursor).toBe('#1f2328');
    expect(theme.cursorAccent).toBe('#ffffff');

    for (const key of ansiKeys) {
      const color = theme[key];
      expect(color, `missing light ANSI color ${key}`).toBeTruthy();
      const ratio = contrastRatio(color!, theme.background!);
      expect(ratio, `low contrast for light ANSI ${key} (${color})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('provides a complete readable ANSI palette on dark backgrounds', () => {
    const theme = buildTerminalTheme({
      mode: 'dark',
      background: '#1f1f1e',
      foreground: '#d8d7d4',
    });

    expect(theme.cursor).toBe('#d8d7d4');
    expect(theme.cursorAccent).toBe('#1f1f1e');

    for (const key of ansiKeys) {
      const color = theme[key];
      expect(color, `missing dark ANSI color ${key}`).toBeTruthy();
      if (key === 'black') continue;
      const ratio = contrastRatio(color!, theme.background!);
      expect(ratio, `low contrast for dark ANSI ${key} (${color})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('infers dark palette from background luminance even when mode is omitted', () => {
    const theme = buildTerminalTheme({ background: '#18181b' });
    expect(theme.foreground).toBe('#d8d7d4');
    expect(contrastRatio(theme.brightWhite!, theme.background!)).toBeGreaterThanOrEqual(4.5);
  });
});
