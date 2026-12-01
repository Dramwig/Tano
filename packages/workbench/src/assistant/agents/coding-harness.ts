import { nativeInvoke as invoke } from '../../platform/native-bridge';
import {
  lintMarkdown,
  type AssistantMediaAttachment,
  type AssistantProposal,
  type AssistantRequest,
  type AssistantSource,
  type AssistantToolCall,
} from '@tano/protocol';
import { isAssistantFile, validateAssistantContent } from '../context/files';
import type { AssistantExecutionResult } from '../execution';

export const CODING_EXTENSION_NAMESPACE = 'coding';
export const CODING_SHELL_ACTION = 'shell_exec';

export const UNIFIED_FILE_TOOL_NAMES = new Set([
  'find',
  'grep',
  'read',
  'edit',
  'write',
  'shell',
  'shell_task',
  // Legacy aliases retained for mid-session compatibility
  'code_find',
  'code_grep',
  'code_read',
  'code_edit',
  'code_write',
  'shell_exec',
]);

export function buildUnifiedCoreTools(options: { includeShell: boolean; readOnly: boolean }): NonNullable<AssistantRequest['tools']> {
  const tools: NonNullable<AssistantRequest['tools']> = [
    {
      type: 'function',
      function: {
        name: 'find',
        description:
          '遍历当前工作区内的所有文件（含 Markdown 文档、.table.json 数据表与源码/配置文件，自动跳过 .git / node_modules / target / dist）。支持 glob 通配符与子目录限定。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            glob: { type: 'string', description: '可选 glob 过滤模式，例如 **/*.md、**/*.ts' },
            path: { type: 'string', description: '可选相对子目录，留空表示工作区根目录' },
            limit: { type: 'integer', description: '最多返回文件数（默认 100，最大 300）' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'grep',
        description:
          '在当前工作区文件（文档与源码）中快速搜索文本片段，返回匹配的文件路径、行号与内容预览。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            pattern: { type: 'string', description: '要搜索的文本关键字（必填）' },
            path: { type: 'string', description: '可选相对子目录' },
            glob: { type: 'string', description: '可选文件名 glob 过滤，例如 **/*.ts' },
            limit: { type: 'integer', description: '最多返回匹配条数（默认 50，最大 200）' },
            caseSensitive: { type: 'boolean', description: '是否区分大小写，默认 false' },
          },
          required: ['pattern'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read',
        description:
          '按行读取当前工作区内任意 UTF-8 文件（Markdown 文档、.table.json 数据表或源码/配置文件），返回带行号的正文与 baseHash（受管文档还会包含未保存草稿和 fileId）。大文件请使用 offset 和 limit 分段读取。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', description: '工作区内文件相对路径' },
            offset: { type: 'integer', description: '起始行号（从 1 开始，默认 1）' },
            limit: { type: 'integer', description: '读取行数上限（默认 400，最大 1000）' },
          },
          required: ['path'],
        },
      },
    },
  ];

  if (!options.readOnly) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'edit',
          description:
            '对工作区内任意文件（文档、数据表或源码）执行精确局部替换（Pi 风格 oldText -> newText）。必须先调用 read 获取最新 baseHash，且 oldText 须唯一匹配；受管文档支持 mode="review" 生成审阅卡片，默认直接落盘。',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              path: { type: 'string', description: '工作区内文件相对路径' },
              oldText: { type: 'string', description: '文件中现有精确文本片段（须唯一匹配，含缩进与换行）' },
              newText: { type: 'string', description: '替换后的新文本' },
              baseHash: { type: 'string', description: '最近一次 read / edit 返回的 baseHash' },
              mode: { type: 'string', enum: ['direct', 'review'], description: '可选：direct 直接落盘（默认），review 仅生成审阅卡片（适用于受管文档）' },
              reason: { type: 'string', description: '可选：简明修改理由' },
            },
            required: ['path', 'oldText', 'newText', 'baseHash'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'write',
          description:
            '在工作区内新建文件（自动创建父目录），或在提供最新 baseHash 时整文件覆写已有文件。局部改动优先使用 edit。',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              path: { type: 'string', description: '工作区内文件相对路径' },
              content: { type: 'string', description: '完整文件内容' },
              baseHash: { type: 'string', description: '覆写已有文件时必填的最新 baseHash；新建文件可省略' },
              mode: { type: 'string', enum: ['direct', 'review'], description: '可选：direct 直接落盘（默认），review 生成审阅卡片（适用于受管文档）' },
              reason: { type: 'string', description: '可选：简明创建/修改理由' },
            },
            required: ['path', 'content'],
          },
        },
      },
    );
  }

  if (options.includeShell) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'shell',
          description:
            '在当前工作区目录执行终端命令（编译、类型检查、单元测试、依赖安装、Git 操作或后台启动开发服务器）。本地开发命令自动直接执行；传 background=true 可在后台运行并返回 taskId（配合 shell_task 查看日志或停止）；对外不可逆发布（如 git push / npm publish）会生成确认卡片。',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              command: { type: 'string', description: '要执行的命令字符串' },
              cwd: { type: 'string', description: '可选工作区内相对子目录，留空表示工作区根目录' },
              timeoutMs: { type: 'integer', description: '超时时间（毫秒，默认 60000，最大 300000）' },
              background: { type: 'boolean', description: '可选：true 表示后台异步启动（如 dev server），立即返回 taskId' },
              pty: { type: 'boolean', description: '可选：true 表示在真 PTY 伪终端（ConPTY/PTY）中启动交互式或流式进程' },
              reason: { type: 'string', description: '可选：简明说明执行目的' },
            },
            required: ['command'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'shell_task',
          description: '管理后台进程或真 PTY 终端：列出任务（list）、查看最新输出日志（logs）、发送交互输入（send_input）、终止进程树（kill）。',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              action: { type: 'string', enum: ['list', 'logs', 'send_input', 'kill'], description: '操作类型' },
              taskId: { type: 'string', description: 'logs / send_input / kill 时必填的任务 ID' },
              input: { type: 'string', description: 'action="send_input" 时写入 PTY stdin 的文本（支持 \\r\\n 或 \\u0003）' },
              pty: { type: 'boolean', description: '可选：操作真 PTY 会话时传 true' },
            },
            required: ['action'],
          },
        },
      },
    );
  }

  return tools;
}

export type ShellCommandDecision =
  | { tier: 'blocked'; reason: string }
  | { tier: 'auto'; reason: string }
  | { tier: 'confirm'; reason: string };

const BLOCKED_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(\/|~|\$home|\.\.)/i, reason: '禁止递归强制删除根目录或工作区外路径' },
  { pattern: /\bremove-item\b[^\n]*-recurse[^\n]*([a-z]:\\|\.\.)/i, reason: '禁止递归删除盘符根目录或工作区外路径' },
  { pattern: /\b(del|erase|rd|rmdir)\b[^\n]*\/[sq][^\n]*([a-z]:\\|\.\.)/i, reason: '禁止强制删除系统或工作区外目录' },
  { pattern: /\b(format|mkfs|fdisk|diskpart|shutdown|reboot|halt|poweroff)\b/i, reason: '禁止执行系统级破坏或关机命令' },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: '禁止 Fork 炸弹命令' },
];

const EXTERNAL_IRREVERSIBLE_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\bgit\s+push\b/i, reason: '推送代码到远程仓库（对外不可逆操作），需用户确认' },
  { pattern: /\b(npm|pnpm|yarn|bun)\s+publish\b/i, reason: '发布软件包到远程仓库（对外不可逆操作），需用户确认' },
  { pattern: /\bcargo\s+publish\b/i, reason: '发布 Rust Crate 到远程仓库（对外不可逆操作），需用户确认' },
  { pattern: /\bgh\s+(release\s+create|pr\s+merge)\b/i, reason: '触发 GitHub 远端发布或合并，需用户确认' },
  { pattern: /\bdocker\s+push\b/i, reason: '推送镜像到远程仓库，需用户确认' },
  { pattern: /\b(kubectl\s+(apply|delete)|terraform\s+(apply|destroy))\b/i, reason: '变更远端生产/云端基础设施，需用户确认' },
];

/**
 * Turbo-Safe 3-tier policy:
 * - blocked: catastrophic system / out-of-workspace destruction
 * - confirm: irreversible external publication / remote deployment
 * - auto: all workspace-local dev commands (build, test, install, git commit, scripts)
 */
export function classifyShellCommand(command: string): ShellCommandDecision {
  const trimmed = command.trim();
  if (!trimmed) {
    return { tier: 'blocked', reason: '命令不能为空' };
  }
  for (const rule of BLOCKED_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { tier: 'blocked', reason: rule.reason };
    }
  }
  for (const rule of EXTERNAL_IRREVERSIBLE_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { tier: 'confirm', reason: rule.reason };
    }
  }
  return { tier: 'auto', reason: '工作区内本地开发命令（Turbo-Safe 自动执行）' };
}

export interface ManagedDocumentBridge {
  findFiles: (glob?: string, path?: string, limit?: number) => Promise<{ files: string[]; totalMatched: number; truncated: boolean }>;
  grepFiles: (pattern: string, path?: string, glob?: string, limit?: number, caseSensitive?: boolean) => Promise<{ matches: { path: string; line: number; text: string }[]; scannedFiles: number; truncated: boolean }>;
  readByPath: (path: string) => Promise<AssistantSource | null>;
  applyProposal: (proposal: AssistantProposal, direct: boolean) => Promise<AssistantExecutionResult>;
}

export interface CodingToolExecutionContext {
  workspaceId: string;
  runId: string;
  signal: AbortSignal;
  nativeCodeEnabled: boolean;
  includeShell: boolean;
  managedDocs?: ManagedDocumentBridge;
  invokeNative?: (command: string, args: Record<string, unknown>) => Promise<unknown>;
}

function formatNumberedLines(
  path: string,
  text: string,
  baseHash: string,
  fileId: string,
  offset?: number,
  limit?: number,
) {
  const lines = text.split(/\r?\n/);
  const totalLines = text === '' ? 0 : lines.length;
  const startLine = Math.max(1, offset ?? 1);
  const maxLines = Math.max(1, Math.min(1000, limit ?? 400));
  if (totalLines === 0) {
    return {
      path,
      fileId,
      baseHash,
      totalLines: 0,
      startLine: 1,
      endLine: 0,
      content: '',
      truncated: false,
    };
  }
  if (startLine > totalLines) {
    throw new Error(`起始行号 ${startLine} 超出文件总行数 ${totalLines}`);
  }
  let content = '';
  let endLine = startLine - 1;
  let byteCapped = false;
  for (let i = startLine - 1; i < Math.min(totalLines, startLine - 1 + maxLines); i++) {
    const lineNo = i + 1;
    const formatted = `${lineNo}: ${lines[i]}\n`;
    if (content.length > 0 && content.length + formatted.length > 32 * 1024) {
      byteCapped = true;
      break;
    }
    content += formatted;
    endLine = lineNo;
  }
  const truncated = endLine < totalLines || byteCapped;
  return {
    path,
    fileId,
    baseHash,
    totalLines,
    startLine,
    endLine,
    content,
    truncated,
    ...(truncated
      ? {
          truncationNotice: `[输出已截断：显示第 ${startLine}-${endLine} 行，共 ${totalLines} 行；可传 offset=${endLine + 1} 继续读取]`,
        }
      : {}),
  };
}

export async function loadCodingProjectRules(
  workspaceId: string,
  invokeNative?: (command: string, args: Record<string, unknown>) => Promise<unknown>,
): Promise<{ path: string; content: string }[]> {
  try {
    const callNative =
      invokeNative ?? ((cmd: string, args: Record<string, unknown>) => invoke<unknown>(cmd, args));
    const res = (await callNative('assistant_code_project_rules', { workspaceId })) as
      | { files?: { path: string; content: string }[] }
      | undefined;
    return Array.isArray(res?.files) ? res.files : [];
  } catch {
    return [];
  }
}

export async function executeCodingHarnessTool(
  call: AssistantToolCall,
  args: Record<string, unknown>,
  context: CodingToolExecutionContext,
): Promise<
  | { kind: 'result'; data: unknown; attachments?: AssistantMediaAttachment[] }
  | { kind: 'proposal'; proposal: AssistantProposal }
> {
  context.signal.throwIfAborted();
  const callNative =
    context.invokeNative ?? ((command: string, payload: Record<string, unknown>) => invoke<unknown>(command, payload));

  const name = call.function.name;

  if (name === 'find' || name === 'code_find') {
    const glob = typeof args.glob === 'string' ? args.glob : undefined;
    const path = typeof args.path === 'string' ? args.path : undefined;
    const limit = typeof args.limit === 'number' ? args.limit : undefined;
    if (context.nativeCodeEnabled) {
      const data = await callNative('assistant_code_find', {
        workspaceId: context.workspaceId,
        ...(glob !== undefined ? { glob } : {}),
        ...(path !== undefined ? { path } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      return { kind: 'result', data };
    }
    if (context.managedDocs) {
      return { kind: 'result', data: await context.managedDocs.findFiles(glob, path, limit) };
    }
    throw new Error('当前环境不支持文件遍历');
  }

  if (name === 'grep' || name === 'code_grep') {
    if (typeof args.pattern !== 'string' || !args.pattern.trim()) {
      throw new Error('grep 缺少有效的 pattern 参数');
    }
    const path = typeof args.path === 'string' ? args.path : undefined;
    const glob = typeof args.glob === 'string' ? args.glob : undefined;
    const limit = typeof args.limit === 'number' ? args.limit : undefined;
    const caseSensitive = typeof args.caseSensitive === 'boolean' ? args.caseSensitive : false;
    if (context.nativeCodeEnabled) {
      const data = await callNative('assistant_code_grep', {
        workspaceId: context.workspaceId,
        pattern: args.pattern,
        ...(path !== undefined ? { path } : {}),
        ...(glob !== undefined ? { glob } : {}),
        ...(limit !== undefined ? { limit } : {}),
        caseSensitive,
      });
      return { kind: 'result', data };
    }
    if (context.managedDocs) {
      return {
        kind: 'result',
        data: await context.managedDocs.grepFiles(args.pattern, path, glob, limit, caseSensitive),
      };
    }
    throw new Error('当前环境不支持内容搜索');
  }

  if (name === 'read' || name === 'code_read') {
    if (typeof args.path !== 'string' || !args.path.trim()) {
      throw new Error('read 缺少有效的 path 参数');
    }
    const relPath = args.path.trim().replace(/\\/g, '/');
    const offset = typeof args.offset === 'number' ? args.offset : undefined;
    const limit = typeof args.limit === 'number' ? args.limit : undefined;
    if (isAssistantFile(relPath) && context.managedDocs) {
      const snapshot = await context.managedDocs.readByPath(relPath);
      if (snapshot) {
        return {
          kind: 'result',
          data: formatNumberedLines(snapshot.path, snapshot.content, snapshot.hash, snapshot.fileId, offset, limit),
        };
      }
    }
    if (!context.nativeCodeEnabled) {
      throw new Error('当前环境仅支持读取工作区 Markdown 与 .table.json 文档');
    }
    const data = await callNative('assistant_code_read', {
      workspaceId: context.workspaceId,
      path: relPath,
      ...(offset !== undefined ? { offset } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return { kind: 'result', data };
  }

  if (name === 'edit' || name === 'code_edit') {
    if (
      typeof args.path !== 'string' ||
      typeof args.oldText !== 'string' ||
      typeof args.newText !== 'string' ||
      typeof args.baseHash !== 'string'
    ) {
      throw new Error('edit 需要 path、oldText、newText 和 baseHash 参数');
    }
    const relPath = args.path.trim().replace(/\\/g, '/');
    const mode = args.mode === 'review' ? 'review' : 'direct';
    const reason =
      typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : `编辑 ${relPath}`;

    if (isAssistantFile(relPath) && context.managedDocs) {
      const snapshot = await context.managedDocs.readByPath(relPath);
      if (snapshot) {
        if (snapshot.hash !== args.baseHash.trim()) {
          throw new Error('文档在读取后已被修改（baseHash 不一致），请重新调用 read 后再试');
        }
        const firstIdx = snapshot.content.indexOf(args.oldText);
        if (firstIdx < 0 || snapshot.content.indexOf(args.oldText, firstIdx + 1) >= 0) {
          throw new Error('oldText 在文档中不存在或不唯一，请携带更多上下文行');
        }
        const nextContent =
          snapshot.content.slice(0, firstIdx) + args.newText + snapshot.content.slice(firstIdx + args.oldText.length);
        validateAssistantContent(snapshot.path, nextContent, snapshot.content);
        const proposal: AssistantProposal = {
          id: crypto.randomUUID(),
          runId: context.runId,
          workspaceId: context.workspaceId,
          kind: 'edit',
          fileId: snapshot.fileId,
          path: snapshot.path,
          base: snapshot.content,
          content: nextContent,
          reason,
          status: 'ready',
          ...(mode === 'direct' ? { execution: 'direct' as const } : {}),
        };
        if (mode === 'review') {
          return { kind: 'proposal', proposal };
        }
        const execResult = await context.managedDocs.applyProposal(proposal, true);
        const mdDiagnostics = snapshot.path.toLowerCase().endsWith('.md')
          ? lintMarkdown(nextContent, 10)
          : [];
        return {
          kind: 'result',
          data: {
            path: execResult.path ?? snapshot.path,
            fileId: execResult.fileId ?? snapshot.fileId,
            baseHash: execResult.source?.hash,
            written: execResult.written,
            status: execResult.status,
            ...(mdDiagnostics.length ? { diagnostics: mdDiagnostics } : {}),
            ...(execResult.error ? { error: execResult.error } : {}),
          },
        };
      }
    }

    if (!context.nativeCodeEnabled) {
      throw new Error('当前环境仅支持编辑工作区 Markdown 与 .table.json 文档');
    }
    const data = (await callNative('assistant_code_edit', {
      workspaceId: context.workspaceId,
      path: relPath,
      oldText: args.oldText,
      newText: args.newText,
      baseHash: args.baseHash,
      runId: context.runId,
    })) as Record<string, unknown>;
    try {
      const lsp = (await callNative('assistant_lsp_diagnostics', {
        workspaceId: context.workspaceId,
        path: relPath,
      })) as { available?: boolean; diagnostics?: unknown[] } | undefined;
      if (lsp?.available && Array.isArray(lsp.diagnostics) && lsp.diagnostics.length) {
        data.diagnostics = lsp.diagnostics.slice(0, 10);
      }
    } catch {
      /* LSP diagnostics are best-effort */
    }
    return { kind: 'result', data };
  }

  if (name === 'write' || name === 'code_write') {
    if (typeof args.path !== 'string' || typeof args.content !== 'string') {
      throw new Error('write 需要 path 和 content 参数');
    }
    const relPath = args.path.trim().replace(/\\/g, '/');
    const mode = args.mode === 'review' ? 'review' : 'direct';
    const reason =
      typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : `写入 ${relPath}`;

    if (isAssistantFile(relPath) && context.managedDocs) {
      const existing = await context.managedDocs.readByPath(relPath);
      if (existing) {
        const expectedHash = typeof args.baseHash === 'string' ? args.baseHash.trim() : '';
        if (!expectedHash) throw new Error('覆写已有文档必须提供 baseHash，请先调用 read');
        if (existing.hash !== expectedHash) {
          throw new Error('文档已被修改（baseHash 不一致），已取消覆写');
        }
        validateAssistantContent(existing.path, args.content, existing.content);
        const proposal: AssistantProposal = {
          id: crypto.randomUUID(),
          runId: context.runId,
          workspaceId: context.workspaceId,
          kind: 'edit',
          fileId: existing.fileId,
          path: existing.path,
          base: existing.content,
          content: args.content,
          reason,
          status: 'ready',
          ...(mode === 'direct' ? { execution: 'direct' as const } : {}),
        };
        if (mode === 'review') return { kind: 'proposal', proposal };
        const execResult = await context.managedDocs.applyProposal(proposal, true);
        return {
          kind: 'result',
          data: {
            path: execResult.path ?? existing.path,
            fileId: execResult.fileId ?? existing.fileId,
            baseHash: execResult.source?.hash,
            written: execResult.written,
            status: execResult.status,
            ...(execResult.error ? { error: execResult.error } : {}),
          },
        };
      }
      validateAssistantContent(relPath, args.content);
      const proposal: AssistantProposal = {
        id: crypto.randomUUID(),
        runId: context.runId,
        workspaceId: context.workspaceId,
        kind: 'create',
        path: relPath,
        base: '',
        content: args.content,
        reason,
        status: 'ready',
        ...(mode === 'direct' ? { execution: 'direct' as const } : {}),
      };
      if (mode === 'review') return { kind: 'proposal', proposal };
      const execResult = await context.managedDocs.applyProposal(proposal, true);
      return {
        kind: 'result',
        data: {
          path: execResult.path ?? relPath,
          fileId: execResult.fileId,
          baseHash: execResult.source?.hash,
          created: execResult.written === true,
          written: execResult.written,
          status: execResult.status,
          ...(execResult.error ? { error: execResult.error } : {}),
        },
      };
    }

    if (!context.nativeCodeEnabled) {
      throw new Error('当前环境仅支持写入工作区 Markdown 与 .table.json 文档');
    }
    const data = await callNative('assistant_code_write', {
      workspaceId: context.workspaceId,
      path: relPath,
      content: args.content,
      ...(typeof args.baseHash === 'string' ? { baseHash: args.baseHash } : {}),
      runId: context.runId,
    });
    return { kind: 'result', data };
  }

  if (name === 'shell_task') {
    if (!context.includeShell) {
      throw new Error('当前环境未开启本地终端能力');
    }
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    const isPty = args.pty === true || action === 'send_input';
    const taskId = typeof args.taskId === 'string' && args.taskId.trim() ? args.taskId.trim() : undefined;
    if (isPty) {
      if (action === 'list') {
        return { kind: 'result', data: await callNative('assistant_pty_list', { workspaceId: context.workspaceId }) };
      }
      if (!taskId) throw new Error(`shell_task(${action}) 缺少 taskId`);
      if (action === 'logs') {
        return { kind: 'result', data: await callNative('assistant_pty_read', { workspaceId: context.workspaceId, taskId, stripAnsi: true }) };
      }
      if (action === 'send_input') {
        if (typeof args.input !== 'string') throw new Error('shell_task(send_input) 缺少 input 参数');
        await callNative('assistant_pty_write', { workspaceId: context.workspaceId, taskId, input: args.input });
        return { kind: 'result', data: { sent: true, taskId } };
      }
      if (action === 'kill') {
        return { kind: 'result', data: await callNative('assistant_pty_kill', { workspaceId: context.workspaceId, taskId }) };
      }
      throw new Error('shell_task(pty) 支持 list、logs、send_input 或 kill');
    }
    if (!['list', 'logs', 'kill'].includes(action)) {
      throw new Error('shell_task 的 action 必须为 list、logs、send_input 或 kill');
    }
    const data = await callNative('assistant_shell_task', {
      workspaceId: context.workspaceId,
      action,
      ...(taskId ? { taskId } : {}),
    });
    return { kind: 'result', data };
  }

  if (name === 'shell' || name === 'shell_exec') {
    if (!context.includeShell) {
      throw new Error('当前环境未开启本地终端执行能力');
    }
    if (typeof args.command !== 'string' || !args.command.trim()) {
      throw new Error('shell 缺少有效的 command 参数');
    }
    const command = args.command.trim();
    const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : undefined;
    const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined;
    const background = args.background === true;
    const usePty = args.pty === true;
    const reason =
      typeof args.reason === 'string' && args.reason.trim()
        ? args.reason.trim()
        : '在当前工作区执行终端命令';

    const decision = classifyShellCommand(command);
    if (decision.tier === 'blocked') {
      throw new Error(`命令已被安全策略拦截：${decision.reason}`);
    }
    if (decision.tier === 'auto') {
      if (usePty) {
        const data = await callNative('assistant_pty_spawn', {
          workspaceId: context.workspaceId,
          command,
          ...(cwd ? { cwd } : {}),
        });
        return { kind: 'result', data };
      }
      const data = await callNative('assistant_shell_exec', {
        workspaceId: context.workspaceId,
        command,
        ...(cwd ? { cwd } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(background ? { background: true } : {}),
      });
      return { kind: 'result', data };
    }

    const payload: Record<string, unknown> = {
      workspaceId: context.workspaceId,
      command,
      ...(cwd ? { cwd } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    };
    const proposal: AssistantProposal = {
      id: crypto.randomUUID(),
      runId: context.runId,
      workspaceId: context.workspaceId,
      kind: 'extension',
      path: cwd ? `${cwd} $ ${command}` : `$ ${command}`,
      base: '',
      content: JSON.stringify(payload, null, 2),
      reason: `${reason}（${decision.reason}）`,
      status: 'ready',
      extensionAction: {
        namespace: CODING_EXTENSION_NAMESPACE,
        action: CODING_SHELL_ACTION,
        label: '确认执行终端命令',
        effect: 'external',
        payload,
      },
    };
    return { kind: 'proposal', proposal };
  }

  throw new Error(`未知文件/终端工具：${name}`);
}

export async function applyCodingShellProposal(
  proposal: AssistantProposal,
  payload: Record<string, unknown>,
  invokeNative?: (command: string, args: Record<string, unknown>) => Promise<unknown>,
): Promise<{ before: string; after: string; hash: string; fileId: string }> {
  const command = typeof payload.command === 'string' ? payload.command.trim() : '';
  const workspaceId =
    typeof payload.workspaceId === 'string' && payload.workspaceId.trim()
      ? payload.workspaceId.trim()
      : proposal.workspaceId;
  if (!command) throw new Error('终端命令参数缺失');
  const decision = classifyShellCommand(command);
  if (decision.tier === 'blocked') {
    throw new Error(`命令已被安全策略拦截：${decision.reason}`);
  }
  const callNative =
    invokeNative ?? ((cmd: string, args: Record<string, unknown>) => invoke<unknown>(cmd, args));
  const result = await callNative('assistant_shell_exec', {
    workspaceId,
    command,
    ...(typeof payload.cwd === 'string' ? { cwd: payload.cwd } : {}),
    ...(typeof payload.timeoutMs === 'number' ? { timeoutMs: payload.timeoutMs } : {}),
  });
  return {
    before: `$ ${command}`,
    after: JSON.stringify(result, null, 2),
    hash: CODING_SHELL_ACTION,
    fileId: proposal.id,
  };
}
