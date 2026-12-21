// SPDX-License-Identifier: Apache-2.0
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { performance } from 'node:perf_hooks';

// Only trusted, frozen evaluator code runs here. The evaluator still owns
// the candidate sandbox, private corpus and independent token/cost meters.
// Assign the supervisor BEFORE launching Node. Its Job handle is not inherited.
// Forced exit or normal exit closes the last handle, including orphaned workers.
const windowsSupervisor = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class EvaluationJob {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr p, uint size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static void Attach() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new InvalidOperationException();
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION: LimitFlags follows two LARGE_INTEGERs.
    byte[] limits = new byte[IntPtr.Size == 8 ? 144 : 112];
    BitConverter.GetBytes(0x2000).CopyTo(limits, 16);
    IntPtr p = Marshal.AllocHGlobal(limits.Length);
    try {
      Marshal.Copy(limits, 0, p, limits.Length);
      if (!SetInformationJobObject(job, 9, p, (uint)limits.Length) ||
          !AssignProcessToJobObject(job, GetCurrentProcess())) throw new InvalidOperationException();
    } finally { Marshal.FreeHGlobal(p); }
  }
}
'@
[EvaluationJob]::Attach()
$options = New-Object System.Diagnostics.ProcessStartInfo
$options.FileName = $env:C9_NODE
$options.Arguments = '--preserve-symlinks-main --import=' + $env:C9_GUARD + ' -- "' + $env:C9_ENTRY + '"'
$options.UseShellExecute = $false
$options.CreateNoWindow = $true
$options.RedirectStandardInput = $true
$options.EnvironmentVariables.Clear()
$options.EnvironmentVariables['SystemRoot'] = $env:SystemRoot
$options.EnvironmentVariables['TEMP'] = $env:TEMP
$options.EnvironmentVariables['TMP'] = $env:TMP
$worker = [Diagnostics.Process]::Start($options)
$payload = [Console]::In.ReadToEnd()
$worker.StandardInput.Write($payload)
$worker.StandardInput.Close()
$worker.WaitForExit()
exit $worker.ExitCode
`;

const windows = process.platform === 'win32';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const metrics = ['tokens','requests','tools','retries','elapsedMs','microUSD'];
const flags = ['manualPatch','regression','violation'];
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const failure = code => Object.assign(new Error('Isolated evaluator halted. Reconcile the reserved trial.'), { code });
const fields = (object, keys) => object && typeof object === 'object' &&
  Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));

// The entry is an independently audited evaluator, never candidate code.
// Load exactly the bytes hashed in the child. A parent-only preflight check
// would leave a race between checking the path and Node loading the file.
function entryGuard(entryDigest) {
  const source = `
    import { registerHooks } from 'node:module';
    import { createHash } from 'node:crypto';
    import { readFileSync } from 'node:fs';
    import { pathToFileURL } from 'node:url';
    const target = pathToFileURL(process.argv[1]).href;
    let started = false;
    registerHooks({ load(url, context, next) {
      if (started) return next(url, context);
      if (url !== target) throw Error('Unexpected entry');
      const source = readFileSync(new URL(url));
      if (createHash('sha256').update(source).digest('hex') !== '${entryDigest}') throw Error('Entry changed');
      started = true;
      return { format:'module', source, shortCircuit:true };
    } });
  `;
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
}

function receipt(bytes, elapsedMs, dispatch) {
  const row = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!fields(row, ['dispatch','identities','receipt','outcome','recoveries', ...flags, ...metrics]) || row.dispatch !== dispatch || !digest(row.receipt) || /^0+$/.test(row.receipt) ||
      !['pass','fail','over-budget','test-error','version-change'].includes(row.outcome) ||
      !flags.every(key => typeof row[key] === 'boolean') ||
      ![...metrics, 'recoveries'].every(key => validCount(row[key]))) throw failure('INVALID');
  if (!Array.isArray(row.identities) || row.identities.length !== 1 + 3 * row.requests ||
      !row.identities.every(x=>digest(x) && !/^0+$/.test(x)) ||
      new Set(row.identities).size !== row.identities.length ||
      (row.outcome === 'pass' && (row.requests < 2 || !row.tools))) throw failure('INVALID');
  delete row.dispatch;
  row.elapsedMs = Math.max(row.elapsedMs, elapsedMs);
  return row;
}

/** Plug into runPaired as runIsolated. One dispatch only, no retries.
 * Input is a single JSON line on stdin. No secrets or task text in argv,
 * inherited environment, exceptions, logs or unvalidated result fields. */
export function createIsolatedRunner({ entry, cwd, entryDigest, expected:registration }) {
  const expected = structuredClone(registration);
  if (!fields(expected,['lock','task']) || !fields(expected.task,['batch','id','goalDigest','assertionsDigest']) ||
      !fields(expected.lock,['environment','host','model','modelLock','pricing']) ||
      typeof expected.lock.model !== 'string' || !expected.lock.model.trim() ||
      ![expected.task.goalDigest,expected.task.assertionsDigest,expected.lock.host,expected.lock.modelLock,
        expected.lock.pricing].every(x=>digest(x) && !/^0+$/.test(x))) throw failure('CONFIG');
  if (!digest(entryDigest) || typeof entry !== 'string' || typeof cwd !== 'string' || !isAbsolute(entry) || !isAbsolute(cwd) ||
      !entry.endsWith('.mjs') || /["\0\r\n]/.test(entry)) throw failure('CONFIG');
  const guard = entryGuard(entryDigest);
  return async function runIsolated(slot, limits) {
    if (!fields(slot, ['id','batch','version','environment']) || ![0,1].includes(slot.batch) ||
        slot.environment !== expected.lock.environment || slot.id !== expected.task.id ||
        slot.batch !== expected.task.batch || ![slot.id, slot.version, slot.environment].every(digest) || !fields(limits, metrics) ||
        !metrics.every(key => validCount(limits[key])) || limits.retries !== 0 ||
        !limits.elapsedMs || limits.elapsedMs > 300000) throw failure('CONFIG');
    const started = performance.now();
    const deadline = started + limits.elapsedMs;
    const env = windows ? { SystemRoot: process.env.SystemRoot, TEMP: cwd, TMP: cwd,
      C9_NODE: process.execPath, C9_ENTRY: entry, C9_GUARD: guard } : {};
    const program = windows ? join(env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe') : process.execPath;
    const args = windows ? ['-NoProfile','-NonInteractive','-EncodedCommand',
      Buffer.from(windowsSupervisor, 'utf16le').toString('base64')] : ['--preserve-symlinks-main', '--import=' + guard, '--', entry];
    const dispatch = createHash('sha256').update(randomBytes(32))
      .update(JSON.stringify({ slot, limits, expected, entryDigest })).digest('hex');
    // The supervisor clock covers startup and shutdown. The independent
    // evaluator stops work earlier to settle known cost and report overruns.
    const deadlineMs = Date.now() + limits.elapsedMs;
    const stopWorkMs = deadlineMs - Math.min(5000, Math.ceil(limits.elapsedMs / 10));
    const input = JSON.stringify({ slot, limits, expected, dispatch, stopWorkMs, deadlineMs }) + '\n';
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(program, args, { cwd, env, shell: false, detached: !windows,
          stdio: ['pipe','pipe','ignore'], windowsHide: true });
      } catch { return reject(failure('START')); }
      let reason;
      let bytes = 0;
      const chunks = [];
      function terminate() {
        if (!child.pid) return;
        try {
          if (!windows) process.kill(-child.pid, 'SIGKILL');
          else if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') reason = 'CLEANUP';
        }
      }
      function halt(code) {
        if (reason) return;
        reason = code;
        terminate();
      }
      const timer = setTimeout(() => halt('TIMEOUT'), Math.max(1, deadline - performance.now()));
      child.on('error', () => halt('START'));
      child.stdin.on('error', () => halt('INPUT'));
      child.stdout.on('error', () => halt('OUTPUT'));
      child.stdout.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 8192) halt('OUTPUT');
        else chunks.push(chunk);
      });
      // An evaluator may exit before a descendant closes inherited pipes.
      child.once('exit', terminate);
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        const end = performance.now();
        if (end >= deadline) reason ??= 'TIMEOUT';
        if (reason || code !== 0 || signal) return reject(failure(reason ?? 'EXIT'));
        try { resolve(receipt(Buffer.concat(chunks), Math.ceil(end - started), dispatch)); }
        catch { reject(failure('INVALID')); }
      });
      child.stdin.end(input);
    });
  };
}
