import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pluginPolicyPath } from './mount-index';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  canonicalPluginJson,
  parsePluginManifest,
  parsePluginPackage,
  parsePluginPolicy,
  pluginPackageLimit,
  type PluginPackage,
  type PluginUiBundle,
} from '@tano.page/protocol';

export interface OfflineProposalRecord {
  proposalId: string;
  kind: 'overlay' | 'forge';
  workspaceId: string;
  path: string;
  reason: string;
  payload: Record<string, unknown>;
  status: 'awaiting_review' | 'applied' | 'rejected';
  clientName: string;
  createdAt: string;
}

export interface OfflineForgeDraft {
  id: string;
  title: string;
  spec: { summary: string; slots?: string[]; dataScope?: string };
  manifestJson: string;
  source: string;
  ui?: Record<string, PluginUiBundle>;
  createdAt: string;
  updatedAt: string;
  lastReport?: OfflineAuditReport;
}

export interface OfflineAuditIssue {
  code: string;
  severity: 'error' | 'warning';
  location: string;
  message: string;
  suggestion: string;
}

export interface OfflineAuditReport {
  passed: boolean;
  publishableToCommunity: boolean;
  tier: 0 | 1 | 2 | 3;
  bytes: number;
  issues: OfflineAuditIssue[];
}

interface OverlayStoreFile {
  version: 1;
  user: Record<string, unknown>;
  workspaces: Record<string, Record<string, unknown>>;
}

const FORBIDDEN_CSS_PATTERN =
  /(?:@import|@charset|url\s*\(|expression\s*\(|javascript:|behavior\s*:|-moz-binding|<\/?style|<script)/i;
const TOP_LEVEL_ESM_PATTERN =
  /^\s*(?:import\s+.+\s+from\s+['"][^'"]+['"];?|export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class)\b)/m;

const STATIC_SCAN_RULES: readonly {
  code: string;
  severity: 'error' | 'warning';
  pattern: RegExp;
  message: string;
  suggestion: string;
}[] = [
  {
    code: 'secret_detected',
    severity: 'error',
    pattern:
      /\b(?:sk-[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,})\b/,
    message: '检测到疑似硬编码 API 密钥或个人访问令牌',
    suggestion: '请移除硬编码密钥，改用 tano.connections.request 或 tano.ai 托管推理接口。',
  },
  {
    code: 'secret_detected',
    severity: 'error',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
    message: '检测到私钥 PEM 内容',
    suggestion: '请彻底删除私钥文本，不得随插件包分发凭据或私钥。',
  },
  {
    code: 'local_path_detected',
    severity: 'error',
    pattern:
      /(?:[A-Za-z]:\\\\Users\\\\|[A-Za-z]:\\Users\\|\/Users\/[a-zA-Z0-9._-]+\/|\/home\/[a-zA-Z0-9._-]+\/)/,
    message: '检测到硬编码的个人本机绝对路径',
    suggestion: '请改用工作区相对路径或稳定 fileId。',
  },
  {
    code: 'private_network_detected',
    severity: 'error',
    pattern:
      /https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?\b/i,
    message: '检测到内网或本机回环地址',
    suggestion: '请移除开发调试用的本机/内网地址，仅保留公开 HTTPS 地址。',
  },
  {
    code: 'dangerous_code_pattern',
    severity: 'error',
    pattern: /\b(?:eval\s*\(|new\s+Function\s*\(|Function\s*\(\s*['"`])/,
    message: '检测到动态代码执行（eval / new Function）',
    suggestion: '禁止动态执行字符串代码，请改用静态声明函数。',
  },
  {
    code: 'dangerous_code_pattern',
    severity: 'error',
    pattern:
      /\b(?:document\.cookie|window\.parent\.|top\.location|localStorage\.getItem\s*\(\s*['"`]tano\.)/,
    message: '检测到越界访问宿主存储或父窗口的危险模式',
    suggestion: '请通过 tano.* / tanoView.* 标准沙箱 API 访问数据。',
  },
];

function scanCodeUnit(location: string, code: string, issues: OfflineAuditIssue[]) {
  for (const rule of STATIC_SCAN_RULES) {
    if (rule.pattern.test(code)) {
      issues.push({
        code: rule.code,
        severity: rule.severity,
        location,
        message: rule.message,
        suggestion: rule.suggestion,
      });
    }
  }
}

export function auditForgeDraftOffline(draft: {
  manifestJson: string;
  source: string;
  ui?: Record<string, PluginUiBundle>;
}): OfflineAuditReport {
  const issues: OfflineAuditIssue[] = [];
  let pkg: PluginPackage;
  let bytes = 0;
  try {
    const manifest = parsePluginManifest(JSON.parse(draft.manifestJson));
    const rawPkg: Record<string, unknown> = {
      packageVersion: 1,
      manifest,
      ...(manifest.manifestVersion === 2 ? { source: draft.source } : {}),
      ...(draft.ui && Object.keys(draft.ui).length ? { ui: draft.ui } : {}),
    };
    pkg = parsePluginPackage(JSON.stringify(rawPkg));
    const canonical = canonicalPluginJson(pkg);
    bytes = Buffer.byteLength(canonical, 'utf8');
  } catch (error) {
    return {
      passed: false,
      publishableToCommunity: false,
      tier: 1,
      bytes: 0,
      issues: [
        {
          code: 'invalid_package',
          severity: 'error',
          location: 'package',
          message: error instanceof Error ? error.message : String(error),
          suggestion: '请检查 manifestJson、Worker source 与 ui 声明是否合法。',
        },
      ],
    };
  }

  if (bytes > pluginPackageLimit) {
    issues.push({
      code: 'size_exceeded',
      severity: 'error',
      location: 'package',
      message: `插件包体积 ${bytes} 字节超过 ${pluginPackageLimit} 字节上限`,
      suggestion: '请缩减静态资源或依赖体积。',
    });
  }

  const tier: 0 | 1 | 2 | 3 =
    pkg.manifest.manifestVersion === 1
      ? 0
      : pkg.manifest.permissions.includes('native') || pkg.manifest.nativeCommands.length > 0
        ? 3
        : pkg.manifest.permissions.some(p => ['network', 'connections', 'ai.invoke'].includes(p)) ||
            (pkg.manifest.automations?.length ?? 0) > 0
          ? 2
          : 1;

  if (pkg.manifest.manifestVersion === 2 && pkg.source && TOP_LEVEL_ESM_PATTERN.test(pkg.source)) {
    issues.push({
      code: 'invalid_package',
      severity: 'error',
      location: 'source',
      message: 'Worker 源码包含顶层 ES Module import/export 语句，沙箱运行时无法直接执行',
      suggestion: '请移除顶层 import/export，直接调用全局注入的 tano.* SDK。',
    });
  }

  if (pkg.source) scanCodeUnit('source', pkg.source, issues);
  if (pkg.ui) {
    for (const [viewId, bundle] of Object.entries(pkg.ui)) {
      scanCodeUnit(`ui.${viewId}.source`, bundle.source, issues);
      scanCodeUnit(`ui.${viewId}.html`, bundle.html, issues);
    }
  }

  const hasError = issues.some(item => item.severity === 'error');
  return {
    passed: !hasError,
    publishableToCommunity: !hasError && tier !== 3,
    tier,
    bytes,
    issues,
  };
}

export class OfflineWorkbenchStore {
  private readonly malleableDir: string;

  constructor(
    private readonly workspaceRoot: string,
    private readonly dataDir: string,
    private readonly workspaceId: string,
    private readonly access: 'read' | 'review' | 'write',
  ) {
    this.malleableDir = join(this.dataDir, 'malleable');
  }

  private ensureDir() {
    mkdirSync(this.malleableDir, { recursive: true });
  }

  private readJson<T>(filename: string, fallback: T): T {
    const filePath = join(this.malleableDir, filename);
    if (!existsSync(filePath)) return fallback;
    try {
      return JSON.parse(readFileSync(filePath, 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  private writeJsonAtomic(filename: string, value: unknown) {
    this.ensureDir();
    const target = join(this.malleableDir, filename);
    const tmp = `${target}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    renameSync(tmp, target);
  }

  private requireReview(action: string) {
    if (this.access === 'read') {
      throw new Error(`只读模式（--access read）不允许执行 ${action}`);
    }
  }

  inspectPlugins() {
    const policyPath = pluginPolicyPath(this.workspaceRoot)
      ?? pluginPolicyPath(join(this.dataDir, 'unified-space'));
    if (!policyPath) {
      return { mode: 'offline', plugins: [] };
    }
    const raw = readFileSync(policyPath, 'utf8');
    const policy = parsePluginPolicy(raw);
    const plugins = policy.plugins.map(rule => {
      const m = rule.manifest;
      return {
        id: m.id,
        name: m.name,
        version: m.version,
        description: m.description,
        mode: rule.mode,
        scope: 'workspace',
        objectTypes: m.objectTypes.map(t => ({ type: t.type, label: t.label })),
        ...(m.manifestVersion === 2
          ? {
              permissions: m.permissions,
              commands: m.commands.map(c => ({ id: c.id, label: c.label })),
              views: m.views.map(v => ({ id: v.id, label: v.label, location: v.location ?? 'panel' })),
              assistantTools: (m.assistantTools ?? []).map(t => ({
                name: t.name,
                label: t.label,
                description: t.description,
                effect: t.effect,
              })),
              assistantContextProviders: (m.assistantContextProviders ?? []).map(p => ({
                id: p.id,
                label: p.label,
                description: p.description,
              })),
            }
          : {}),
      };
    });
    return { mode: 'offline', plugins };
  }

  listCommands() {
    const { plugins } = this.inspectPlugins();
    const commands = plugins.flatMap(plugin =>
      ('commands' in plugin && Array.isArray(plugin.commands) ? plugin.commands : []).map(cmd => ({
        source: 'plugin',
        pluginId: plugin.id,
        pluginName: plugin.name,
        id: cmd.id,
        label: cmd.label,
      })),
    );
    return { mode: 'offline', commands };
  }

  inspectOverlay() {
    const store = this.readJson<OverlayStoreFile>('overlay.json', {
      version: 1,
      user: { version: 1 },
      workspaces: {},
    });
    const proposals = this.readJson<OfflineProposalRecord[]>('proposals.json', []).filter(
      p => p.kind === 'overlay' && p.workspaceId === this.workspaceId && p.status === 'awaiting_review',
    );
    return {
      mode: 'offline',
      user: store.user,
      workspace: store.workspaces[this.workspaceId] ?? null,
      pendingProposals: proposals.map(p => ({
        proposalId: p.proposalId,
        reason: p.reason,
        createdAt: p.createdAt,
      })),
    };
  }

  proposeOverlay(
    args: { scope: 'user' | 'workspace'; patch: Record<string, unknown>; reason: string },
    clientName: string,
  ) {
    this.requireReview('tano_overlay_propose');
    if (typeof args.patch.scopedCss === 'string') {
      if (Buffer.byteLength(args.patch.scopedCss, 'utf8') > 8 * 1024) {
        throw new Error('自定义样式 scopedCss 不能超过 8 KiB');
      }
      if (FORBIDDEN_CSS_PATTERN.test(args.patch.scopedCss)) {
        throw new Error('自定义样式包含受禁指令（禁止 @import、url()、expression() 或脚本注入）');
      }
    }
    const proposalId = randomUUID();
    const record: OfflineProposalRecord = {
      proposalId,
      kind: 'overlay',
      workspaceId: this.workspaceId,
      path: args.scope === 'workspace' ? '工作台微调 · 当前工作区覆盖' : '工作台微调 · 全局个人设置',
      reason: args.reason.trim().slice(0, 1000) || '工作台微调',
      payload: { scope: args.scope, patch: args.patch },
      status: 'awaiting_review',
      clientName,
      createdAt: new Date().toISOString(),
    };
    const all = this.readJson<OfflineProposalRecord[]>('proposals.json', []);
    this.writeJsonAtomic('proposals.json', [record, ...all].slice(0, 200));
    return {
      mode: 'offline',
      proposalId,
      kind: 'overlay',
      status: 'awaiting_review',
      written: false,
      note: '离线工作台微调提案已写入应用数据队列，桌面端打开后可在审阅面板确认生效。',
    };
  }

  inspectForgeDrafts() {
    const drafts = this.readJson<OfflineForgeDraft[]>('forge-drafts.json', []);
    return {
      mode: 'offline',
      drafts: drafts.map(d => ({
        id: d.id,
        title: d.title,
        spec: d.spec,
        uiViewIds: d.ui ? Object.keys(d.ui) : [],
        passed: d.lastReport?.passed ?? null,
        tier: d.lastReport?.tier ?? null,
        updatedAt: d.updatedAt,
      })),
    };
  }

  upsertForgeDraft(
    args: {
      id?: string;
      title: string;
      summary: string;
      slots?: string[];
      dataScope?: string;
      manifestJson: string;
      source: string;
      ui?: Record<string, PluginUiBundle>;
      reason: string;
    },
    clientName: string,
  ) {
    this.requireReview('tano_forge_upsert');
    const report = auditForgeDraftOffline({
      manifestJson: args.manifestJson,
      source: args.source,
      ...(args.ui ? { ui: args.ui } : {}),
    });
    const now = new Date().toISOString();
    const drafts = this.readJson<OfflineForgeDraft[]>('forge-drafts.json', []);
    const existing = args.id ? drafts.find(d => d.id === args.id) : undefined;
    const draftId = existing?.id ?? args.id?.trim() ?? `draft-${randomUUID().slice(0, 8)}`;
    const draft: OfflineForgeDraft = {
      id: draftId,
      title: args.title.trim().slice(0, 80) || '未命名插件草稿',
      spec: {
        summary: args.summary.trim().slice(0, 1000),
        ...(args.slots?.length ? { slots: args.slots.slice(0, 8) } : {}),
        ...(args.dataScope ? { dataScope: args.dataScope.slice(0, 300) } : {}),
      },
      manifestJson: args.manifestJson,
      source: args.source,
      ...(args.ui && Object.keys(args.ui).length ? { ui: args.ui } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastReport: report,
    };
    this.writeJsonAtomic(
      'forge-drafts.json',
      [draft, ...drafts.filter(d => d.id !== draftId)].slice(0, 50),
    );

    const proposalId = randomUUID();
    const record: OfflineProposalRecord = {
      proposalId,
      kind: 'forge',
      workspaceId: this.workspaceId,
      path: `插件工坊 · ${draft.title}`,
      reason: args.reason.trim().slice(0, 1000) || '保存插件工坊草稿',
      payload: { draftId, title: draft.title, uiViewIds: draft.ui ? Object.keys(draft.ui) : [] },
      status: 'awaiting_review',
      clientName,
      createdAt: now,
    };
    const proposals = this.readJson<OfflineProposalRecord[]>('proposals.json', []);
    this.writeJsonAtomic('proposals.json', [record, ...proposals].slice(0, 200));

    return {
      mode: 'offline',
      draftId,
      proposalId,
      status: 'awaiting_review',
      written: false,
      report,
      note: '插件草稿已离线保存至应用数据工坊并完成三道门禁静态体检（未自动安装）；打开桌面端插件工坊即可审阅安装。',
    };
  }

  trialForgeDraft(id: string) {
    const drafts = this.readJson<OfflineForgeDraft[]>('forge-drafts.json', []);
    const draft = drafts.find(d => d.id === id);
    if (!draft) {
      throw new Error(`未找到插件工坊草稿：${id}`);
    }
    const report = auditForgeDraftOffline(draft);
    const updated: OfflineForgeDraft = {
      ...draft,
      lastReport: report,
      updatedAt: new Date().toISOString(),
    };
    this.writeJsonAtomic(
      'forge-drafts.json',
      drafts.map(d => (d.id === id ? updated : d)),
    );
    return {
      mode: 'offline',
      draftId: id,
      status: report.passed ? 'passed' : 'failed',
      passed: report.passed,
      publishableToCommunity: report.publishableToCommunity,
      tier: report.tier,
      bytes: report.bytes,
      issueCount: report.issues.length,
      report,
      note: '已完成离线三道门禁静态体检；如需实测 Worker 命令回调与隔离 UI iframe 渲染，请在 Tano 桌面端运行时调用。',
    };
  }

  getProposalStatus(proposalId: string) {
    const all = this.readJson<OfflineProposalRecord[]>('proposals.json', []);
    const found = all.find(p => p.proposalId === proposalId);
    if (!found) return null;
    return {
      mode: 'offline',
      proposalId: found.proposalId,
      kind: found.kind,
      path: found.path,
      reason: found.reason,
      status: found.status,
      written: found.status === 'applied',
      clientName: found.clientName,
      createdAt: found.createdAt,
    };
  }

  collectCoreDiagnostics(options: {
    mcpVersion: string;
    liveOnline: boolean;
    liveStatus?: Record<string, unknown>;
  }) {
    const { plugins } = this.inspectPlugins();
    const { drafts } = this.inspectForgeDrafts();
    const liveStatus = options.liveStatus;
    return {
      sanitized: true,
      collectedAt: new Date().toISOString(),
      core: {
        repository: 'https://github.com/Dramwig/Tano',
        license: 'MIT',
        mcpVersion: options.mcpVersion,
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        contributionGuide: 'docs/zh/agent-core-contribution.md',
      },
      runtime: {
        liveBridgeOnline: options.liveOnline,
        ...(liveStatus
          ? {
              safeMode: Boolean(liveStatus.safeMode),
              readOnly: Boolean(liveStatus.readOnly),
              extensionTools: Array.isArray(liveStatus.extensionTools)
                ? liveStatus.extensionTools
                : [],
            }
          : {}),
      },
      workspace: {
        workspaceId: this.workspaceId,
        pluginCount: plugins.length,
        plugins: plugins.map(p => ({
          id: p.id,
          version: p.version,
          mode: p.mode,
          permissions: 'permissions' in p && Array.isArray(p.permissions) ? p.permissions : [],
        })),
      },
      forge: {
        draftCount: drafts.length,
        failedDraftCount: drafts.filter(d => d.passed === false).length,
      },
      escalationChecklist: [
        '优先确认是否可用 L1 Overlay（tano_overlay_propose）或 L2 插件（tano_forge_upsert）解决，不轻易修改 Core。',
        '仅当确认属于 Tano Core Bug、插件 SDK 缺口或协议限制时，才升级到提交 GitHub Issue 或 Core PR。',
        '提交前请确认已剥离用户私有文档内容、本机绝对路径与任何凭据，并获得用户明确确认。',
      ],
    };
  }
}

export function isLiveBridgeUnavailableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    msg.includes('live-bridge.json') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('fetch failed') ||
    msg.includes('live_bridge_disabled')
  );
}
