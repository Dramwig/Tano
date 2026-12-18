// SPDX-License-Identifier: Apache-2.0
import { createNativeChannel } from '@tano.page/workbench/platform/native-bridge';
import type {
  TerminalBackend,
  TerminalEvent,
  TerminalNativeInvoke,
  TerminalSessionSummary,
} from './types';

export function createNativeTerminalBackend(invoke: TerminalNativeInvoke): TerminalBackend {
  return {
    async spawn(options, onEvent) {
      const channel = createNativeChannel<TerminalEvent>();
      channel.onmessage = onEvent;
      return invoke<TerminalSessionSummary>('terminal_spawn', {
        id: options.id,
        cwd: options.cwd,
        shell: options.shell,
        cols: options.cols,
        rows: options.rows,
        onEvent: channel,
      });
    },
    write(id, data) {
      return invoke<void>('terminal_write', { id, data });
    },
    resize(id, cols, rows) {
      return invoke<void>('terminal_resize', { id, cols, rows });
    },
    kill(id) {
      return invoke<void>('terminal_kill', { id });
    },
    list() {
      return invoke<TerminalSessionSummary[]>('terminal_list');
    },
  };
}
