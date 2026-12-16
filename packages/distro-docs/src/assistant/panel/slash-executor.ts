import { nextTick, type Ref } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import type { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { loadExternalMcpBridge } from '../agents/mcp-client';
import type { ComposerTextControl } from '../composer/composer-editor';
import type { AssistantDraftSnapshot } from '../composer/message-queue';
import type { SlashCommandDefinition } from '../composer/slash-commands';
import { memoryRegistry } from '../context/memory';
import type { QueuedSlashCommandResult, useAssistantStore } from '../store';

export interface SlashExecutorContext {
  assistant: ReturnType<typeof useAssistantStore>;
  workspace: ReturnType<typeof useWorkspaceStore>;
  runtime: ReturnType<typeof useWorkbenchRuntime>;
  panel: Ref<HTMLElement | undefined>;
  /** The composer input (caret control only). */
  textarea: Readonly<Ref<ComposerTextControl | undefined>>;
  notice: Ref<string>;
  skillDismissedAt: Ref<number | null>;
  focusComposerEnd: () => void;
  refreshAllComposerTriggers: () => void;
}

export async function runAssistantSlashCommand(
  ctx: SlashExecutorContext,
  command: SlashCommandDefinition,
  args = '',
  options?: { fromQueue?: boolean; queuedDraft?: AssistantDraftSnapshot },
): Promise<Exclude<QueuedSlashCommandResult, 'not-handled'>> {
  const { assistant, workspace, runtime, panel, textarea, notice, skillDismissedAt } = ctx;
  const fromQueue = !!options?.fromQueue;
  const trimmedArgs = args.trim();
  notice.value = '';

  switch (command.id) {
    case 'btw': {
      const question = trimmedArgs;
      if (!question) {
        if (!fromQueue) assistant.prompt = '/btw ';
        notice.value = t('请在 /btw 后输入想顺便问的问题');
        if (!fromQueue) ctx.focusComposerEnd();
        return 'pause';
      }
      if (!fromQueue) assistant.prompt = '';
      void assistant.askBtw(question);
      return 'continue';
    }
    case 'plan':
    case 'goal':
    case 'grill-me':
    case 'learn': {
      assistant.prompt = trimmedArgs ? `/${command.name} ${trimmedArgs}` : `/${command.name}`;
      await assistant.send();
      return 'continue';
    }
    case 'compact': {
      if (!fromQueue) assistant.prompt = '';
      if (!assistant.session?.messages.length) {
        notice.value = t('当前会话暂无可压缩的消息');
        return 'continue';
      }
      const completed = await assistant.compactCurrentSession(trimmedArgs || undefined);
      if (completed && !assistant.error) {
        notice.value = t('已压缩当前会话上下文');
        return 'continue';
      }
      return 'pause';
    }
    case 'new': {
      if (trimmedArgs) {
        assistant.newSession({ preserveQueue: fromQueue, preserveDraft: true });
        notice.value = t('已新建会话');
        if (fromQueue && options?.queuedDraft) {
          return { sendDraft: { ...options.queuedDraft, prompt: trimmedArgs } };
        }
        assistant.prompt = trimmedArgs;
        await assistant.send();
        return 'continue';
      }
      assistant.newSession(fromQueue ? { preserveQueue: true, preserveDraft: true } : undefined);
      notice.value = t('已新建会话');
      if (!fromQueue) void nextTick(() => textarea.value?.focus({ preventScroll: true }));
      return 'continue';
    }
    case 'fork': {
      const lastMessage = assistant.session?.messages.at(-1);
      if (!lastMessage) {
        if (!fromQueue && !trimmedArgs) assistant.prompt = '';
        notice.value = t('当前会话暂无消息，无法分叉');
        return trimmedArgs ? 'pause' : 'continue';
      }
      if (!fromQueue && !trimmedArgs) assistant.prompt = '';
      await assistant.forkSession(
        lastMessage.id,
        fromQueue || trimmedArgs ? { preserveQueue: fromQueue, preserveDraft: true } : undefined,
      );
      if (assistant.error) return 'pause';
      notice.value = t('已从当前最新消息分叉新会话');
      if (trimmedArgs) {
        if (fromQueue && options?.queuedDraft) {
          return { sendDraft: { ...options.queuedDraft, prompt: trimmedArgs } };
        }
        assistant.prompt = trimmedArgs;
        await assistant.send();
        return 'continue';
      }
      if (!fromQueue) void nextTick(() => textarea.value?.focus({ preventScroll: true }));
      return 'continue';
    }
    case 'clear': {
      assistant.prompt = '';
      assistant.files = [];
      assistant.selection = null;
      assistant.pluginContextKeys = [];
      for (const item of [...assistant.attachments]) {
        assistant.removeAttachment(item.id);
      }
      notice.value = t('已清空草稿与已选上下文');
      if (!fromQueue) void nextTick(() => textarea.value?.focus({ preventScroll: true }));
      return 'continue';
    }
    case 'model': {
      if (!fromQueue) assistant.prompt = '';
      panel.value?.querySelector<HTMLButtonElement>(`[aria-label="${t('选择助手模型')}"]`)?.click();
      return 'pause';
    }
    case 'skills': {
      await assistant.refreshSkills();
      if (!assistant.availableSkills.length) {
        if (!fromQueue) assistant.prompt = '';
        notice.value = t('当前未发现 Agent Skill（可在 .tano/skills/ 或 .agents/skills/ 添加 SKILL.md）');
        return 'continue';
      }
      assistant.prompt = '$';
      skillDismissedAt.value = null;
      void nextTick(() => {
        textarea.value?.focus({ preventScroll: true });
        textarea.value?.setSelectionRange(1, 1);
        ctx.refreshAllComposerTriggers();
      });
      return 'pause';
    }
    case 'memory': {
      if (!fromQueue) assistant.prompt = '';
      const wsId = workspace.workspace?.id;
      if (!wsId) {
        notice.value = t('请先打开工作区');
        return 'continue';
      }
      try {
        const provider = memoryRegistry.active();
        const recalled = await provider.recall({
          workspaceId: wsId,
          query: args || ' ',
          limit: 5,
        });
        if (!recalled.items.length && !recalled.profileSummary) {
          notice.value = args
            ? t('记忆提供方「{0}」中未找到与「{1}」相关的记录', [provider.name, args])
            : t('记忆提供方「{0}」当前暂无长期记忆', [provider.name]);
        } else {
          const preview = recalled.items
            .slice(0, 3)
            .map(item => item.content.slice(0, 40))
            .join('；');
          notice.value = args
            ? t('记忆检索「{0}」命中 {1} 条：{2}', [args, recalled.items.length, preview || recalled.profileSummary?.slice(0, 60) || ''])
            : t('当前记忆提供方：{0} · 已命中 {1} 条记录{2}', [
                provider.name,
                recalled.items.length,
                preview ? `（${preview}）` : '',
              ]);
        }
      } catch (reason) {
        notice.value = t('读取长期记忆失败：{0}', [String(reason)]);
      }
      if (!fromQueue) void nextTick(() => textarea.value?.focus({ preventScroll: true }));
      return 'continue';
    }
    case 'mcp': {
      if (!fromQueue) assistant.prompt = '';
      const wsId = workspace.workspace?.id;
      const nativeDesktop = runtime.native && !runtime.mobile && runtime.adapter.mode === 'desktop';
      if (!nativeDesktop || !wsId) {
        notice.value = t('外部 MCP 服务仅在桌面端工作区可用');
        return 'continue';
      }
      try {
        const bridge = await loadExternalMcpBridge({ workspaceId: wsId, nativeDesktop });
        if (!bridge.deferredGroups.length) {
          notice.value = t('未检测到已连接的外部 MCP 服务（可在 .tano/mcp.json 配置）');
        } else {
          const summary = bridge.deferredGroups
            .map(group => `${group.id.replace(/^mcp:/, '')}(${group.tools.length})`)
            .join('、');
          notice.value = t('已连接 {0} 个外部 MCP 服务：{1}', [bridge.deferredGroups.length, summary]);
        }
      } catch (reason) {
        notice.value = t('检查 MCP 服务失败：{0}', [String(reason)]);
      }
      if (!fromQueue) void nextTick(() => textarea.value?.focus({ preventScroll: true }));
      return 'continue';
    }
    case 'coding': {
      if (!assistant.canUseCodingMode) {
        if (!fromQueue && !trimmedArgs) assistant.prompt = '';
        notice.value = t('当前环境不支持代码与终端模式');
        return trimmedArgs ? 'pause' : 'continue';
      }
      if (trimmedArgs) {
        if (!assistant.codingMode) assistant.setCodingMode(true);
        notice.value = t('已开启桌面代码编辑与终端模式');
        if (fromQueue && options?.queuedDraft) {
          return { sendDraft: { ...options.queuedDraft, prompt: trimmedArgs } };
        }
        assistant.prompt = trimmedArgs;
        await assistant.send();
        return 'continue';
      }
      if (!fromQueue) assistant.prompt = '';
      assistant.toggleCodingMode();
      notice.value = assistant.codingMode
        ? t('已开启桌面代码编辑与终端模式')
        : t('已切换为纯文档助手模式');
      if (!fromQueue) void nextTick(() => textarea.value?.focus({ preventScroll: true }));
      return 'continue';
    }
  }
}
