// SPDX-License-Identifier: Apache-2.0
// Observe only the child tree of this test's dedicated app. Kill only the
// ChildProcess we spawned. An orphan is a failure, never a cleanup target.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

function children(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const script = `
    $ErrorActionPreference='Stop'
    function Get-FixtureChildren([uint32]$Parent) {
      foreach ($p in Get-CimInstance Win32_Process -Filter "ParentProcessId = $Parent") {
        $p.ProcessId
        Get-FixtureChildren $p.ProcessId
      }
    }
    Get-FixtureChildren ${pid}
  `;
  const output = execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script],
    { windowsHide:true,encoding:'utf8',timeout:15000 });
  const ids = output.trim().split(/\s+/).map(Number);
  assert.ok(ids.length && ids.every(n=>Number.isSafeInteger(n) && n>0));
  return ids;
}

export async function reusable(port) {
  const check = createServer();
  check.listen(port,'127.0.0.1');
  await once(check,'listening');
  await new Promise(resolve=>check.close(resolve));
}

export async function crashFixture(app, port) {
  assert.equal(app.exitCode,null);
  const ids = children(app.pid);
  const exit = once(app,'exit');
  assert.ok(app.kill('SIGKILL'));
  await exit;
  await reusable(port);
  const alive = pid => {
    try { process.kill(pid,0); return true; }
    catch (error) { if (error.code==='ESRCH') return false; throw error; }
  };
  for (let i=0; i<150 && ids.some(alive); i++) await delay(100);
  assert.equal(ids.filter(alive).length,0,'a child of the isolated fixture survived');
  console.log('abrupt exit released',port,'observed children exited',ids.length);
}
