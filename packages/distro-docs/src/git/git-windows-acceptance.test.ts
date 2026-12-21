// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import type { WorkspaceAdapter } from '@tano.page/protocol';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { createCapabilityBridge } from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import { DISTRO_MANIFEST_VERSION, type DistroManifest } from '@tano.page/workbench/kernel-host/factory/distro-manifest-schema';
import { tanoWorkbenchDistroManifest } from '../kernel-host/factory/distro-manifest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import {
  createWorkbenchContributionRegistry,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
import { useWorkspaceSyncArbitrator } from '@tano.page/workbench/shell/sync-backend';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { gitContribution } from './contribution';
import { useGitStore } from './store';
import type { GitSyncNativeState } from './types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }));

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_AUTHOR_NAME: 'Tano Sync',
  GIT_AUTHOR_EMAIL: 'sync@tano.local',
  GIT_COMMITTER_NAME: 'Tano Sync',
  GIT_COMMITTER_EMAIL: 'sync@tano.local',
  GIT_TERMINAL_PROMPT: '0',
};

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      env: GIT_ENV,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout: stdout.trimEnd(), stderr: '' };
  } catch (error) {
    const err = error as { stdout?: Buffer | string; stderr?: Buffer | string };
    return {
      ok: false,
      stdout: String(err.stdout ?? '').trimEnd(),
      stderr: String(err.stderr ?? '').trimEnd(),
    };
  }
}

function runGitOk(cwd: string, args: string[]): string {
  const result = runGit(cwd, args);
  if (!result.ok) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

describe('Windows local acceptance: real Git repo sync, conflict pause, and tano.git module unload/reload', () => {
  const tempDirs: string[] = [];
  const piniaList: ReturnType<typeof createPinia>[] = [];

  afterEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    for (const pinia of piniaList.splice(0)) disposePinia(pinia);
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // This integration test starts dozens of real Git processes on Windows. Keep the individual waitFor deadlines.
  it('enables sync, syncs now, pauses cleanly on real conflict without conflict markers, and preserves worktree & .git across module unload/reload', { timeout: 20_000 }, async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tano-git-accept-'));
    tempDirs.push(baseDir);

    const repoA = path.join(baseDir, 'device-a');
    const repoB = path.join(baseDir, 'device-b');
    const bareRemote = path.join(baseDir, 'remote.git');
    const syncStateFile = path.join(baseDir, 'sync-state.json');

    fs.mkdirSync(path.join(repoA, '.tano'), { recursive: true });
    fs.writeFileSync(path.join(repoA, '.tano', 'config.json'), JSON.stringify({ id: 'ws-win-accept', format: 1 }));
    fs.writeFileSync(path.join(repoA, 'note.md'), '# Windows Acceptance\n\ninitial line\n');
    runGitOk(baseDir, ['init', '--bare', '--initial-branch=main', bareRemote]);

    // Native IPC simulator backed by the REAL local Git repo on disk (mirrors Rust workspace_sync & workspace_git_query).
    const readDurableState = (): GitSyncNativeState =>
      fs.existsSync(syncStateFile)
        ? (JSON.parse(fs.readFileSync(syncStateFile, 'utf8')) as GitSyncNativeState)
        : { backend: null, lastSynced: null, message: '', conflicts: [] };
    const writeDurableState = (next: GitSyncNativeState) => {
      fs.writeFileSync(syncStateFile, JSON.stringify(next));
    };

    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === 'workspace_git_query') {
        const { kind, args } = payload as { kind: string; args: Record<string, unknown> };
        if (kind === 'status') {
          const branchRes = runGit(repoA, ['symbolic-ref', '--short', 'HEAD']);
          const porcelain = runGitOk(repoA, ['status', '--porcelain=v1', '-z']);
          const entries = porcelain
            .split('\0')
            .filter(Boolean)
            .map((row) => ({
              path: row.slice(3),
              index: row.slice(0, 1),
              worktree: row.slice(1, 2),
              originalPath: null,
            }));
          return { branch: branchRes.ok ? branchRes.stdout : null, detached: !branchRes.ok, entries };
        }
        if (kind === 'log') {
          const out = runGit(repoA, ['log', '--format=%H\x1f%an\x1f%aI\x1f%s', '--max-count', String(args.limit ?? 30)]);
          const commits = out.ok && out.stdout
            ? out.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
                const [id, author, date, subject] = line.split('\x1f');
                return { id, shortId: id!.slice(0, 7), author, date, subject };
              })
            : [];
          return { path: args.path ?? null, commits };
        }
        if (kind === 'diff') {
          const patch = runGitOk(repoA, ['diff', '--no-color', '--', String(args.path)]);
          return { path: String(args.path), staged: Boolean(args.staged), patch };
        }
      }

      if (command === 'workspace_sync') {
        const { action, remote } = (payload as { request: { action: string; remote?: string } }).request;
        const state = readDurableState();
        if (action === 'status') return state;
        if (action === 'disable') {
          const next: GitSyncNativeState = {
            ...state,
            backend: null,
            message: '同步已停用，本地文件与历史保留',
          };
          writeDurableState(next);
          return next;
        }
        if (action === 'configure') {
          if (!fs.existsSync(path.join(repoA, '.git'))) {
            runGitOk(repoA, ['init', '-b', 'main']);
          }
          const existing = runGit(repoA, ['remote', 'get-url', 'origin']);
          if (!existing.ok) {
            runGitOk(repoA, ['remote', 'add', 'origin', remote!]);
          }
          const next: GitSyncNativeState = {
            ...state,
            backend: 'git',
            message: 'Git 同步已启用',
          };
          writeDurableState(next);
          return next;
        }
        if (action === 'run') {
          runGitOk(repoA, ['add', '--all', '--', '.']);
          const diffCached = runGit(repoA, ['diff', '--cached', '--quiet']);
          const hasHead = runGit(repoA, ['rev-parse', '--verify', 'HEAD']).ok;
          if (!hasHead || !diffCached.ok) {
            runGitOk(repoA, ['commit', '--no-verify', '-m', 'chore(sync): save workspace changes']);
          }
          const head = runGitOk(repoA, ['rev-parse', 'HEAD']);
          const advertised = runGitOk(repoA, ['ls-remote', '--heads', 'origin', 'refs/heads/main']);
          if (advertised) {
            runGitOk(repoA, ['fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main']);
            const remoteHead = runGitOk(repoA, ['rev-parse', 'refs/remotes/origin/main']);
            if (head !== remoteHead) {
              const mergeTree = runGit(repoA, ['merge-tree', '--write-tree', '--name-only', head, remoteHead]);
              if (!mergeTree.ok) {
                const lines = mergeTree.stdout.split(/\r?\n/);
                const conflictPaths = lines.slice(1).filter((line) => line && !line.startsWith('CONFLICT'));
                const next: GitSyncNativeState = {
                  ...state,
                  conflicts: conflictPaths.length ? conflictPaths : ['note.md'],
                  message: '两端修改重叠。已保留本地提交和远端历史，未改写工作文件；请在 Git 中解决后重试',
                };
                writeDurableState(next);
                return next;
              }
            }
          }
          runGitOk(repoA, ['push', '--no-verify', 'origin', 'HEAD:refs/heads/main']);
          const next: GitSyncNativeState = {
            backend: 'git',
            lastSynced: Date.now(),
            message: '文件已同步',
            conflicts: [],
          };
          writeDurableState(next);
          return next;
        }
      }
      return null;
    });

    // Wire a desktop adapter reading/writing real disk files in repoA.
    const baseAdapter = new DemoAdapter({ files: { 'note.md': fs.readFileSync(path.join(repoA, 'note.md'), 'utf8') } });
    const adapter: WorkspaceAdapter = Object.assign(Object.create(Object.getPrototypeOf(baseAdapter)), baseAdapter, {
      mode: 'desktop' as const,
      async write(relPath: string, content: string, baseHash: string) {
        const result = await baseAdapter.write(relPath, content, baseHash);
        fs.writeFileSync(path.join(repoA, relPath), content, 'utf8');
        return result;
      },
    });

    const pinia = configureWorkbench(createPinia(), { adapter, native: true, mobile: false });
    piniaList.push(pinia);
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();
    await store.openWorkspace(repoA);
    const noteFile = store.workspace!.files.find((item) => item.path === 'note.md')!;
    await store.openFile(noteFile);

    const kernel = createKernel();
    const registry = createWorkbenchContributionRegistry();
    const context: FactoryContributionContext = { pinia, store, native: true, mobile: false };
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: [...factoryCapabilityNames, 'workspace.session'],
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry);
        ctx.provide('workspace.session', {});
      },
    });

    const gitEntry = tanoWorkbenchDistroManifest.modules.find((entry) => entry.id === 'tano.git')!;
    const manifest: DistroManifest = {
      manifestVersion: DISTRO_MANIFEST_VERSION,
      id: 'tano.git-win-accept',
      name: 'Git Windows Acceptance',
      version: '1.0.0',
      shell: ['tano.workbench'],
      modules: [gitEntry],
    };

    const loader = createFactoryModuleLoader(kernel, registry, context, {
      manifest,
      loaders: { 'tano.git': async () => gitContribution },
      capabilityBridge: createCapabilityBridge(),
      onError: vi.fn(),
    });
    await loader.start();

    const arbitrator = useWorkspaceSyncArbitrator(pinia);
    const git = useGitStore(pinia);
    const wsId = store.workspace!.id;

    // 1. Enable sync against real bare remote on Windows
    const enabled = await arbitrator.enable(wsId, 'git', { remote: bareRemote });
    expect(enabled.backend).toBe('git');
    expect(enabled.message).toBe('文件已同步');
    expect(runGitOk(repoA, ['remote', 'get-url', 'origin'])).toBe(bareRemote);

    // 2. Edit document & Sync Now
    store.edit('# Windows Acceptance\n\nsynced from device A\n');
    const synced = await arbitrator.syncNow(wsId, 'git');
    expect(synced.message).toBe('文件已同步');
    expect(fs.readFileSync(path.join(repoA, 'note.md'), 'utf8')).toBe('# Windows Acceptance\n\nsynced from device A\n');

    // 3. Create real overlapping conflict via second clone (`device-b`), then Sync Now -> pauses cleanly
    runGitOk(baseDir, ['clone', bareRemote, repoB]);
    fs.writeFileSync(path.join(repoB, 'note.md'), '# Windows Acceptance\n\nconflict from device B\n');
    runGitOk(repoB, ['add', 'note.md']);
    runGitOk(repoB, ['commit', '-m', 'device B edit']);
    runGitOk(repoB, ['push', 'origin', 'HEAD:refs/heads/main']);

    store.edit('# Windows Acceptance\n\nconflict from device A\n');
    const conflicted = await arbitrator.syncNow(wsId, 'git');
    expect(conflicted.conflicts).toContain('note.md');
    expect(fs.readFileSync(path.join(repoA, 'note.md'), 'utf8')).toBe('# Windows Acceptance\n\nconflict from device A\n');
    expect(fs.readFileSync(path.join(repoA, 'note.md'), 'utf8')).not.toContain('<<<<<<<');
    expect(fs.existsSync(path.join(repoA, '.git', 'MERGE_HEAD'))).toBe(false);

    // Snapshot .git state before unloading tano.git
    const headBeforeUnload = runGitOk(repoA, ['rev-parse', 'HEAD']);
    const remoteBeforeUnload = runGitOk(repoA, ['remote', 'get-url', 'origin']);

    // 4. Unload tano.git module -> worktree files & .git state completely untouched; editing continues
    await loader.unload('tano.git');
    expect(git.started).toBe(false);
    expect(arbitrator.hasAvailableBackend(wsId)).toBe(false);
    expect(runGitOk(repoA, ['rev-parse', 'HEAD'])).toBe(headBeforeUnload);
    expect(runGitOk(repoA, ['remote', 'get-url', 'origin'])).toBe(remoteBeforeUnload);

    store.edit('# Windows Acceptance\n\nedited while git module disabled\n');
    await store.flush();
    expect(fs.readFileSync(path.join(repoA, 'note.md'), 'utf8')).toBe('# Windows Acceptance\n\nedited while git module disabled\n');

    // 5. Re-enable tano.git -> rebuilds repo & durable conflict state cleanly
    await loader.load('tano.git');
    const reloaded = useGitStore(pinia);
    expect(reloaded).not.toBe(git);
    expect(git.started).toBe(false);
    await vi.waitFor(() => {
      expect(reloaded.status.branch).toBe('main');
      expect(reloaded.syncState.backend).toBe('git');
      expect(reloaded.syncState.conflicts).toContain('note.md');
    });
    expect(runGitOk(repoA, ['rev-parse', 'HEAD'])).toBe(headBeforeUnload);
    expect(runGitOk(repoA, ['remote', 'get-url', 'origin'])).toBe(remoteBeforeUnload);

    await loader.stop();
    store.dispose();
  });
});
