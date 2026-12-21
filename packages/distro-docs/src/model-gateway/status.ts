// SPDX-License-Identifier: Apache-2.0
// The trusted dialog keeps the native management payload. Never forward it
// wholesale to a sandbox view, a rewritten panel, or the harness.
export interface NativeStatus {
  running: boolean;
  aliases: string[];
  routes: { alias: string; strategy: string; protocols: string[]; lastMatch: null | { id: string; reason: string } }[];
  connections: { id: string; health: string; calls: number; reserved: number; reportedTokens: number; unreported: number }[];
  clients: { id: string; remaining: number; aliases: string[] }[];
}

export function panelStatus(state: NativeStatus) {
  const names = new Map(state.connections.map(({ id }, index) => [id, String(index + 1)]));
  return {
    running: state.running,
    routes: state.routes.map(({ strategy, protocols, lastMatch }, index) => ({
      alias: String(index + 1), strategy, protocols,
      lastMatch: lastMatch ? { id: names.get(lastMatch.id), reason: lastMatch.reason } : null,
    })),
    connections: state.connections.map(({ id, health, calls, reserved, reportedTokens, unreported }) =>
      ({ id: names.get(id), health, calls, reserved, reportedTokens, unreported })),
    clients: state.clients.length,
  };
}
