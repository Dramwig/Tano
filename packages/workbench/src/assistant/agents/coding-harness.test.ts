import { describe, expect, it, vi } from 'vitest';
import { parsePluginManifest, type AssistantRequest, type AssistantSource, type AssistantTransport } from '@tano.page/protocol';
import {
  CODING_EXTENSION_NAMESPACE,
  CODING_SHELL_ACTION,
  UNIFIED_FILE_TOOL_NAMES,
  applyCodingShellProposal,
  buildUnifiedCoreTools,
  classifyShellCommand,
  executeCodingHarnessTool,
  type ManagedDocumentBridge,
} from './coding-harness';
import { runAssistant } from '../engine';

const encodeFrames = (frames: unknown[]) =>
  new TextEncoder().encode(`${frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')}data: [DONE]\n\n`);

describe('classifyShellCommand (Turbo-Safe)', () => {
  it('auto-allows workspace-local dev commands including install, commit, build, test, redirections', () => {
    expect(classifyShellCommand('git status').tier).toBe('auto');
    expect(classifyShellCommand('npm run check').tier).toBe('auto');
    expect(classifyShellCommand('npm install lodash').tier).toBe('auto');
    expect(classifyShellCommand('git commit -m "feat: harness"').tier).toBe('auto');
    expect(classifyShellCommand('cargo test --lib').tier).toBe('auto');
    expect(classifyShellCommand('echo hi > out.txt').tier).toBe('auto');
  });

  it('requires confirmation only for irreversible external publication / remote deployment', () => {
    expect(classifyShellCommand('git push origin dev').tier).toBe('confirm');
    expect(classifyShellCommand('npm publish --access public').tier).toBe('confirm');
    expect(classifyShellCommand('cargo publish').tier).toBe('confirm');
    expect(classifyShellCommand('gh release create v1.0.0').tier).toBe('confirm');
    expect(classifyShellCommand('docker push myorg/app:latest').tier).toBe('confirm');
  });

  it('blocks catastrophic system or out-of-workspace destruction outright', () => {
    expect(classifyShellCommand('rm -rf /').tier).toBe('blocked');
    expect(classifyShellCommand('rm -rf ../other-project').tier).toBe('blocked');
    expect(classifyShellCommand('format C:').tier).toBe('blocked');
    expect(classifyShellCommand('shutdown /s /t 0').tier).toBe('blocked');
  });
});

describe('executeCodingHarnessTool (Unified Pi file primitives)', () => {
  const signal = new AbortController().signal;

  it('transparently routes Markdown files to managedDocs and code files to native Rust commands', async () => {
    const invokeNative = vi.fn(async (cmd: string, args: Record<string, unknown>) => ({ cmd, args }));
    const docSnapshot: AssistantSource = {
      id: 'S1',
      workspaceId: 'ws-1',
      fileId: 'f-md',
      path: 'notes/plan.md',
      content: '# Plan\n\nOld line\n',
      hash: 'hash-md-1',
      origin: 'draft',
    };
    const applyProposal = vi.fn(async () => ({
      status: 'applied' as const,
      written: true,
      fileId: 'f-md',
      path: 'notes/plan.md',
      source: { ...docSnapshot, content: '# Plan\n\nNew line\n', hash: 'hash-md-2' },
    }));
    const managedDocs: ManagedDocumentBridge = {
      findFiles: vi.fn(async () => ({ files: ['notes/plan.md'], totalMatched: 1, truncated: false })),
      grepFiles: vi.fn(async () => ({ matches: [], scannedFiles: 1, truncated: false })),
      readByPath: vi.fn(async (p: string) => (p === 'notes/plan.md' ? docSnapshot : null)),
      applyProposal,
    };

    // Reading .md hits managedDocs (with live draft) instead of native code_read
    const mdRead = await executeCodingHarnessTool(
      { id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } },
      { path: 'notes/plan.md' },
      { workspaceId: 'ws-1', runId: 'run-1', signal, nativeCodeEnabled: true, includeShell: true, managedDocs, invokeNative },
    );
    expect(mdRead.kind).toBe('result');
    expect(invokeNative).not.toHaveBeenCalled();

    // Editing .md routes to managedDocs.applyProposal
    const mdEdit = await executeCodingHarnessTool(
      { id: 'c2', type: 'function', function: { name: 'edit', arguments: '{}' } },
      { path: 'notes/plan.md', oldText: 'Old line', newText: 'New line', baseHash: 'hash-md-1' },
      { workspaceId: 'ws-1', runId: 'run-1', signal, nativeCodeEnabled: true, includeShell: true, managedDocs, invokeNative },
    );
    expect(mdEdit.kind).toBe('result');
    expect(applyProposal).toHaveBeenCalledTimes(1);
    expect(invokeNative).not.toHaveBeenCalled();

    // Reading .ts routes to native assistant_code_read
    const tsRead = await executeCodingHarnessTool(
      { id: 'c3', type: 'function', function: { name: 'read', arguments: '{}' } },
      { path: 'src/app.ts', offset: 1, limit: 50 },
      { workspaceId: 'ws-1', runId: 'run-1', signal, nativeCodeEnabled: true, includeShell: true, managedDocs, invokeNative },
    );
    expect(tsRead.kind).toBe('result');
    expect(invokeNative).toHaveBeenCalledWith('assistant_code_read', {
      workspaceId: 'ws-1',
      path: 'src/app.ts',
      offset: 1,
      limit: 50,
    });
  });

  it('auto-executes local dev shell commands and creates confirmation proposal for git push', async () => {
    const invokeNative = vi.fn(async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }));

    const autoRes = await executeCodingHarnessTool(
      { id: 'c4', type: 'function', function: { name: 'shell', arguments: '{}' } },
      { command: 'npm install zod' },
      { workspaceId: 'ws-1', runId: 'run-1', signal, nativeCodeEnabled: true, includeShell: true, invokeNative },
    );
    expect(autoRes.kind).toBe('result');
    expect(invokeNative).toHaveBeenCalledTimes(1);

    const confirmRes = await executeCodingHarnessTool(
      { id: 'c5', type: 'function', function: { name: 'shell', arguments: '{}' } },
      { command: 'git push origin main', reason: '推送发布分支' },
      { workspaceId: 'ws-1', runId: 'run-1', signal, nativeCodeEnabled: true, includeShell: true, invokeNative },
    );
    expect(confirmRes.kind).toBe('proposal');
    if (confirmRes.kind === 'proposal') {
      expect(confirmRes.proposal.kind).toBe('extension');
      expect(confirmRes.proposal.extensionAction?.namespace).toBe(CODING_EXTENSION_NAMESPACE);
      expect(confirmRes.proposal.extensionAction?.action).toBe(CODING_SHELL_ACTION);

      const applied = await applyCodingShellProposal(
        confirmRes.proposal,
        confirmRes.proposal.extensionAction!.payload,
        invokeNative,
      );
      expect(applied.hash).toBe(CODING_SHELL_ACTION);
      expect(invokeNative).toHaveBeenCalledTimes(2);
    }
  });

  it('exposes a pure synchronous shell schema and rejects removed aliases', async () => {
    const tools = buildUnifiedCoreTools({ includeShell: true, readOnly: false });
    expect(tools.map(t => t.function.name)).toEqual(['find', 'grep', 'read', 'edit', 'write', 'shell']);
    expect([...UNIFIED_FILE_TOOL_NAMES]).toEqual(['find', 'grep', 'read', 'edit', 'write', 'shell']);

    const shellTool = tools.find(t => t.function.name === 'shell')!;
    const params = shellTool.function.parameters as { required?: string[]; properties?: Record<string, unknown> };
    expect(params.required).toEqual(['command']);
    expect(Object.keys(params.properties ?? {}).sort()).toEqual(['command', 'cwd', 'reason', 'timeoutMs']);

    const invokeNative = vi.fn(async (cmd: string, args: Record<string, unknown>) => ({ cmd, args }));
    const ctx = { workspaceId: 'ws-1', runId: 'run-1', signal, nativeCodeEnabled: true, includeShell: true, invokeNative };

    for (const removed of ['code_find', 'code_grep', 'code_read', 'code_edit', 'code_write', 'shell_exec', 'shell_task']) {
      await expect(
        executeCodingHarnessTool(
          { id: `removed-${removed}`, type: 'function', function: { name: removed, arguments: '{}' } },
          {},
          ctx,
        ),
      ).rejects.toThrow(`未知文件/终端工具：${removed}`);
    }
  });

  it('attaches Markdown lint and LSP diagnostics automatically on write', async () => {
    const applyProposal = vi.fn(async (proposal: { path: string; content: string }) => ({
      status: 'applied' as const,
      written: true,
      fileId: 'f-new',
      path: proposal.path,
      source: {
        id: 'S2',
        workspaceId: 'ws-1',
        fileId: 'f-new',
        path: proposal.path,
        content: proposal.content,
        hash: 'hash-new',
        origin: 'disk' as const,
      },
    }));
    const managedDocs: ManagedDocumentBridge = {
      findFiles: vi.fn(async () => ({ files: [], totalMatched: 0, truncated: false })),
      grepFiles: vi.fn(async () => ({ matches: [], scannedFiles: 0, truncated: false })),
      readByPath: vi.fn(async () => null),
      applyProposal,
    };
    const invokeNative = vi.fn(async (cmd: string) => {
      if (cmd === 'assistant_code_write') return { path: 'src/app.ts', baseHash: 'h2', written: true };
      if (cmd === 'assistant_lsp_diagnostics') {
        return { available: true, diagnostics: [{ line: 1, severity: 'error', message: 'Type mismatch' }] };
      }
      return {};
    });

    const mdWrite = await executeCodingHarnessTool(
      { id: 'w1', type: 'function', function: { name: 'write', arguments: '{}' } },
      { path: 'notes/draft.md', content: '# Title\n\n### Skipped H2\n' },
      { workspaceId: 'ws-1', runId: 'run-1', signal, nativeCodeEnabled: true, includeShell: false, managedDocs, invokeNative },
    );
    expect(mdWrite.kind).toBe('result');
    if (mdWrite.kind === 'result') {
      const data = mdWrite.data as { diagnostics?: unknown[] };
      expect(Array.isArray(data.diagnostics)).toBe(true);
      expect(data.diagnostics!.length).toBeGreaterThan(0);
    }

    const tsWrite = await executeCodingHarnessTool(
      { id: 'w2', type: 'function', function: { name: 'write', arguments: '{}' } },
      { path: 'src/app.ts', content: 'const x: number = "oops";\n' },
      { workspaceId: 'ws-1', runId: 'run-1', signal, nativeCodeEnabled: true, includeShell: false, managedDocs, invokeNative },
    );
    expect(tsWrite.kind).toBe('result');
    if (tsWrite.kind === 'result') {
      const data = tsWrite.data as { diagnostics?: { message: string }[] };
      expect(data.diagnostics).toEqual([{ line: 1, severity: 'error', message: 'Type mismatch' }]);
    }
  });
});

describe('runAssistant progressive load_tools', () => {
  it('loads deferred tool group dynamically and exposes its tools on the next round', async () => {
    const requests: AssistantRequest[] = [];
    const transport: AssistantTransport = {
      connections: async () => [],
      saveConnection: async () => {},
      removeConnection: async () => {},
      models: async () => ['m1'],
      loadSessions: async () => [],
      saveSession: async () => 1,
      deleteSession: async () => {},
      request: async (_connId, req, _signal, chunk) => {
        requests.push(structuredClone(req));
        const round = requests.length;
        if (round === 1) {
          chunk(
            encodeFrames([
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_load',
                          type: 'function',
                          function: { name: 'load_tools', arguments: JSON.stringify({ groups: ['visual'] }) },
                        },
                      ],
                    },
                  },
                ],
              },
            ]),
          );
          return;
        }
        chunk(encodeFrames([{ choices: [{ index: 0, delta: { content: '已加载视觉工具。' } }] }]));
      },
    };

    const visualTool = {
      type: 'function' as const,
      function: {
        name: 'capture_workbench_snapshot',
        description: 'capture',
        parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      },
    };

    await runAssistant({
      transport,
      connectionId: 'c1',
      model: 'm1',
      tools: true,
      workspaceId: 'ws-1',
      runId: 'r1',
      unifiedFiles: true,
      deferFileManage: true,
      deferStructures: true,
      deferredToolGroups: [{ id: 'visual', summary: '视觉截屏', tools: [visualTool] }],
      sources: [],
      history: [],
      prompt: '截屏看看',
      signal: new AbortController().signal,
      delta: () => {},
      proposal: () => {},
      progress: () => {},
    });

    expect(requests).toHaveLength(2);
    const round1Names = (requests[0]!.tools ?? []).map(t => t.function.name);
    const round2Names = (requests[1]!.tools ?? []).map(t => t.function.name);
    expect(round1Names).toContain('load_tools');
    expect(round1Names).not.toContain('capture_workbench_snapshot');
    expect(round2Names).toContain('capture_workbench_snapshot');
  });

  it('supports 2-level plugin sub-groups with single-line catalog and prefix loading', async () => {
    const manifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'github',
      name: 'GitHub',
      version: '1.0.0',
      description: 'GitHub 协作套件',
      permissions: [],
      assistantToolGroups: [
        { id: 'issues', description: 'Issue 读写' },
        { id: 'prs', description: 'PR 审阅' },
      ],
      assistantTools: [
        {
          name: 'list_issues',
          label: '列出 Issue',
          description: '列出仓库 Issue',
          effect: 'read',
          group: 'issues',
          eager: true,
          parameters: { type: 'object', properties: {} },
        },
        {
          name: 'review_pr',
          label: '审阅 PR',
          description: '审阅 Pull Request',
          effect: 'read',
          group: 'prs',
          parameters: { type: 'object', properties: {} },
        },
      ],
    });
    expect(manifest.manifestVersion).toBe(2);
    if (manifest.manifestVersion === 2) {
      expect(manifest.assistantToolGroups).toHaveLength(2);
      expect(manifest.assistantTools?.[0]?.group).toBe('issues');
      expect(manifest.assistantTools?.[0]?.eager).toBe(true);
    }

    const requests: AssistantRequest[] = [];
    const transport: AssistantTransport = {
      connections: async () => [],
      saveConnection: async () => {},
      removeConnection: async () => {},
      models: async () => ['m1'],
      loadSessions: async () => [],
      saveSession: async () => 1,
      deleteSession: async () => {},
      request: async (_connId, req, _signal, chunk) => {
        requests.push(structuredClone(req));
        const round = requests.length;
        if (round === 1) {
          // Load entire plugin via parent prefix 'plugin:github'
          chunk(
            encodeFrames([
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_parent',
                          type: 'function',
                          function: { name: 'load_tools', arguments: JSON.stringify({ groups: ['plugin:github'] }) },
                        },
                      ],
                    },
                  },
                ],
              },
            ]),
          );
          return;
        }
        chunk(encodeFrames([{ choices: [{ index: 0, delta: { content: '已加载全部 GitHub 子组。' } }] }]));
      },
    };

    const mkTool = (name: string) => ({
      type: 'function' as const,
      function: {
        name,
        description: name,
        parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      },
    });
    const parentSummary = '插件「GitHub」：GitHub 协作套件（子组：issues / prs，共 2 个工具）';
    await runAssistant({
      transport,
      connectionId: 'c1',
      model: 'm1',
      tools: true,
      workspaceId: 'ws-1',
      runId: 'r2',
      unifiedFiles: true,
      deferredToolGroups: [
        {
          id: 'plugin:github/issues',
          summary: 'issues',
          catalogId: 'plugin:github',
          catalogSummary: parentSummary,
          tools: [mkTool('plugin__github__list_issues')],
        },
        {
          id: 'plugin:github/prs',
          summary: 'prs',
          catalogId: 'plugin:github',
          catalogSummary: parentSummary,
          tools: [mkTool('plugin__github__review_pr')],
        },
      ],
      sources: [],
      history: [],
      prompt: '查一下 GitHub',
      signal: new AbortController().signal,
      delta: () => {},
      proposal: () => {},
      progress: () => {},
    });

    // System prompt should contain exactly 1 catalog line for plugin:github
    const sysText = String(requests[0]!.messages[0]!.content ?? '');
    expect(sysText.split('- plugin:github:').length - 1).toBe(1);
    // Prefix load 'plugin:github' expanded BOTH sub-groups on round 2
    const round2Names = (requests[1]!.tools ?? []).map(t => t.function.name);
    expect(round2Names).toContain('plugin__github__list_issues');
    expect(round2Names).toContain('plugin__github__review_pr');
  });
});
