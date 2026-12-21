// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

export async function watchOpen(file) {
  const py = fileURLToPath(new URL('./watch-open.py', import.meta.url));
  const child = spawn('python', ['-u', py, file], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exit = once(child, 'close').catch(() => [-1]);
  child.stdin.on('error', () => {}); // A premature exit fails the handshake below.
  if ((await lines.next()).value !== 'armed') {
    child.kill();
    throw new Error('Could not arm the file oplock');
  }
  return async () => {
    child.stdin.end('control\n');
    if ((await lines.next()).value !== 'verified' || (await exit)[0] !== 0) {
      child.kill();
      throw new Error('External file opened or observation failed');
    }
  };
}
