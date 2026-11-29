import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AgentWorkspace } from './workspace';
import { createAgentServer } from './server';
import { LiveBridgeClient } from './live-bridge';

const tempDirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) {
    await new Promise<void>(resolve => s.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initTanoWorkspace(dir: string) {
  mkdirSync(join(dir, '.tano'), { recursive: true });
  writeFileSync(
    join(dir, '.tano', 'config.json'),
    JSON.stringify({ version: 1, id: randomUUID() }),
    'utf8',
  );
}

describe('apps/mcp Local Live Bridge', () => {
  it('routes live workbench tools with Bearer auth and returns MCP native image blocks for tano_visual_capture', async () => {
    const wsDir = createTempDir('tano-mcp-ws-');
    const dataDir = createTempDir('tano-mcp-data-');
    initTanoWorkspace(wsDir);
    writeFileSync(join(wsDir, 'note.md'), '# Hello\n', 'utf8');

    const token = 'test-live-bridge-token-1234567890';
    const received: { auth: string | undefined; body: Record<string, unknown> }[] = [];

    const httpServer = createServer((req, res) => {
      let raw = '';
      req.on('data', chunk => {
        raw += chunk;
      });
      req.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        received.push({ auth: req.headers.authorization, body });
        if (req.headers.authorization !== `Bearer ${token}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
          return;
        }
        if (body.method === 'live.status') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { online: true, safeMode: false } }));
          return;
        }
        if (body.method === 'visual.capture') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              data: { granularity: 'document-section', imageAttached: true },
              attachments: [
                {
                  name: 'tano-document-section.png',
                  mime: 'image/png',
                  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                },
              ],
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { proposalId: 'prop-1', status: 'awaiting_review', written: false } }));
      });
    });
    servers.push(httpServer);
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const address = httpServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    writeFileSync(
      join(dataDir, 'live-bridge.json'),
      JSON.stringify({ version: 1, pid: process.pid, port, token, startedAt: new Date().toISOString() }),
      'utf8',
    );

    const workspace = new AgentWorkspace(wsDir, dataDir, {
      access: 'review',
      directories: [''],
      objectTypes: ['task'],
    });
    const liveBridge = new LiveBridgeClient(dataDir, workspace.id, 'review');
    const server = createAgentServer(workspace, { liveBridge });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'claude-code-test', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const statusRes = await client.callTool({ name: 'tano_live_status', arguments: {} });
      expect(statusRes.isError).toBeFalsy();
      const statusText = (statusRes.content as { type: string; text?: string }[])[0]?.text ?? '';
      expect(JSON.parse(statusText)).toEqual({ online: true, safeMode: false });

      const capRes = await client.callTool({
        name: 'tano_visual_capture',
        arguments: { target: { granularity: 'document-section', locator: { by: 'heading', text: 'Hello' } } },
      });
      expect(capRes.isError).toBeFalsy();
      const blocks = capRes.content as { type: string; text?: string; data?: string; mimeType?: string }[];
      expect(blocks).toHaveLength(2);
      expect(blocks[0]?.type).toBe('text');
      expect(blocks[1]?.type).toBe('image');
      expect(blocks[1]?.mimeType).toBe('image/png');
      expect(blocks[1]?.data).toBeTruthy();

      const overlayRes = await client.callTool({
        name: 'tano_overlay_propose',
        arguments: { scope: 'user', patch: { hiddenSidebarItems: ['mail'] }, reason: '精简侧栏' },
      });
      expect(overlayRes.isError).toBeFalsy();
      expect(received.every(item => item.auth === `Bearer ${token}`)).toBe(true);
      expect(received[0]?.body.workspaceId).toBe(workspace.id);
      expect(received[0]?.body.clientName).toBe('claude-code-test (1.0.0)');
    } finally {
      await client.close();
      workspace.close();
    }
  });

  it('returns clear MCP error when desktop live-bridge.json is absent', async () => {
    const wsDir = createTempDir('tano-mcp-offline-ws-');
    const dataDir = createTempDir('tano-mcp-offline-data-');
    initTanoWorkspace(wsDir);
    writeFileSync(join(wsDir, 'note.md'), '# Offline\n', 'utf8');

    const workspace = new AgentWorkspace(wsDir, dataDir, {
      access: 'read',
      directories: [''],
      objectTypes: ['task'],
    });
    const liveBridge = new LiveBridgeClient(dataDir, workspace.id, 'read');
    const server = createAgentServer(workspace, { liveBridge, dataDir, access: 'read' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'cursor-test', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const res = await client.callTool({ name: 'tano_live_status', arguments: {} });
      expect(res.isError).toBeFalsy();
      const status = JSON.parse((res.content as { type: string; text?: string }[])[0]?.text ?? '{}');
      expect(status.online).toBe(false);
      expect(status.offlineToolsAvailable).toBe(true);

      // Read-only access blocks offline overlay proposal
      const blocked = await client.callTool({
        name: 'tano_overlay_propose',
        arguments: { scope: 'user', patch: { hiddenSidebarItems: ['mail'] }, reason: 'blocked' },
      });
      expect(blocked.isError).toBe(true);
    } finally {
      await client.close();
      workspace.close();
    }
  });

  it('runs plugins, commands, overlay, and Forge (with ui + 3-gate audit) completely offline without desktop running', async () => {
    const wsDir = createTempDir('tano-mcp-pure-offline-ws-');
    const dataDir = createTempDir('tano-mcp-pure-offline-data-');
    initTanoWorkspace(wsDir);
    writeFileSync(
      join(wsDir, '.tano', 'plugins.tano.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            mode: 'recommended',
            integrity: 'a'.repeat(64),
            settings: {},
            manifest: {
              manifestVersion: 2,
              apiVersion: 1,
              id: 'offline-demo',
              name: '离线示例插件',
              version: '1.0.0',
              description: '用于验证离线查询',
              objectTypes: [],
              relationTypes: [],
              permissions: ['documents.read'],
              networkOrigins: [],
              nativeCommands: [],
              commands: [{ id: 'hello', label: '打招呼', menus: ['workspace'] }],
              views: [],
            },
          },
        ],
      }),
      'utf8',
    );

    const workspace = new AgentWorkspace(wsDir, dataDir, {
      access: 'review',
      directories: [''],
      objectTypes: ['task'],
    });
    // No liveBridge at all!
    const server = createAgentServer(workspace, { dataDir, access: 'review' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'offline-harness', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // 1. Offline plugin & command inspection
      const pluginsRes = await client.callTool({ name: 'tano_plugins_inspect', arguments: {} });
      const pluginsData = JSON.parse((pluginsRes.content as { type: string; text?: string }[])[0]?.text ?? '{}');
      expect(pluginsData.mode).toBe('offline');
      expect(pluginsData.plugins[0]?.id).toBe('offline-demo');

      const cmdsRes = await client.callTool({ name: 'tano_workbench_commands', arguments: {} });
      const cmdsData = JSON.parse((cmdsRes.content as { type: string; text?: string }[])[0]?.text ?? '{}');
      expect(cmdsData.commands[0]?.id).toBe('hello');

      // 2. Offline overlay propose + inspect + proposal status
      const badCss = await client.callTool({
        name: 'tano_overlay_propose',
        arguments: { scope: 'user', patch: { scopedCss: '@import url(https://evil.test);' }, reason: 'bad' },
      });
      expect(badCss.isError).toBe(true);

      const ovProp = await client.callTool({
        name: 'tano_overlay_propose',
        arguments: { scope: 'user', patch: { typography: { editorMaxWidth: 880 } }, reason: '调整版宽' },
      });
      expect(ovProp.isError).toBeFalsy();
      const ovData = JSON.parse((ovProp.content as { type: string; text?: string }[])[0]?.text ?? '{}');
      expect(ovData.mode).toBe('offline');
      expect(ovData.status).toBe('awaiting_review');

      const propStatus = await client.callTool({
        name: 'tano_live_proposal_status',
        arguments: { proposalId: ovData.proposalId },
      });
      expect(JSON.parse((propStatus.content as { type: string; text?: string }[])[0]?.text ?? '{}').status).toBe(
        'awaiting_review',
      );

      // 3. Offline Forge upsert (with ui) + 3-gate audit trial
      const manifestJson = JSON.stringify({
        manifestVersion: 2,
        apiVersion: 1,
        id: 'offline-board',
        name: '离线造物看板',
        version: '0.1.0',
        description: '离线草稿与体检',
        objectTypes: [],
        relationTypes: [],
        permissions: ['ui'],
        networkOrigins: [],
        nativeCommands: [],
        commands: [],
        views: [{ id: 'board', label: '看板', location: 'tab' }],
      });
      const forgeRes = await client.callTool({
        name: 'tano_forge_upsert',
        arguments: {
          title: '离线造物看板',
          summary: '测试离线造插件',
          manifestJson,
          source: "await tano.views.renderCustom('board', { ok: true });",
          ui: {
            board: {
              html: '<div id="b">OK</div>',
              css: '#b { color: var(--text); }',
              source: "tanoView.onState(() => {});",
            },
          },
          reason: '离线创建带 UI 的插件草稿',
        },
      });
      expect(forgeRes.isError).toBeFalsy();
      const forgeData = JSON.parse((forgeRes.content as { type: string; text?: string }[])[0]?.text ?? '{}');
      expect(forgeData.report.passed).toBe(true);

      const trialRes = await client.callTool({
        name: 'tano_forge_trial',
        arguments: { id: forgeData.draftId },
      });
      const trialData = JSON.parse((trialRes.content as { type: string; text?: string }[])[0]?.text ?? '{}');
      expect(trialData.mode).toBe('offline');
      expect(trialData.passed).toBe(true);

      const draftsRes = await client.callTool({ name: 'tano_forge_inspect', arguments: {} });
      const draftsData = JSON.parse((draftsRes.content as { type: string; text?: string }[])[0]?.text ?? '{}');
      expect(draftsData.drafts[0]?.uiViewIds).toEqual(['board']);

      // 4. Offline sanitized Core diagnostics (must not leak absolute paths)
      const diagRes = await client.callTool({ name: 'tano_core_diagnostics', arguments: {} });
      expect(diagRes.isError).toBeFalsy();
      const diagRaw = (diagRes.content as { type: string; text?: string }[])[0]?.text ?? '';
      expect(diagRaw).not.toContain(wsDir);
      expect(diagRaw).not.toContain(dataDir);
      const diagData = JSON.parse(diagRaw);
      expect(diagData.sanitized).toBe(true);
      expect(diagData.core.repository).toBe('https://github.com/Dramwig/Tano');
      expect(diagData.core.contributionGuide).toBe('docs/zh/agent-core-contribution.md');
      expect(diagData.workspace.pluginCount).toBe(1);
      expect(diagData.forge.draftCount).toBe(1);
    } finally {
      await client.close();
      workspace.close();
    }
  });
});
