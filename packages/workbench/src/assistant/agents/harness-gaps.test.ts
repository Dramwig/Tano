import { describe, expect, it, vi } from 'vitest';
import type { AssistantRequest, AssistantSession, AssistantTransport } from '@tano/protocol';
import { buildForkedSession, compactSessionWithLlm } from '../context/compaction';
import { invokeExternalMcpTool, loadExternalMcpBridge } from './mcp-client';
import { executeReadOnlySubagent } from './subagent';

const encodeFrames = (frames: unknown[]) =>
  new TextEncoder().encode(`${frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')}data: [DONE]\n\n`);

describe('External MCP Client bridge', () => {
  it('builds deferred mcp:<server> groups and wraps tool responses as untrusted data', async () => {
    const invokeNative = vi.fn(async (cmd: string) => {
      if (cmd === 'assistant_mcp_servers_list') {
        return [
          {
            name: 'github',
            transport: 'stdio',
            source: 'global',
            connected: true,
            tools: [
              { name: 'list_issues', description: 'List issues', inputSchema: { type: 'object', properties: {} } },
            ],
          },
        ];
      }
      if (cmd === 'assistant_mcp_tool_call') {
        return { content: [{ type: 'text', text: 'issue #1' }] };
      }
      return null;
    });

    const bridge = await loadExternalMcpBridge({
      workspaceId: 'ws-1',
      nativeDesktop: true,
      invokeNative,
    });
    expect(bridge.deferredGroups).toHaveLength(1);
    expect(bridge.deferredGroups[0]!.id).toBe('mcp:github');
    expect(bridge.toolMap.get('mcp__github__list_issues')).toEqual({ server: 'github', tool: 'list_issues' });

    const wrapped = await invokeExternalMcpTool({
      workspaceId: 'ws-1',
      server: 'github',
      tool: 'list_issues',
      args: {},
      invokeNative,
    });
    expect(wrapped.untrustedPluginData).toContain('UNTRUSTED_PLUGIN_DATA');
    expect(wrapped.untrustedPluginData).toContain('issue #1');
  });
});

describe('Read-only research subagent', () => {
  it('runs in an isolated read-only context without write, shell, or recursive subagent tools', async () => {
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
        chunk(encodeFrames([{ choices: [{ index: 0, delta: { content: '调研结论：一切正常。' } }] }]));
      },
    };

    const res = await executeReadOnlySubagent({
      task: '检查 src/ 目录结构',
      scopePath: 'src',
      transport,
      connectionId: 'c1',
      model: 'm1',
      workspaceId: 'ws-1',
      runId: 'r1',
      nativeCodeEnabled: true,
      signal: new AbortController().signal,
    });

    expect(res.summary).toBe('调研结论：一切正常。');
    const toolNames = (requests[0]!.tools ?? []).map(t => t.function.name);
    expect(toolNames).toContain('find');
    expect(toolNames).toContain('read');
    expect(toolNames).toContain('web_fetch');
    expect(toolNames).not.toContain('edit');
    expect(toolNames).not.toContain('write');
    expect(toolNames).not.toContain('shell');
    expect(toolNames).not.toContain('run_subagent');
  });
});

describe('Session compaction and fork', () => {
  const makeSession = (): AssistantSession => ({
    version: 1,
    id: 's-orig',
    workspaceId: 'ws-1',
    title: '原会话',
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
    messages: [
      { id: 'm1', role: 'user', content: '第一轮问题', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: '第一轮回答', createdAt: 2 },
      { id: 'm3', role: 'user', content: '第二轮问题', createdAt: 3 },
      { id: 'm4', role: 'assistant', content: '第二轮回答', createdAt: 4 },
      { id: 'm5', role: 'user', content: '第三轮问题', createdAt: 5 },
      { id: 'm6', role: 'assistant', content: '第三轮回答', createdAt: 6 },
    ],
  });

  it('forks a session cleanly up to the selected message', () => {
    const forked = buildForkedSession(makeSession(), 'm4');
    expect(forked.id).not.toBe('s-orig');
    expect(forked.messages.map(m => m.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(forked.title).toContain('分支');
  });

  it('compacts older turns with LLM summary while preserving the last 4 messages', async () => {
    const session = makeSession();
    const transport: AssistantTransport = {
      connections: async () => [],
      saveConnection: async () => {},
      removeConnection: async () => {},
      models: async () => ['m1'],
      loadSessions: async () => [],
      saveSession: async () => 1,
      deleteSession: async () => {},
      request: async (_connId, _req, _signal, chunk) => {
        chunk(encodeFrames([{ choices: [{ index: 0, delta: { content: '摘要：完成了第一轮调研。' } }] }]));
      },
    };

    const result = await compactSessionWithLlm({
      session,
      transport,
      connectionId: 'c1',
      model: 'm1',
      signal: new AbortController().signal,
    });
    expect(result.compactedCount).toBe(2);
    expect(session.messages).toHaveLength(5);
    expect(session.messages[0]!.content).toContain('完成了第一轮调研');
    expect(session.messages.slice(1).map(m => m.id)).toEqual(['m3', 'm4', 'm5', 'm6']);
  });
});
