import { nativeInvoke as invoke } from '@tano.page/workbench/platform/native-bridge';
import type { AssistantRequest } from '@tano.page/protocol';
import { wrapUntrustedPluginData } from '../../plugins/runtime/assistant-bridge';
import type { AssistantDeferredToolGroup } from '../engine';

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerSummary {
  name: string;
  transport: 'stdio' | 'http' | string;
  source: 'global' | 'workspace' | string;
  connected: boolean;
  error?: string;
  tools: McpToolDescriptor[];
}

export interface CompiledMcpBridge {
  deferredGroups: AssistantDeferredToolGroup[];
  toolMap: Map<string, { server: string; tool: string }>;
}

export function mcpWireToolName(server: string, tool: string): string {
  const s = server.replace(/[^a-zA-Z0-9_-]/g, '_');
  const t = tool.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `mcp__${s}__${t}`.slice(0, 64);
}

export async function loadExternalMcpBridge(options: {
  workspaceId: string;
  nativeDesktop: boolean;
  invokeNative?: (command: string, args: Record<string, unknown>) => Promise<unknown>;
}): Promise<CompiledMcpBridge> {
  const empty: CompiledMcpBridge = { deferredGroups: [], toolMap: new Map() };
  if (!options.nativeDesktop) return empty;

  try {
    const callNative =
      options.invokeNative ?? ((cmd: string, args: Record<string, unknown>) => invoke<unknown>(cmd, args));
    const servers = (await callNative('assistant_mcp_servers_list', {
      workspaceId: options.workspaceId,
    })) as McpServerSummary[] | undefined;

    if (!Array.isArray(servers) || !servers.length) return empty;

    const deferredGroups: AssistantDeferredToolGroup[] = [];
    const toolMap = new Map<string, { server: string; tool: string }>();

    for (const server of servers) {
      if (!server.connected || !server.tools.length) continue;
      const tools: NonNullable<AssistantRequest['tools']> = [];
      for (const item of server.tools) {
        const wireName = mcpWireToolName(server.name, item.name);
        toolMap.set(wireName, { server: server.name, tool: item.name });
        tools.push({
          type: 'function',
          function: {
            name: wireName,
            description: `[MCP:${server.name}] ${item.description}`,
            parameters:
              item.inputSchema && typeof item.inputSchema === 'object'
                ? item.inputSchema
                : { type: 'object', properties: {} },
          },
        });
      }
      if (tools.length) {
        deferredGroups.push({
          id: `mcp:${server.name}`,
          summary: `外部 MCP 服务「${server.name}」（${server.transport} · ${tools.length} 个工具）`,
          tools,
        });
      }
    }

    return { deferredGroups, toolMap };
  } catch {
    return empty;
  }
}

export async function invokeExternalMcpTool(options: {
  workspaceId: string;
  server: string;
  tool: string;
  args: Record<string, unknown>;
  invokeNative?: (command: string, args: Record<string, unknown>) => Promise<unknown>;
}): Promise<{ untrustedPluginData: string }> {
  const callNative =
    options.invokeNative ?? ((cmd: string, args: Record<string, unknown>) => invoke<unknown>(cmd, args));
  const raw = await callNative('assistant_mcp_tool_call', {
    workspaceId: options.workspaceId,
    server: options.server,
    tool: options.tool,
    arguments: options.args,
  });
  return {
    untrustedPluginData: wrapUntrustedPluginData(`mcp:${options.server}`, `tool:${options.tool}`, raw),
  };
}
