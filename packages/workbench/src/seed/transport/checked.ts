// SPDX-License-Identifier: Apache-2.0
import type { ReadOnlyReply, ReadOnlySession } from './index';

/** Audit outside the Worker. Do not expose the literal until a second FLAGS
 * command has verified the identity and the original Seen state. */
export function checkedSession(session: ReadOnlySession, uid: number, signal: AbortSignal,
  report: (state: 'checking' | 'verified' | 'failed') => void): ReadOnlySession {
  let closing: Promise<void> | undefined;
  function revoke() {
    return closing ??= session.revoke();
  }
  function assertLive() {
    signal.throwIfAborted();
    if (closing) throw new Error('只读授权已失效');
  }
  return {
    revoke,
    async request(input) {
      assertLive();
      if (input.op !== 'peek') {
        const result = await session.request(input);
        assertLive();
        return result;
      }
      report('checking');
      try {
        const { uidValidity } = input;
        const seen = (reply: ReadOnlyReply) => {
          if (reply.uid !== uid || reply.uidValidity !== uidValidity || !Array.isArray(reply.flags)) throw new Error();
          return reply.flags.some(flag => flag.toLowerCase() === '\\seen');
        };
        const flags = { op: 'flags', uid, uidValidity } as const;
        if (input.uid !== uid) throw new Error();
        const before = seen(await session.request(flags));
        assertLive();
        const body = await session.request(input);
        assertLive();
        const after = seen(await session.request(flags));
        assertLive();
        if (before !== after || before !== seen(body) || !body.bodyBase64) throw new Error();
        report('verified');
        return body;
      } catch {
        const cancelled = signal.aborted || !!closing;
        if (!cancelled) report('failed');
        await revoke();
        if (cancelled) assertLive();
        throw new Error('无法核验已读标志');
      }
    },
  };
}
