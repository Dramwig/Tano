<script setup lang="ts">
import { useWindowContext } from '@tano.page/workbench/windows/context';
const windowContext = useWindowContext();
const { window, document } = windowContext;
const getComputedStyle = (element: Element, pseudo?: string | null) => window.getComputedStyle(element, pseudo);
const ResizeObserver = (window as Window & typeof globalThis).ResizeObserver;
import { isElement, isButtonElement } from '@tano.page/editor/dom-realm';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { MOTION_DURATION, canAnimate, captureList, spring, springEasing } from '@tano.page/editor/motion';
import { animate } from 'motion/mini';
import LoadingSkeleton from '@tano.page/workbench/shell/components/LoadingSkeleton.vue';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { vEnterStagger } from '@tano.page/workbench/shell/layout/enter-stagger';
import { assistantCopy } from '../language';
import { computed, defineAsyncComponent, defineComponent, Fragment, getCurrentInstance, h, inject, provide, render as renderVNode, shallowRef, type Component, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { agentInboxKey, type useAgentInboxController } from '../agents/agent-controller';
import { ArrowDown, ArrowLeft, ArrowUp, AtSign, Brain, Code, Eraser, ExternalLink, File as FileIcon, Flame, FoldVertical, GraduationCap, Info, ListChecks, MessageSquarePlus, Server, Sheet, Target, Wand, Bot, Check, ChevronDown, ChevronRight, ChevronsRight, CircleAlert, Copy, Cpu, createLucideIcon, FilePlus2, FileText, GitBranch, History, LoaderCircle, MessageCircle, MessageCirclePlus, Mic, Minus, MoreHorizontal, Pencil, Plug, Plus, RefreshCw, Reply, Quote, Search, Settings2, Sparkles, Square, SquareSlash, Terminal, Trash2, Undo2, X } from 'lucide-vue-next';
import { confirmEntryReferenceDrop, droppedEntryReferences, editableDocumentKind, entryReferenceDragType, fileHandlers, isDataTableFilePath, referenceMarkdown } from '@tano.page/protocol';
import type { AssistantAttachmentInfo, AssistantMessage, AssistantProposal, AssistantReasoningSelection, AssistantSkillSummary, AssistantSource, ReferenceIdentity } from '@tano.page/protocol';
import {
  applySkillSelection,
  detectSkillTrigger,
  filterSkills,
  type SkillTrigger,
} from '../skills';
import { assistantConnectionRequiredMessage, useAssistantStore } from '../store';
import { isAssistantFile } from '../context/files';
import { clipboardAssistantFiles, fingerprintAttachmentFile, isWorkspaceAttachableFile, type AssistantDraftAttachment } from '../context/attachments';
import { runAssistantSlashCommand } from '../panel/slash-executor';
import { assistantToolLabel, assistantAnswerText } from '../results';
import type { AssistantDisplayMode, QueuedSlashCommandResult } from '../store';
import type { AssistantDraftSnapshot } from '../composer/message-queue';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { nativeOs } from '@tano.page/workbench/platform/platform';
import { resolveAssistantExtension, useWorkbenchRuntime, type WorkbenchAssistantStarter } from '@tano.page/workbench/runtime';
import {
  buildMentionCandidates,
  detectMentionTrigger,
  formatPluginMentionToken,
  type MentionCandidate,
  type MentionFileEntry,
  type MentionTrigger,
} from '../context/mention-autocomplete';
import {
  applySlashCommandFill,
  detectSlashCommandTrigger,
  filterSlashCommands,
  findSlashCommandTokens,
  listAssistantSlashCommands,
  parseSlashCommandInvocation,
  slashCommandRequiresModel,
  type SlashCommandDefinition,
  type SlashCommandTrigger,
} from '../composer/slash-commands';
import { followContentHeight } from '../composer/height-tween';
import { ComposerEditor, type ComposerEditorSegment } from '../composer/composer-editor';
import { fileIconRegistry, fileIconRegistryKey } from '@tano.page/workbench/file-icons/registry';
import { isTableTab, tableFileId } from '../context/data-tables';
import { composerContextKind, mergeWelcomeStarters, welcomeHeading, welcomeStarters, type ActiveFileKind, type WelcomeStarter } from '../composer/welcome-starters';
import { insertTranscriptAtCaret, useVoiceInput, useVoiceInputShortcuts } from '../composer/voice-input';
import {
  appendInlineReferences,
  findInlineReferences,
  indexInlineTargets,
  removeInlineReferences,
  insertInlineReference,
  insertInlineReferences,
  padInlineReferences,
  paddedInlineRanges,
  REFERENCE_PAD,
  splitInlineReferences,
  type InlineReferenceTarget,
} from '../composer/inline-references';
import ResourceIcon from '@tano.page/workspace/files/components/ResourceIcon.vue';
import AssistantChangeList from './proposals/AssistantChangeList.vue';
import AssistantConnectionAvatar from './settings/AssistantConnectionAvatar.vue';
import AssistantModelIcon from './settings/AssistantModelIcon.vue';
import AssistantGenerationHint from './AssistantGenerationHint.vue';
import AssistantButterfly from './AssistantButterfly.vue';
import AssistantMessageBody from './AssistantMessageBody.vue';
import AgentSuiteNotices from '@tano.page/workbench/kernel/AgentSuiteNotices.vue';
import AssistantQueueTray from './AssistantQueueTray.vue';
import AssistantImageLightbox from './AssistantImageLightbox.vue';
import ConversationControls from '../conversation/ConversationControls.vue';
import { useConversationChrome } from '../conversation/host';
import { AssistantMarkdownEditor as MarkdownEditor } from '../distro/async-components';
import { defaultShortcutBindings, shortcutAriaLabel, shortcutKeys } from '@tano.page/workbench/shell/navigation/shortcuts';
import type { ShortcutBinding } from '@tano.page/workbench/shell/navigation/shortcuts';
import { ASSISTANT_SIDEBAR_MIN_WIDTH, useAssistantSidebarResize } from '../panel/use-sidebar-resize';

const AssistantQuestionCard = defineAsyncComponent(() => import('./AssistantQuestionCard.vue'));
const VoiceInputBar = defineAsyncComponent(() => import('./VoiceInputBar.vue'));
const AgentInboxPanel = defineAsyncComponent(() => import('./AgentInboxPanel.vue'));

const assistant = useAssistantStore();
const workspace = useWorkspaceStore();
const runtime = useWorkbenchRuntime();
const assistantExtension = computed(() => resolveAssistantExtension(runtime));
const props = defineProps<{ compact?: boolean; fullscreenTarget?: string | HTMLElement; navigationVisible?: boolean; toggleShortcut?: ShortcutBinding; voiceShortcut?: ShortcutBinding; windowed?: boolean; canOpenWindow?: boolean }>();
const activeVoiceShortcut = computed<ShortcutBinding>(() =>
  props.voiceShortcut !== undefined ? props.voiceShortcut : defaultShortcutBindings.voiceInput,
);
const emit = defineEmits<{ openReference: [identity: ReferenceIdentity]; revealSelection: [source: AssistantSource]; openSettings: []; closed: []; showNavigation: [] }>();
let pendingCloseEmit = false;
function afterPanelLeave() {
  if (!assistant.opened) {
    if (resizingSidebar.value) pendingCloseEmit = true;
    else emit('closed');
  }
}
// Keep the destination while disabled so re-enabling Teleport updates its target.
const teleportTarget = computed<string | HTMLElement>(previous => assistant.displayMode === 'sidebar' || assistant.displayMode === 'window' ? previous ?? document.body
  : assistant.displayMode === 'fullscreen' ? props.fullscreenTarget ?? document.body : document.body);
const section = ref<'conversation' | 'history' | 'inbox'>('conversation');
const agentInbox = inject<ReturnType<typeof useAgentInboxController> | undefined>(agentInboxKey, undefined);
const hasAgentInbox = computed(() => !!agentInbox?.bindings.value.length);
const activeAgentTasks = computed(() => agentInbox?.tasks.value.filter(task => ['queued', 'running', 'waiting'].includes(task.status)).length ?? 0);
// Leave the inbox view if the last robot disappears (e.g. workspace switch).
watch(hasAgentInbox, has => { if (!has && section.value === 'inbox') section.value = 'conversation'; });
const query = ref('');
const conversationChrome = useConversationChrome();
const messages = ref<HTMLElement>();
const welcomeButterfly = ref<InstanceType<typeof AssistantButterfly>>();
const notice = ref('');
const manualModelId = ref('');
const deleting = ref<string>();
const exportMessage = ref<AssistantMessage>();
const exportPath = ref(t('助手结果.md'));
const visibleMessages = ref(30);
const panel = ref<HTMLElement>();
let modeAnimation: Animation | undefined;
function cancelModeAnimation() {
  modeAnimation?.cancel();
  modeAnimation = undefined;
}
const canResizeSidebar = computed(() => !props.compact && !props.windowed && assistant.displayMode === 'sidebar');
const {
  resizingSidebar,
  sidebarWidthStyle,
  ariaValueNow: sidebarAriaValueNow,
  widthLimit: sidebarWidthLimit,
  startSidebarResize,
  resizeSidebarWithKeyboard,
  resetWidth: resetSidebarWidth,
  constrainToContainer: constrainSidebarWidth,
} = useAssistantSidebarResize({
  window,
  document,
  panel,
  enabled: canResizeSidebar,
  opened: computed(() => assistant.opened),
  setOpened: value => { assistant.opened = value; },
  onStart: cancelModeAnimation,
  onFinish: () => {
    if (!assistant.opened && pendingCloseEmit) {
      pendingCloseEmit = false;
      emit('closed');
    }
  },
});
const popover = ref<'model' | 'reasoning' | 'add' | 'history' | 'more' | null>(null);
const mentionTrigger = ref<MentionTrigger | null>(null);
const mentionDismissedAt = ref<number | null>(null);
const mentionActiveIndex = ref(0);
const slashTrigger = ref<SlashCommandTrigger | null>(null);
const slashDismissedAt = ref<number | null>(null);
const slashActiveIndex = ref(0);
const skillTrigger = ref<SkillTrigger | null>(null);
const skillDismissedAt = ref<number | null>(null);
const skillActiveIndex = ref(0);
const isComposing = ref(false);
// 未聚焦时只给一句简短邀请；点进输入框后再提示 @ / $ 触发符，避免静止态信息过载。
const textareaFocused = ref(false);
const composerPlaceholder = computed(() => {
  if (voice.state.value === 'requesting') return t('等待授权');
  if (voice.state.value === 'recording') return t('正在聆听，请说话…');
  if (voice.state.value === 'transcribing') return t('正在转录语音…');
  if (assistant.pendingUserInput) return t('或直接输入并按 Enter 立即发送…');
  if (assistant.busy) return t('助手正在回复… 输入下一条消息按 Enter 排队');
  return textareaFocused.value ? t('输入 @ 引用、/ 命令、$ 技能') : t('问问同页助手…');
});
function displayIcon(name: string, region: { x: string; y: string; width: string; height: string }) {
  return createLucideIcon(name, [
    ['rect', { x: '2', y: '4', width: '20', height: '16', rx: '2', key: 'frame' }],
    ['rect', { ...region, rx: '0.5', fill: 'currentColor', stroke: 'none', class: 'assistant-mode-region', key: 'region' }],
  ]);
}
const allDisplayModes = [
  { id: 'sidebar', get label() { return t('侧栏'); }, icon: displayIcon('AssistantSidebar', { x: '15', y: '6', width: '5', height: '12' }) },
  { id: 'floating', get label() { return t('浮动'); }, icon: displayIcon('AssistantFloating', { x: '15', y: '12', width: '5', height: '6' }) },
  { id: 'fullscreen', get label() { return t('全屏'); }, icon: displayIcon('AssistantFullscreen', { x: '4', y: '6', width: '16', height: '12' }) },
  { id: 'window', get label() { return t('独立窗口'); }, icon: ExternalLink },
] as const;
const displayModes = computed(() => props.canOpenWindow ? allDisplayModes : allDisplayModes.filter(mode => mode.id !== 'window'));
const floatingRect = ref<{ left: number; top: number; width: number; height: number }>();
const floatingStyle = computed(() => !props.compact && assistant.displayMode === 'floating' && floatingRect.value ? {
  left: `${floatingRect.value.left}px`, top: `${floatingRect.value.top}px`,
  width: `${floatingRect.value.width}px`, height: `${floatingRect.value.height}px`, right: 'auto', bottom: 'auto',
} : {});
let floatingGesture: { pointer: number; target: HTMLElement; x: number; y: number; rect: NonNullable<typeof floatingRect.value> } | undefined;
const modelView = ref<'main' | 'connections' | 'manual'>('main');
const modelQuery = ref('');
const searchingModels = ref(false);
const searchingAdd = ref(false);
const addView = ref<'main' | 'skills'>('main');
const historyQuery = ref('');
const searchingHistory = ref(false);
const menuMaxHeight = ref(440);
const menuPosition = ref({ left: '0px', bottom: '0px' });
const showLatest = ref(false);
let popoverTrigger: HTMLButtonElement | undefined;
let composerObserver: ResizeObserver | undefined;
const title = computed(() => assistant.session?.messages.length ? assistant.session.title : t('新助手会话'));
const backgroundRunningCount = computed(() =>
  assistant.runningSessionIds.filter(id => id !== assistant.session?.id).length,
);
const modelLabel = computed(() => assistant.modelId === 'cli-default' ? t('CLI 默认模型') : assistant.modelId || t('选择模型'));
const controlsLocked = computed(() => assistant.busy || assistant.applying || assistant.loading);
const draftLocked = computed(() => assistant.applying || assistant.loading);
const reasoningChoices: { id: AssistantReasoningSelection; label: string; short: string; detail: string }[] = [
  { id: 'low', get label() { return t('推理强度::低'); }, get short() { return t('推理强度::低'); }, get detail() { return t('日常问答，优先速度'); } },
  { id: 'medium', get label() { return t('推理强度::中'); }, get short() { return t('推理强度::中'); }, get detail() { return t('平衡速度与质量'); } },
  { id: 'high', get label() { return t('推理强度::高'); }, get short() { return t('推理强度::高'); }, get detail() { return t('复杂分析'); } },
  { id: 'xhigh', get label() { return t('很高'); }, get short() { return t('很高'); }, get detail() { return t('更深入推理'); } },
  { id: 'max', get label() { return t('最高'); }, get short() { return t('最高'); }, get detail() { return t('更多推理，更长等待'); } },
  { id: 'ultra', get label() { return t('极高'); }, get short() { return t('极高'); }, get detail() { return t('更多推理，更长等待'); } },
  { id: 'cli-default', get label() { return t('沿用 CLI 设置'); }, get short() { return t('默认'); }, get detail() { return t('使用本机 Codex 的推理配置'); } },
];
const reasoningLabel = computed(() => reasoningChoices.find(choice => choice.id === assistant.reasoningEffort)?.short ?? t('默认'));
const modelOptions = computed(() => {
  const models = [...assistant.models];
  if (assistant.modelId && !models.includes(assistant.modelId)) models.unshift(assistant.modelId);
  return models;
});
const listedModels = computed(() => modelOptions.value.filter(id => id.toLocaleLowerCase().includes(modelQuery.value.toLocaleLowerCase())));
const historyGroups = computed(() => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const groups = [{ get label() { return t('今天'); }, sessions: [] as typeof assistant.sessions }, { get label() { return t('昨天'); }, sessions: [] as typeof assistant.sessions }, { get label() { return t('更早'); }, sessions: [] as typeof assistant.sessions }];
  for (const session of [...assistant.sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (!session.title.toLocaleLowerCase().includes(historyQuery.value.toLocaleLowerCase())) continue;
    groups[session.updatedAt >= today.getTime() ? 0 : session.updatedAt >= yesterday.getTime() ? 1 : 2]!.sessions.push(session);
  }
  return groups.filter(group => group.sessions.length);
});
const activeFileKind = computed<ActiveFileKind | undefined>(() => {
  if (assistant.files.length === 1) {
    const fileId = assistant.files[0]!;
    const entry = workspace.workspace?.files.find(item => item.id === fileId);
    if (entry && isDataTableFilePath(entry.path)) return 'table';
    const openDoc = workspace.documents.find(item => item.id === fileId);
    if (openDoc?.format === 'code' || (entry && editableDocumentKind(entry.path) === 'code')) return 'code';
    return 'document';
  }
  if (isTableTab(workspace.activeId)) return 'table';
  if (workspace.active) return workspace.active.format === 'code' ? 'code' : 'document';
  if (workspace.activeId.startsWith('attachment:')) {
    const attachment = workspace.tabs.find(tab => tab.id === workspace.activeId)?.attachment;
    if (attachment) {
      const preview = fileHandlers.resolve(attachment.path).preview;
      if (preview === 'image') return 'image';
      if (preview === 'pdf') return 'pdf';
      return 'file';
    }
  }
  return undefined;
});
const composerContext = computed(() => composerContextKind({
  hasSelection: !!assistant.selection,
  fileCount: assistant.files.length,
  attachmentCount: assistant.attachments.length,
  hasActiveDocument: !!workspace.active,
  activeFileKind: activeFileKind.value,
  attachmentKinds: assistant.attachments.map(item => item.kind),
}));
type WelcomeItem =
  | { kind: 'builtin'; id: string; label: string; icon: Component; starter: WelcomeStarter }
  | { kind: 'extension'; id: string; label: string; icon: Component; starter: WorkbenchAssistantStarter };
// Built-in, workbench and plugin starters share one list capped at four.
const welcomeItems = computed<WelcomeItem[]>(() => mergeWelcomeStarters<WelcomeItem, WelcomeItem>(
  composerContext.value,
  welcomeStarters(composerContext.value, assistantCopy(uiLocale.value).starters, t)
    .map(starter => ({ kind: 'builtin', id: starter.id, label: starter.label, icon: starter.icon, starter })),
  extensionStarters.value.map(starter => ({ kind: 'extension', id: `extension-${starter.id}`, label: starter.label, icon: starter.icon ?? Sparkles, starter })),
));
const welcomeTitle = computed(() => welcomeHeading(composerContext.value, t));
const extensionStarters = computed(() =>
  assistantExtension.value?.starters?.({ demo: assistant.demo }) ?? [],
);
const slashCommands = computed(() =>
  listAssistantSlashCommands(
    {
      canUseCodingMode: assistant.canUseCodingMode,
      codingMode: assistant.codingMode,
      hasMessages: !!assistant.session?.messages.length,
      skillCount: assistant.availableSkills.length,
      demo: assistant.demo,
    },
    t,
  ),
);
const slashOptions = computed(() =>
  slashTrigger.value
    ? filterSlashCommands(slashCommands.value, slashTrigger.value.query, {
        inlineOnly: !!slashTrigger.value.inline,
      })
    : [],
);
const slashMenuOpen = computed(
  () =>
    !!slashTrigger.value &&
    (!slashTrigger.value.inline || slashOptions.value.length > 0) &&
    !draftLocked.value,
);
const pendingSlashInvocation = computed(() => {
  const parsed = parseSlashCommandInvocation(assistant.prompt, slashCommands.value);
  if (!parsed) return null;
  if (assistant.attachments.length && !slashCommandRequiresModel(parsed)) return null;
  return parsed;
});
const pendingSubmitRequiresModel = computed(
  () => !pendingSlashInvocation.value || slashCommandRequiresModel(pendingSlashInvocation.value),
);
const mentionFiles = computed<MentionFileEntry[]>(() =>
  (workspace.workspace?.files ?? [])
    .filter(file => file.kind === 'file')
    .map(file => ({
      id: file.id,
      name: file.name,
      path: file.path,
      isAssistantDoc: isAssistantFile(file.path),
    })),
);
const hasMentionSources = computed(
  () => workspace.pluginContextProviders.length > 0 || mentionFiles.value.length > 0,
);
// 引用写进正文：`@路径` / `@插件` / `@附件` 文本串就是唯一事实来源；输入框把引用渲染成不可编辑的「图标/缩略图 + 名称」内联元素，
// 并让 assistant.files / pluginContextKeys / attachments 跟着正文里的引用增删（支持撤销恢复）。
type ComposerReference = InlineReferenceTarget & { label: string; path?: string; attaches: boolean; previewUrl?: string; dims?: string };
interface ImagePreviewInfo {
  url: string;
  dims?: string;
}
const genericClipboardImageName = /^(?:image(?:\s*\((\d+)\))?\.(?:png|jpe?g|webp|gif)|blob(?:\s*\((\d+)\))?)$/i;
function attachmentDisplayName(name: string): string {
  const match = genericClipboardImageName.exec(name.trim());
  if (!match) return name;
  const index = Number(match[1] ?? match[2] ?? '1');
  return t('图片 {0}', [index]);
}
function attachmentTokenPath(item: Pick<AssistantDraftAttachment, 'name' | 'workspacePath'>): string {
  return item.workspacePath ?? item.name;
}
function attachmentChipLabel(item: Pick<AssistantDraftAttachment, 'name' | 'workspacePath'>): string {
  return item.workspacePath ?? attachmentDisplayName(item.name);
}
function sentAttachmentLabel(attachment: Pick<AssistantAttachmentInfo, 'name'>): string {
  const isWorkspaceFile = mentionFiles.value.some(file => file.path === attachment.name);
  return isWorkspaceFile ? attachment.name : attachmentDisplayName(attachment.name);
}
// 记录当前草稿里粘贴过的附件与图片预览 URL，删除行内引用后再按 Ctrl+Z 撤销时可以还原。
const knownAttachments = shallowRef(new Map<string, AssistantDraftAttachment>());
const attachmentPreviews = shallowRef(new Map<string, ImagePreviewInfo>());
const sentImagePreviews = shallowRef(new Map<string, ImagePreviewInfo>());
const createdObjectUrls = new Set<string>();
function ensureAttachmentPreviews(items: readonly AssistantDraftAttachment[]) {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  let updated: Map<string, ImagePreviewInfo> | undefined;
  for (const item of items) {
    if (item.kind !== 'image' || attachmentPreviews.value.has(item.id)) continue;
    const url = URL.createObjectURL(item.file);
    createdObjectUrls.add(url);
    updated ??= new Map(attachmentPreviews.value);
    updated.set(item.id, { url });
    if (typeof Image !== 'undefined') {
      const probe = new Image();
      probe.onload = () => {
        if (!probe.naturalWidth || !probe.naturalHeight) return;
        const dims = `${probe.naturalWidth}×${probe.naturalHeight}`;
        const current = attachmentPreviews.value.get(item.id);
        if (current && current.url === url && current.dims !== dims) {
          const next = new Map(attachmentPreviews.value);
          next.set(item.id, { url, dims });
          attachmentPreviews.value = next;
        }
        let sentUpdated: Map<string, ImagePreviewInfo> | undefined;
        for (const [key, info] of sentImagePreviews.value) {
          if (info.url === url && info.dims !== dims) {
            sentUpdated ??= new Map(sentImagePreviews.value);
            sentUpdated.set(key, { url, dims });
          }
        }
        if (sentUpdated) sentImagePreviews.value = sentUpdated;
      };
      probe.src = url;
    }
  }
  if (updated) attachmentPreviews.value = updated;
}
function rememberAttachments(items: readonly AssistantDraftAttachment[]) {
  ensureAttachmentPreviews(items);
  if (!items.some(item => !knownAttachments.value.has(item.id))) return;
  const next = new Map(knownAttachments.value);
  for (const item of items) next.set(item.id, item);
  knownAttachments.value = next;
}
// 附件变更时同步生成图片预览 URL，确保内联芯片首次渲染就能带上缩略图而不是先渲染普通图标再被节点池复用。
watch(() => assistant.attachments, rememberAttachments, { immediate: true, flush: 'sync' });
function clearKnownAttachments() {
  if (knownAttachments.value.size) knownAttachments.value = new Map();
}
function captureSentImagePreviews(beforeCount: number, sentAttachments: readonly AssistantDraftAttachment[]) {
  if (!sentAttachments.length) return;
  const sessionMessages = assistant.session?.messages ?? [];
  if (sessionMessages.length <= beforeCount) return;
  const userMessage = sessionMessages.slice(beforeCount).find(message => message.role === 'user');
  if (!userMessage?.attachments?.length) return;
  let updated: Map<string, ImagePreviewInfo> | undefined;
  for (const item of sentAttachments) {
    const preview = attachmentPreviews.value.get(item.id);
    if (!preview) continue;
    updated ??= new Map(sentImagePreviews.value);
    updated.set(`${userMessage.id}:${attachmentTokenPath(item)}`, preview);
  }
  if (updated) sentImagePreviews.value = updated;
}
onBeforeUnmount(() => {
  for (const url of createdObjectUrls) URL.revokeObjectURL(url);
  createdObjectUrls.clear();
});
const composerReferenceTargets = computed<ComposerReference[]>(() => {
  const previews = attachmentPreviews.value;
  const activeAttachmentIds = new Set(assistant.attachments.map(item => item.id));
  const archivedAttachments: ComposerReference[] = [];
  for (const [id, item] of knownAttachments.value) {
    if (activeAttachmentIds.has(id)) continue;
    const preview = previews.get(id);
    const tokenPath = attachmentTokenPath(item);
    archivedAttachments.push({
      kind: 'attachment', id, token: `@${tokenPath}`, label: attachmentChipLabel(item),
      path: tokenPath, attaches: true, previewUrl: preview?.url, dims: preview?.dims,
    });
  }
  return [
    ...assistant.attachments.map(item => {
      const preview = previews.get(item.id);
      const tokenPath = attachmentTokenPath(item);
      return {
        kind: 'attachment' as const, id: item.id, token: `@${tokenPath}`, label: attachmentChipLabel(item),
        path: tokenPath, attaches: true, previewUrl: preview?.url, dims: preview?.dims,
      };
    }),
    // 已移除但保留在撤销记忆中的附件需排在普通工作区文件之前，Ctrl+Z 撤销恢复 `@路径` 时才能重新挂回附件。
    ...archivedAttachments,
    ...workspace.pluginContextProviders.map(entry => ({
      kind: 'plugin' as const, id: entry.key, token: formatPluginMentionToken(entry, workspace.pluginContextProviders),
      label: entry.provider.label, attaches: true,
    })),
    ...mentionFiles.value.map(file => ({
      kind: 'file' as const, id: file.id, token: `@${file.path}`, label: file.path, path: file.path, attaches: file.isAssistantDoc,
    })),
  ];
});
const composerReferenceIndex = computed(() => indexInlineTargets(composerReferenceTargets.value));
const composerReferenceById = computed(() => new Map(composerReferenceTargets.value.map(target => [`${target.kind}:${target.id}`, target])));
// 引用两侧各自带一个 EN SPACE 作为分隔字符，整段（含分隔字符）在输入框里是一个不可拆分的引用元素。
function composerSegments(text: string): ComposerEditorSegment[] {
  const ranges = paddedInlineRanges(text, findInlineReferences(text, composerReferenceIndex.value));
  const segments: ComposerEditorSegment[] = splitInlineReferences(text, ranges).map(segment => segment.kind === 'text'
    ? segment
    : { kind: 'reference' as const, text: segment.text, key: `${segment.target.kind}:${segment.target.id}` });
  // 已识别的斜杠命令（后面跟了空白、位置合法）同样显示为不可拆分的命令标签；正在输入的那个保持普通文字。
  const commands = slashCommands.value;
  return segments.flatMap(segment => {
    if (segment.kind !== 'text' || !segment.text.includes('/')) return [segment];
    // 只有整段文本开头的那段才允许非内联命令（/clear、/model 等只认行首）。
    const tokens = findSlashCommandTokens(segment.text, commands, { leading: segment === segments[0] });
    if (!tokens.length) return [segment];
    const parts: ComposerEditorSegment[] = [];
    let cursor = 0;
    for (const token of tokens) {
      if (token.start > cursor) parts.push({ kind: 'text', text: segment.text.slice(cursor, token.start) });
      parts.push({ kind: 'reference', text: segment.text.slice(token.start, token.end), key: `${SLASH_REFERENCE_PREFIX}${token.command.id}` });
      cursor = token.end;
    }
    if (cursor < segment.text.length) parts.push({ kind: 'text', text: segment.text.slice(cursor) });
    return parts;
  });
}
const SLASH_REFERENCE_PREFIX = 'slash:';
function slashCommandOfReference(key: string | undefined) {
  if (!key?.startsWith(SLASH_REFERENCE_PREFIX)) return undefined;
  const id = key.slice(SLASH_REFERENCE_PREFIX.length);
  return slashCommands.value.find(command => command.id === id);
}
watch(slashCommands, () => composerEditor.value?.refresh());
// 引用元素由编辑器自己创建（不经 Vue 模板），图标用 render() 挂进去；文件图标主题沿用当前注入的注册表。
const composerIconRegistry = inject(fileIconRegistryKey, fileIconRegistry);
const composerAppContext = getCurrentInstance()?.appContext ?? null;
const ComposerReferenceContent = defineComponent({
  props: {
    path: { type: String, default: undefined },
    name: { type: String, required: true },
    previewUrl: { type: String, default: undefined },
  },
  setup(reference) {
    provide(fileIconRegistryKey, composerIconRegistry);
    return () => [
      reference.previewUrl
        ? h('img', { class: 'assistant-inline-reference-thumb', src: reference.previewUrl, alt: '' })
        : reference.path
          ? h(ResourceIcon, { path: reference.path, size: 13 })
          : h(Plug, { size: 12 }),
      h('span', { class: 'assistant-inline-reference-name' }, reference.name),
    ];
  },
});
const inlineReferencePrefix = new RegExp(`^${REFERENCE_PAD}?@`);
const inlineReferenceSuffix = new RegExp(`${REFERENCE_PAD}$`);
function inlineReferenceDisplayName(text: string) {
  return text.replace(inlineReferencePrefix, '').replace(inlineReferenceSuffix, '');
}
// Vue 的 render() 会同步冲刷排队中的 watcher；编辑器正在提交一次编辑时冲刷，会让旧的 prompt 值回写进输入框。
// 所以引用内容推迟到本次编辑结束后的微任务里挂载（仍在绘制之前，不会闪）。
const pendingComposerReferences = new Map<HTMLElement, () => void>();
function renderComposerReference(host: HTMLElement, segment: { text: string; key: string }) {
  const command = slashCommandOfReference(segment.key);
  if (command) return renderComposerSlashCommand(host, command);
  const target = composerReferenceById.value.get(segment.key);
  host.classList.add('assistant-inline-reference');
  host.dataset.kind = target?.kind ?? 'file';
  if (target?.previewUrl) host.dataset.hasPreview = 'true';
  else delete host.dataset.hasPreview;
  const name = target?.kind === 'attachment' ? target.label : inlineReferenceDisplayName(segment.text);
  const mount = () => {
    const vnode = h(ComposerReferenceContent, { path: target?.path, name, previewUrl: target?.previewUrl });
    vnode.appContext = composerAppContext;
    renderVNode(vnode, host);
  };
  pendingComposerReferences.set(host, mount);
  queueMicrotask(() => {
    if (pendingComposerReferences.get(host) !== mount) return;
    pendingComposerReferences.delete(host);
    mount();
  });
}
// 斜杠命令标签：图标 + 命令名（不带斜杠），悬停显示命令说明；值里仍是原样的 `/name`。
function renderComposerSlashCommand(host: HTMLElement, command: SlashCommandDefinition) {
  host.classList.add('assistant-inline-reference', 'assistant-inline-command');
  host.dataset.kind = 'command';
  const mount = () => {
    const vnode = h(Fragment, [
      h(slashCommandIcons[command.id] ?? Terminal, { size: 13 }),
      h('span', { class: 'assistant-inline-reference-name' }, command.name),
    ]);
    vnode.appContext = composerAppContext;
    renderVNode(vnode, host);
  };
  pendingComposerReferences.set(host, mount);
  queueMicrotask(() => {
    if (pendingComposerReferences.get(host) !== mount) return;
    pendingComposerReferences.delete(host);
    mount();
  });
}
function disposeComposerReference(host: HTMLElement) {
  if (pendingComposerReferences.delete(host)) return;
  queueMicrotask(() => renderVNode(null, host));
}
// 单层输入框：contenteditable 自己承载文字与光标，引用是占真实宽度的内联元素；撤销/重做也由编辑器统一托管。
const composerInput = ref<HTMLElement>();
const composerEditor = shallowRef<ComposerEditor>();
watch(composerInput, element => {
  composerEditor.value?.destroy();
  composerEditor.value = element ? new ComposerEditor(element, {
    value: assistant.prompt,
    maxLength: 20_000,
    segment: composerSegments,
    renderReference: renderComposerReference,
    disposeReference: disposeComposerReference,
    // 复制出去的是普通空格；粘贴回来时引用会重新补上自己的分隔字符。
    clipboardText: text => text.replaceAll(REFERENCE_PAD, ' '),
    onChange: onComposerChange,
    onSelectionChange: refreshAllComposerTriggers,
    onCompositionChange: composing => {
      isComposing.value = composing;
      if (composing) clearComposerReferenceHover();
      else refreshAllComposerTriggers();
    },
  }) : undefined;
}, { flush: 'post' });
onBeforeUnmount(() => composerEditor.value?.destroy());
watch(composerReferenceIndex, () => composerEditor.value?.refresh());
function onComposerChange(value: string) {
  clearComposerReferenceHover();
  if (assistant.prompt !== value) assistant.prompt = value;
  refreshAllComposerTriggers();
}
// 悬停引用：高亮整段并在上方显示完整路径（图片显示预览图，插件显示名称，斜杠命令显示说明）。
const composerReferenceHover = ref<{ element: HTMLElement; label: string; previewUrl?: string; dims?: string; prose?: boolean; x: number; y: number; visible: boolean } | null>(null);
let composerReferenceHoverTimer: ReturnType<typeof setTimeout> | undefined;
const composerReferenceTip = ref<HTMLElement>();
const messageImageHover = ref<{ url: string; label: string; dims?: string; x: number; y: number } | null>(null);
const imageLightbox = ref<{ url: string; label: string; dims?: string } | null>(null);
function formatWorkspaceFullPath(relativePath: string) {
  const root = workspace.workspace?.path ?? '';
  if (!root || !relativePath) return relativePath;
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${separator}${relativePath.replace(/[\\/]/g, separator)}`;
}
function composerReferenceLabel(target: ComposerReference) {
  if (target.kind === 'plugin') return target.label;
  if (target.kind === 'attachment') {
    const attachment = assistant.attachments.find(item => item.id === target.id) ?? knownAttachments.value.get(target.id);
    if (!attachment?.workspacePath) return target.label;
    return formatWorkspaceFullPath(attachment.workspacePath);
  }
  if (!target.path) return target.label;
  return formatWorkspaceFullPath(target.path);
}
function attachmentChipTooltip(item: AssistantDraftAttachment) {
  return item.workspacePath ? formatWorkspaceFullPath(item.workspacePath) : attachmentChipLabel(item);
}
function showComposerAttachmentHover(event: MouseEvent, item: AssistantDraftAttachment) {
  const preview = attachmentPreviews.value.get(item.id);
  const form = composerInput.value?.closest('.assistant-composer');
  const element = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  if (!preview?.url || !form || !element || event.buttons || isComposing.value) return;
  if (composerReferenceHover.value?.element === element) return;
  const rect = element.getBoundingClientRect();
  const bounds = form.getBoundingClientRect();
  clearComposerReferenceHover();
  composerReferenceHover.value = {
    element,
    label: attachmentChipLabel(item),
    previewUrl: preview.url,
    dims: preview.dims,
    x: rect.left + rect.width / 2 - bounds.left,
    y: rect.top - bounds.top,
    visible: false,
  };
  composerReferenceHoverTimer = setTimeout(() => {
    const pending = composerReferenceHover.value;
    if (!pending || pending.element !== element) return;
    composerReferenceHover.value = { ...pending, visible: true };
    void nextTick(() => {
      const tip = composerReferenceTip.value;
      const hover = composerReferenceHover.value;
      if (!tip || !hover || hover.element !== element) return;
      const half = tip.offsetWidth / 2;
      const x = Math.max(half, Math.min(hover.x, form.clientWidth - half));
      if (x !== hover.x) composerReferenceHover.value = { ...hover, x };
    });
  }, 120);
}
function openDraftAttachmentLightbox(item: AssistantDraftAttachment) {
  const preview = attachmentPreviews.value.get(item.id);
  if (!preview?.url) return;
  clearComposerReferenceHover();
  imageLightbox.value = { url: preview.url, label: attachmentChipLabel(item), dims: preview.dims };
}
function removeComposerAttachment(id: string) {
  clearComposerReferenceHover();
  assistant.removeAttachment(id);
}
function clearComposerReferenceHover() {
  clearTimeout(composerReferenceHoverTimer);
  composerReferenceHover.value?.element.classList.remove('is-hovered');
  composerReferenceHover.value = null;
}
function hoverComposerReference(event: MouseEvent) {
  const form = composerInput.value?.closest('.assistant-composer');
  const element = isElement(event.target) ? event.target.closest<HTMLElement>('.assistant-inline-reference') : null;
  if (!form || !element || event.buttons || isComposing.value) return clearComposerReferenceHover();
  if (composerReferenceHover.value?.element === element) return;
  const command = slashCommandOfReference(element.dataset.referenceKey);
  const reference = command ? undefined : composerReferenceById.value.get(element.dataset.referenceKey ?? '');
  const target = command
    ? { label: command.description, previewUrl: undefined, dims: undefined }
    : reference && { label: composerReferenceLabel(reference), previewUrl: reference.previewUrl, dims: reference.dims };
  if (!target) return clearComposerReferenceHover();
  // 换行折开的引用有多个矩形，取鼠标所在的那一段居中。
  const rects = [...element.getClientRects()];
  const rect = rects.find(box => event.clientY >= box.top && event.clientY <= box.bottom) ?? element.getBoundingClientRect();
  const bounds = form.getBoundingClientRect();
  clearComposerReferenceHover();
  element.classList.add('is-hovered');
  composerReferenceHover.value = {
    element,
    label: target.label,
    previewUrl: target.previewUrl,
    dims: target.dims,
    prose: !!command,
    x: rect.left + rect.width / 2 - bounds.left,
    y: rect.top - bounds.top,
    visible: false,
  };
  composerReferenceHoverTimer = setTimeout(() => {
    const pending = composerReferenceHover.value;
    if (!pending || pending.element !== element) return;
    composerReferenceHover.value = { ...pending, visible: true };
    // 浮层较宽时不再以引用为中心，而是收进输入框左右边界内。
    void nextTick(() => {
      const tip = composerReferenceTip.value;
      const hover = composerReferenceHover.value;
      if (!tip || !hover || hover.element !== element) return;
      const half = tip.offsetWidth / 2;
      const x = Math.max(half, Math.min(hover.x, form.clientWidth - half));
      if (x !== hover.x) composerReferenceHover.value = { ...hover, x };
    });
  }, target.previewUrl ? 120 : 250);
}
function showMessageImageHover(event: MouseEvent, segment: Extract<UserMessageSegment, { kind: 'reference' }>) {
  if (!segment.previewUrl || !panel.value) return;
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const bounds = panel.value.getBoundingClientRect();
  const rawX = rect.left + rect.width / 2 - bounds.left;
  const clampedX = Math.max(120, Math.min(rawX, Math.max(120, bounds.width - 120)));
  messageImageHover.value = {
    url: segment.previewUrl,
    label: segment.name,
    dims: segment.dims,
    x: clampedX,
    y: rect.top - bounds.top,
  };
}
function clearMessageImageHover() {
  messageImageHover.value = null;
}
function clickComposerReference(event: MouseEvent) {
  const element = isElement(event.target) ? event.target.closest<HTMLElement>('.assistant-inline-reference') : null;
  if (!element) return;
  const target = composerReferenceById.value.get(element.dataset.referenceKey ?? '');
  if (!target?.previewUrl) return;
  clearComposerReferenceHover();
  imageLightbox.value = { url: target.previewUrl, label: target.label, dims: target.dims };
}
function closeImageLightbox() {
  imageLightbox.value = null;
}
onBeforeUnmount(() => clearTimeout(composerReferenceHoverTimer));
let syncedFiles: string[] = [];
let syncedPlugins: string[] = [];
let syncedAttachments: string[] = [];
function syncComposerReferences() {
  if (!workspace.workspace) return;
  rememberAttachments(assistant.attachments);
  const byId = composerReferenceById.value;
  const known = (kind: 'file' | 'plugin' | 'attachment', id: string) => byId.get(`${kind}:${id}`)?.attaches === true;
  const selectionFile = assistant.selection?.fileId;
  const lastFiles = new Set(syncedFiles);
  const lastPlugins = new Set(syncedPlugins);
  const lastAttachments = new Set(syncedAttachments);
  const currentAttachmentIds = new Set(assistant.attachments.map(item => item.id));
  const original = assistant.prompt;
  let text = original;
  let ranges = findInlineReferences(text, composerReferenceIndex.value);
  // 从正文以外的入口（「+」菜单、文档里打开助手、开场建议、程序化增删附件）增删的引用，先同步进正文。
  const removed = ranges.filter(range => range.target.kind === 'file'
    ? lastFiles.has(range.target.id) && !assistant.files.includes(range.target.id) && range.target.id !== selectionFile
    : range.target.kind === 'plugin'
      ? lastPlugins.has(range.target.id) && !assistant.pluginContextKeys.includes(range.target.id)
      : lastAttachments.has(range.target.id) && !currentAttachmentIds.has(range.target.id));
  if (removed.length) {
    text = removeInlineReferences(text, paddedInlineRanges(text, ranges).filter((_range, index) => removed.includes(ranges[index]!)));
    ranges = findInlineReferences(text, composerReferenceIndex.value);
  }
  const present = new Set(ranges.map(range => `${range.target.kind}:${range.target.id}`));
  const added = [
    ...assistant.pluginContextKeys.filter(key => !lastPlugins.has(key) && !present.has(`plugin:${key}`) && known('plugin', key)).map(key => byId.get(`plugin:${key}`)!.token),
    ...assistant.files.filter(id => !lastFiles.has(id) && id !== selectionFile && !present.has(`file:${id}`) && known('file', id)).map(id => byId.get(`file:${id}`)!.token),
    ...assistant.attachments.filter(item => !lastAttachments.has(item.id) && !present.has(`attachment:${item.id}`) && known('attachment', item.id)).map(item => byId.get(`attachment:${item.id}`)!.token),
  ];
  if (added.length) {
    text = appendInlineReferences(text, added);
    ranges = findInlineReferences(text, composerReferenceIndex.value);
  }
  // 手打、粘贴或旧草稿里的引用补上自己的分隔字符；用户正在输入时把光标映射到新位置。
  const editor = composerEditor.value;
  const padded = padInlineReferences(text, ranges);
  let selection: [number, number] | undefined;
  if (padded.text !== text) {
    if (editor?.hasFocus() && editor.value === text) selection = [padded.map(editor.selectionStart), padded.map(editor.selectionEnd)];
    text = padded.text;
    ranges = findInlineReferences(text, composerReferenceIndex.value);
  }
  // 再由正文反推：删掉引用就等于移除，撤销恢复引用就重新附加。
  const textFiles = ranges.filter(range => range.target.kind === 'file' && range.target.attaches).map(range => range.target.id);
  const textPlugins = ranges.filter(range => range.target.kind === 'plugin').map(range => range.target.id);
  const textAttachmentIds = ranges.filter(range => range.target.kind === 'attachment').map(range => range.target.id);
  const files = [...new Set([
    ...assistant.files.filter(id => id === selectionFile || !known('file', id) || textFiles.includes(id)),
    ...textFiles,
  ])].slice(0, 20);
  const plugins = [...new Set([
    ...assistant.pluginContextKeys.filter(key => !known('plugin', key) || textPlugins.includes(key)),
    ...textPlugins,
  ])].slice(0, 4);
  const attachmentIdList = [...new Set([
    ...assistant.attachments.filter(item => !known('attachment', item.id) || textAttachmentIds.includes(item.id)).map(item => item.id),
    ...textAttachmentIds,
  ])];
  const nextAttachments = attachmentIdList
    .map(id => assistant.attachments.find(item => item.id === id) ?? knownAttachments.value.get(id))
    .filter((item): item is AssistantDraftAttachment => !!item);
  if (text !== original) {
    // 只是给编辑器里刚输入的引用补分隔字符时，并入同一步撤销；从外部增删引用则是独立的一步。
    const amend = !removed.length && !added.length && editor?.value === original;
    editor?.setValue(text, { history: amend ? 'amend' : 'record', selection });
    assistant.prompt = text;
  }
  if (files.join('\n') !== assistant.files.join('\n')) assistant.files = files;
  if (plugins.join('\n') !== assistant.pluginContextKeys.join('\n')) assistant.pluginContextKeys = plugins;
  if (nextAttachments.map(item => item.id).join('\n') !== assistant.attachments.map(item => item.id).join('\n')) {
    assistant.attachments = nextAttachments;
  }
  syncedFiles = [...files];
  syncedPlugins = [...plugins];
  syncedAttachments = nextAttachments.map(item => item.id);
}
watch(
  () => [
    assistant.prompt,
    assistant.files.join('\n'),
    assistant.pluginContextKeys.join('\n'),
    assistant.attachments.map(item => item.id).join('\n'),
    assistant.selection?.fileId,
    composerReferenceIndex.value,
  ],
  syncComposerReferences,
  { immediate: true },
);
/** 程序化改写草稿（联想补全、语音、面板命令）：作为独立的一步进入撤销栈。 */
function commitComposerEdit(text: string, caret = text.length) {
  composerEditor.value?.setValue(text, { history: 'record', selection: [caret, caret] });
  assistant.prompt = text;
}
const mentionCandidates = computed(() =>
  mentionTrigger.value
    ? buildMentionCandidates(
        workspace.pluginContextProviders,
        mentionFiles.value,
        mentionTrigger.value.query,
        workspace.active?.id,
      )
    : [],
);
const mentionMenuOpen = computed(
  () =>
    !slashMenuOpen.value &&
    !!mentionTrigger.value &&
    hasMentionSources.value &&
    !draftLocked.value,
);
const skillOptions = computed(() =>
  skillTrigger.value ? filterSkills(assistant.availableSkills, skillTrigger.value.query) : [],
);
const skillMenuOpen = computed(
  () =>
    !slashMenuOpen.value &&
    !mentionMenuOpen.value &&
    !!skillTrigger.value &&
    !draftLocked.value,
);
const activeComposerMenuId = computed(() =>
  slashMenuOpen.value
    ? 'assistant-slash-options'
    : mentionMenuOpen.value
      ? 'assistant-mention-options'
      : skillMenuOpen.value
        ? 'assistant-skill-options'
        : undefined,
);
const activeComposerDescendantId = computed(() => {
  if (slashMenuOpen.value && slashOptions.value[slashActiveIndex.value]) {
    return `assistant-slash-item-${slashActiveIndex.value}`;
  }
  if (mentionMenuOpen.value && mentionCandidates.value[mentionActiveIndex.value]) {
    return `assistant-mention-item-${mentionActiveIndex.value}`;
  }
  if (skillMenuOpen.value && skillOptions.value[skillActiveIndex.value]) {
    return `assistant-skill-item-${skillActiveIndex.value}`;
  }
  return undefined;
});
// 「+」菜单的子面板搜索词 query。
const panelSkills = computed(() => filterSkills(assistant.availableSkills, query.value.trim()));
const displayed = computed(() => assistant.session?.messages.slice(-visibleMessages.value) ?? []);
// New turns rise in and deleted/retracted turns fade out. Opening a session
// (no shared ids) or paging older history is not an edit, so it stays still.
watch(() => displayed.value.map(message => message.id), (next, previous) => {
  if (!previous?.length || !next.some(id => previous.includes(id))) return;
  if (next.length > previous.length && next[0] !== previous[0] && next.includes(previous[0]!)) return;
  const play = captureList(messages.value, '.assistant-message[data-message-id]', element => element.dataset.messageId, { maxEnter: 4, strip: ['data-message-id'] });
  void nextTick(play);
}, { flush: 'pre' });
const messageSources = computed(() => {
  const messages = assistant.session?.messages ?? [];
  const sourcesByMessage = new Map<string, AssistantSource[]>();
  for (const [index, message] of messages.entries()) {
    const sources = message.sources ?? [];
    const previous = messages[index - 1];
    if (message.role !== 'assistant' || previous?.role !== 'user') {
      sourcesByMessage.set(message.id, sources);
      continue;
    }
    // Older conversations kept all reference documents on the reply without attachment IDs.
    const attached = new Set(message.attachedSourceIds ?? sources.map(source => source.id));
    sourcesByMessage.set(previous.id, [...(previous.sources ?? []), ...sources.filter(source => attached.has(source.id))]);
    sourcesByMessage.set(message.id, sources.filter(source => !attached.has(source.id)));
  }
  return sourcesByMessage;
});
type UserMessageSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'reference';
      targetKind: 'file' | 'plugin' | 'attachment';
      targetId: string;
      name: string;
      path?: string;
      tooltip?: string;
      previewUrl?: string;
      dims?: string;
      source?: AssistantSource;
      clickable: boolean;
    };
function userSelectionSources(message: AssistantMessage): AssistantSource[] {
  return (messageSources.value.get(message.id) ?? []).filter(source => !!source.selection);
}
function userMessageSegments(message: AssistantMessage): UserMessageSegment[] {
  const sources = messageSources.value.get(message.id) ?? [];
  const attachments = message.attachments ?? [];
  const sentPreviews = sentImagePreviews.value;
  const targets: ComposerReference[] = [];
  const knownTokens = new Set<string>();
  for (const [index, attachment] of attachments.entries()) {
    const token = `@${attachment.name}`;
    if (knownTokens.has(token)) continue;
    knownTokens.add(token);
    const preview = sentPreviews.get(`${message.id}:${attachment.name}`);
    targets.push({
      kind: 'attachment',
      id: `attachment-${index}`,
      token,
      label: sentAttachmentLabel(attachment),
      path: attachment.name,
      attaches: true,
      previewUrl: preview?.url,
      dims: preview?.dims,
    });
  }
  for (const target of composerReferenceTargets.value) {
    if (knownTokens.has(target.token)) continue;
    knownTokens.add(target.token);
    targets.push(target);
  }
  for (const source of sources) {
    const token = `@${source.path}`;
    if (knownTokens.has(token)) continue;
    knownTokens.add(token);
    targets.push({ kind: 'file', id: source.fileId, token, label: source.path, path: source.path, attaches: true });
  }
  const index = attachments.length === 0 && targets.length === composerReferenceTargets.value.length
    ? composerReferenceIndex.value
    : indexInlineTargets(targets);
  const ranges = paddedInlineRanges(message.content, findInlineReferences(message.content, index));
  const sourceByFileId = new Map<string, AssistantSource>();
  const sourceByPath = new Map<string, AssistantSource>();
  for (const source of sources) {
    if (!sourceByFileId.has(source.fileId)) sourceByFileId.set(source.fileId, source);
    if (!sourceByPath.has(source.path)) sourceByPath.set(source.path, source);
  }
  return splitInlineReferences(message.content, ranges).map(segment => {
    if (segment.kind === 'text') return segment;
    const { target } = segment;
    const source = target.kind === 'file'
      ? (sourceByFileId.get(target.id) ?? (target.path ? sourceByPath.get(target.path) : undefined))
      : undefined;
    const name = target.kind === 'attachment' ? target.label : inlineReferenceDisplayName(segment.text);
    const workspaceRef = target.kind === 'attachment' && target.path
      ? workspace.referenceTargets.find(item => (item.type === 'document' || item.type === 'asset') && item.path === target.path)
      : undefined;
    return {
      kind: 'reference',
      targetKind: target.kind,
      targetId: target.id,
      name,
      path: target.path,
      tooltip: target.previewUrl ? undefined : composerReferenceLabel(target),
      previewUrl: target.previewUrl,
      dims: target.dims,
      source,
      clickable: target.kind === 'file' || !!target.previewUrl || !!workspaceRef,
    };
  });
}
function sentAttachmentPreview(message: AssistantMessage, attachment: AssistantAttachmentInfo): ImagePreviewInfo | undefined {
  return sentImagePreviews.value.get(`${message.id}:${attachment.name}`);
}
function sentAttachmentReference(attachment: AssistantAttachmentInfo) {
  return workspace.referenceTargets.find(
    target => (target.type === 'document' || target.type === 'asset') && target.path === attachment.name,
  );
}
function sentAttachmentClickable(message: AssistantMessage, attachment: AssistantAttachmentInfo): boolean {
  return !!sentAttachmentPreview(message, attachment)?.url || !!sentAttachmentReference(attachment);
}
function sentAttachmentTooltip(attachment: AssistantAttachmentInfo): string {
  const reference = sentAttachmentReference(attachment);
  return reference ? formatWorkspaceFullPath(reference.path) : sentAttachmentLabel(attachment);
}
function showSentAttachmentHover(event: MouseEvent, message: AssistantMessage, attachment: AssistantAttachmentInfo) {
  const preview = sentAttachmentPreview(message, attachment);
  if (!preview?.url || !panel.value) return;
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const bounds = panel.value.getBoundingClientRect();
  const rawX = rect.left + rect.width / 2 - bounds.left;
  const clampedX = Math.max(120, Math.min(rawX, Math.max(120, bounds.width - 120)));
  messageImageHover.value = {
    url: preview.url,
    label: sentAttachmentLabel(attachment),
    dims: preview.dims,
    x: clampedX,
    y: rect.top - bounds.top,
  };
}
function openSentAttachment(message: AssistantMessage, attachment: AssistantAttachmentInfo) {
  const preview = sentAttachmentPreview(message, attachment);
  if (preview?.url) {
    clearMessageImageHover();
    imageLightbox.value = { url: preview.url, label: sentAttachmentLabel(attachment), dims: preview.dims };
    return;
  }
  const reference = sentAttachmentReference(attachment);
  if (reference) openAnswerReference(reference);
}
function openMessageReference(segment: Extract<UserMessageSegment, { kind: 'reference' }>) {
  if (segment.previewUrl) {
    clearMessageImageHover();
    imageLightbox.value = { url: segment.previewUrl, label: segment.name, dims: segment.dims };
    return;
  }
  if (segment.source) {
    void openSource(segment.source);
    return;
  }
  if (segment.targetKind === 'attachment' && segment.path) {
    const reference = workspace.referenceTargets.find(
      target => (target.type === 'document' || target.type === 'asset') && target.path === segment.path,
    );
    if (reference) openAnswerReference(reference);
    return;
  }
  if (segment.targetKind !== 'file') return;
  const reference = workspace.referenceTargets.find(target => target.id === segment.targetId);
  if (reference) openAnswerReference(reference);
}
async function changeConnection(id: string) {
  try { await assistant.selectConnection(id); modelView.value = 'main'; }
  catch (error) { assistant.error = String(error); }
}
async function changeModel(id: string) {
  try { await assistant.selectModel(id); closePopover(true); }
  catch (error) { assistant.error = String(error); }
}
async function changeReasoning(value: AssistantReasoningSelection) {
  try { await assistant.selectReasoningEffort(value); closePopover(true); }
  catch (error) { assistant.error = String(error); }
}
function inputModel() {
  manualModelId.value = assistant.modelId; modelView.value = 'manual';
  void nextTick(() => panel.value?.querySelector<HTMLInputElement>(`[aria-label="${t('当前对话的模型 ID')}"]`)?.focus());
}
function chooseRecoveryModel() {
  closePopover();
  panel.value?.querySelector<HTMLButtonElement>(`[aria-label="${t('选择助手模型')}"]`)?.click();
}
function setModelView(view: 'main' | 'connections') {
  modelView.value = view;
  void nextTick(() => panel.value?.querySelector<HTMLButtonElement>('#assistant-model-options [data-menu-item]:not(:disabled)')?.focus());
}
function searchModels() {
  searchingModels.value = !searchingModels.value;
  if (!searchingModels.value) modelQuery.value = '';
  void nextTick(() => panel.value?.querySelector<HTMLElement>(searchingModels.value ? '#assistant-model-search' : `[aria-label="${t('搜索模型列表')}"]`)?.focus({ preventScroll: true }));
}
const dropTargetActive = ref(false);
function hasExternalFiles(data: DataTransfer | null): boolean {
  if (!assistant.attachmentsEnabled || !data) return false;
  return [...(data.types ?? [])].includes('Files') || (data.files?.length ?? 0) > 0;
}
function dragReferences(event: DragEvent) {
  if (draftLocked.value) return;
  const isWorkspaceRef = !!event.dataTransfer?.types.includes(entryReferenceDragType);
  const isExternalFile = !isWorkspaceRef && hasExternalFiles(event.dataTransfer);
  if (!isWorkspaceRef && !isExternalFile) return;
  event.preventDefault(); event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  dropTargetActive.value = true;
}
function leaveReferences(event: DragEvent) {
  if (!dropTargetActive.value) return;
  const related = event.relatedTarget;
  if (related instanceof Node && panel.value?.contains(related)) return;
  dropTargetActive.value = false;
}
async function attachWorkspaceReference(file: { path: string; name: string }) {
  const token = `@${file.path}`;
  const result = await assistant.attachWorkspaceFileWithResult(file);
  if (result.item) {
    // 若读取期间用户已经删掉了正文里的 `@相对路径`，同步撤回刚挂上的附件避免幽灵回填。
    const stillMentioned = findInlineReferences(assistant.prompt, composerReferenceIndex.value)
      .some(range => range.target.token === token);
    if (!stillMentioned) {
      assistant.removeAttachment(result.item.id);
      return;
    }
    rememberAttachments([result.item]);
    return;
  }
  if (!result.alreadyAttached && result.notice) {
    notice.value = result.notice;
  }
}
function dropReferences(event: DragEvent) {
  dropTargetActive.value = false;
  if (event.dataTransfer?.types.includes(entryReferenceDragType)) {
    event.preventDefault(); event.stopPropagation();
    if (draftLocked.value) return;
    const targets = droppedEntryReferences(event.dataTransfer.getData(entryReferenceDragType), workspace.referenceTargets);
    const existingTokens = new Set(
      findInlineReferences(assistant.prompt, composerReferenceIndex.value).map(range => range.target.token),
    );
    const inlineTokens: string[] = [];
    const attachableFiles: { path: string; name: string }[] = [];
    for (const target of targets) {
      if (target.type === 'document' || target.type === 'asset') {
        if (isAssistantFile(target.path)) {
          if (!assistant.files.includes(target.id)) toggleSource(target.id);
        } else {
          const token = `@${target.path}`;
          if (!existingTokens.has(token)) {
            existingTokens.add(token);
            inlineTokens.push(token);
          }
          if (isWorkspaceAttachableFile(target.path)) {
            attachableFiles.push({ path: target.path, name: target.name });
          }
        }
      } else {
        const reference = referenceMarkdown(target, target.name);
        if (!assistant.prompt.includes(reference)) assistant.prompt += `${assistant.prompt ? '\n' : ''}${reference}`;
      }
    }
    if (inlineTokens.length) {
      const editor = composerEditor.value;
      const start = editor?.selectionStart ?? assistant.prompt.length;
      const end = editor?.selectionEnd ?? start;
      const applied = insertInlineReferences(assistant.prompt, start, end, inlineTokens);
      commitComposerEdit(applied.text, applied.caret);
      void nextTick(() => {
        composerEditor.value?.focus({ preventScroll: true });
        composerEditor.value?.setSelectionRange(applied.caret, applied.caret);
      });
    } else {
      void nextTick(() => composerEditor.value?.focus());
    }
    if (attachableFiles.length) {
      void (async () => {
        for (const file of attachableFiles) await attachWorkspaceReference(file);
      })();
    }
    if (targets.length) confirmEntryReferenceDrop(event);
    return;
  }
  if (!hasExternalFiles(event.dataTransfer)) return;
  event.preventDefault(); event.stopPropagation();
  if (draftLocked.value) return;
  const files = clipboardAssistantFiles(event.dataTransfer);
  if (files.length) void insertPastedAttachments(files);
}
function toggleSource(id: string) {
  if (draftLocked.value) return;
  if (assistant.files.includes(id)) {
    assistant.files = assistant.files.filter(file => file !== id);
    if (assistant.selection?.fileId === id) assistant.selection = null;
  } else if (assistant.files.length < 20) assistant.files.push(id);
  else notice.value = t('一次最多选择 20 篇文档');
}
function pasteAttachments(event: ClipboardEvent) {
  if (!assistant.attachmentsEnabled || event.defaultPrevented) return;
  const files = clipboardAssistantFiles(event.clipboardData);
  if (!files.length) return;
  event.preventDefault();
  event.stopPropagation();
  void insertPastedAttachments(files);
}
async function insertPastedAttachments(files: readonly File[]) {
  // 先为已有但尚未计算指纹的图片附件补全指纹，再对本次粘贴的文件计算指纹以识别重复图片。
  for (const existing of assistant.attachments) {
    if (existing.kind === 'image' && !existing.fingerprint) {
      existing.fingerprint = await fingerprintAttachmentFile(existing.file).catch(() => undefined);
    }
  }
  const fingerprints = await Promise.all(
    files.map(file => fingerprintAttachmentFile(file).catch(() => undefined)),
  );
  if (!workspace.workspace || draftLocked.value) return;
  const result = assistant.addClipboardAttachments(files, fingerprints);
  notice.value = result.notice;
  if (!result.items.length) return;
  rememberAttachments(result.items);
  const editor = composerEditor.value;
  const start = editor?.selectionStart ?? assistant.prompt.length;
  const end = editor?.selectionEnd ?? start;
  const applied = insertInlineReferences(assistant.prompt, start, end, result.items.map(item => `@${item.name}`));
  commitComposerEdit(applied.text, applied.caret);
  void nextTick(() => {
    composerEditor.value?.focus({ preventScroll: true });
    composerEditor.value?.setSelectionRange(applied.caret, applied.caret);
  });
}
async function openSource(source: AssistantSource) {
  notice.value = '';
  try {
    if (!workspace.workspace || workspace.workspace.id !== source.workspaceId) throw new Error(t('请在原工作区打开引用'));
    const snapshot = await workspace.assistantSnapshot({ id: workspace.workspace.id, path: workspace.workspace.path }, source.fileId);
    const file = workspace.workspace.files.find(file => file.id === source.fileId);
    if (!file) throw new Error(t('来源文档已移除'));
    if (workspace.active?.id !== file.id) {
      const pane = workspace.panes.find(pane => pane.id === workspace.activePaneId);
      const matches = workspace.tabs.filter(tab => tab.document?.id === file.id);
      const existing = matches.find(tab => pane?.tabs.includes(tab.id)) ?? matches[0];
      if (existing) workspace.activeId = existing.id;
      else await workspace.openFile({ ...file, path: snapshot.path });
    }
    if (source.selection) emit('revealSelection', source);
    if (snapshot.hash !== source.hash) notice.value = t('来源已更新；回答基于生成时的版本');
  } catch (error) { notice.value = String(error); }
}
function answerMarkdown(message: AssistantMessage) {
  return message.content.replace(/\[来源:(S\d+)\]/g, (_match, id: string) => message.sources?.some(source => source.id === id)
    ? t('[来源 {0}](#assistant-source-{1})', [id, id]) : t('（来源未提供）'));
}
function sourceLink(message: AssistantMessage, reference: string) {
  const id = /^#assistant-source-(S\d+)$/.exec(reference)?.[1];
  const source = message.sources?.find(source => source.id === id);
  if (source) void openSource(source);
  else notice.value = t('此链接未关联本次提供的来源');
}
function openAnswerReference(identity: ReferenceIdentity) {
  if (assistant.session?.workspaceId !== workspace.workspace?.id) { notice.value = t('请在原工作区打开引用'); return; }
  emit('openReference', identity);
}
async function copy(message: AssistantMessage) {
  try { await navigator.clipboard.writeText(assistantAnswerText(message)); notice.value = t('已复制'); }
  catch { notice.value = t('无法访问剪贴板'); }
}
function hasCodeEdits(message: AssistantMessage) {
  return assistant.canUseCodingMode && !!message.toolResults?.some(
    item => item.status === 'succeeded' && ['edit', 'write'].includes(item.name),
  );
}
async function forkFrom(message: AssistantMessage) {
  await assistant.forkSession(message.id);
  notice.value = t('已从该消息分叉为新会话');
}
async function rollbackCode(message: AssistantMessage) {
  const res = await assistant.rollbackCodeRun(message.id);
  if (res) {
    const parts: string[] = [];
    if (res.restored.length) parts.push(t('已恢复 {0} 个文件', [res.restored.length]));
    if (res.removed.length) parts.push(t('已移除 {0} 个新建文件', [res.removed.length]));
    notice.value = parts.length ? parts.join('，') : t('本轮没有可撤回的代码修改');
  }
}
async function draftReply(message: AssistantMessage) {
  try {
    await assistant.replyTarget?.draft(assistantAnswerText(message));
    notice.value = t('回答已填入回复草稿');
  } catch (error) { notice.value = String(error); }
}
async function exportAnswer() {
  const message = exportMessage.value;
  if (!message || !assistantAnswerText(message).trim() || !workspace.workspace || assistant.applying || assistant.busy) return;
  const proposal: AssistantProposal = { id: crypto.randomUUID(), runId: message.id,
    workspaceId: workspace.workspace.id, kind: 'create', path: exportPath.value, base: '', content: assistantAnswerText(message),
    reason: t('将助手回答保存为 Markdown 文档'), status: 'ready' };
  message.proposals ??= []; message.proposals.push(proposal); exportMessage.value = undefined;
  await assistant.review(proposal);
}
function refreshSlashTrigger() {
  if (isComposing.value || !composerEditor.value) {
    slashTrigger.value = null;
    return;
  }
  const caret = composerEditor.value.selectionStart;
  const detected = detectSlashCommandTrigger(assistant.prompt, caret);
  if (!detected) {
    slashTrigger.value = null;
    slashDismissedAt.value = null;
    return;
  }
  if (slashDismissedAt.value === detected.start) {
    slashTrigger.value = null;
    return;
  }
  slashDismissedAt.value = null;
  slashTrigger.value = detected;
  if (slashActiveIndex.value >= slashOptions.value.length) {
    slashActiveIndex.value = 0;
  }
}
function dismissSlashMenu() {
  if (slashTrigger.value) {
    slashDismissedAt.value = slashTrigger.value.start;
    slashTrigger.value = null;
  }
}
async function executeSlashCommand(
  command: SlashCommandDefinition,
  args = '',
  options?: { fromQueue?: boolean; queuedDraft?: AssistantDraftSnapshot },
): Promise<Exclude<QueuedSlashCommandResult, 'not-handled'>> {
  if (!options?.fromQueue) {
    closePopover();
    slashTrigger.value = null;
    slashDismissedAt.value = null;
    slashActiveIndex.value = 0;
  }
  return runAssistantSlashCommand(
    {
      assistant,
      workspace,
      runtime,
      panel,
      textarea: composerEditor,
      notice,
      skillDismissedAt,
      focusComposerEnd,
      refreshAllComposerTriggers,
    },
    command,
    args,
    options,
  );
}
const unregisterQueuedSlashHandler = assistant.setQueuedSlashCommandHandler(async draft => {
  const parsed = parseSlashCommandInvocation(draft.prompt, slashCommands.value);
  if (!parsed) return 'not-handled';
  if (draft.attachments.length && !slashCommandRequiresModel(parsed)) return 'not-handled';
  if (parsed.command.requiresModel && !parsed.command.allowWhileBusy) return 'not-handled';
  return executeSlashCommand(parsed.command, parsed.args, { fromQueue: true, queuedDraft: draft });
});
onBeforeUnmount(unregisterQueuedSlashHandler);
function selectSlashCommand(command: SlashCommandDefinition) {
  const trigger = slashTrigger.value;
  if (!trigger) return;
  const applied = applySlashCommandFill(assistant.prompt, trigger, command);
  commitComposerEdit(applied.text, applied.caret);
  slashTrigger.value = null;
  slashDismissedAt.value = null;
  slashActiveIndex.value = 0;
  void nextTick(() => {
    composerEditor.value?.focus({ preventScroll: true });
    composerEditor.value?.setSelectionRange(applied.caret, applied.caret);
  });
}
function refreshMentionTrigger() {
  if (isComposing.value || !composerEditor.value || !hasMentionSources.value) {
    mentionTrigger.value = null;
    return;
  }
  const caret = composerEditor.value.selectionStart;
  const detected = detectMentionTrigger(assistant.prompt, caret);
  if (!detected) {
    mentionTrigger.value = null;
    mentionDismissedAt.value = null;
    return;
  }
  if (mentionDismissedAt.value === detected.start) {
    mentionTrigger.value = null;
    return;
  }
  mentionDismissedAt.value = null;
  mentionTrigger.value = detected;
  if (mentionActiveIndex.value >= mentionCandidates.value.length) {
    mentionActiveIndex.value = 0;
  }
}
function dismissMentionMenu() {
  if (mentionTrigger.value) {
    mentionDismissedAt.value = mentionTrigger.value.start;
    mentionTrigger.value = null;
  }
}
function selectMention(candidate: MentionCandidate) {
  const trigger = mentionTrigger.value;
  if (!trigger) return;
  let caret = 0;
  if (candidate.kind === 'plugin') {
    const applied = insertInlineReference(assistant.prompt, trigger.start, trigger.end, candidate.token);
    commitComposerEdit(applied.text, applied.caret);
    caret = applied.caret;
    if (!assistant.pluginContextKeys.includes(candidate.entry.key) && assistant.pluginContextKeys.length < 4) {
      assistant.togglePluginContext(candidate.entry.key);
    }
  } else {
    const applied = insertInlineReference(assistant.prompt, trigger.start, trigger.end, candidate.token);
    commitComposerEdit(applied.text, applied.caret);
    caret = applied.caret;
    if (candidate.file.isAssistantDoc && !assistant.files.includes(candidate.file.id)) {
      toggleSource(candidate.file.id);
    } else if (!candidate.file.isAssistantDoc && isWorkspaceAttachableFile(candidate.file.path)) {
      void attachWorkspaceReference(candidate.file);
    }
  }
  mentionTrigger.value = null;
  mentionDismissedAt.value = null;
  mentionActiveIndex.value = 0;
  void nextTick(() => {
    composerEditor.value?.focus({ preventScroll: true });
    composerEditor.value?.setSelectionRange(caret, caret);
  });
}
function refreshSkillTrigger() {
  if (isComposing.value || !composerEditor.value) {
    skillTrigger.value = null;
    return;
  }
  const caret = composerEditor.value.selectionStart;
  const detected = detectSkillTrigger(assistant.prompt, caret);
  if (!detected) {
    skillTrigger.value = null;
    skillDismissedAt.value = null;
    return;
  }
  if (skillDismissedAt.value === detected.start) {
    skillTrigger.value = null;
    return;
  }
  skillDismissedAt.value = null;
  skillTrigger.value = detected;
  if (skillActiveIndex.value >= skillOptions.value.length) {
    skillActiveIndex.value = 0;
  }
}
function dismissSkillMenu() {
  if (skillTrigger.value) {
    skillDismissedAt.value = skillTrigger.value.start;
    skillTrigger.value = null;
  }
}
function selectSkill(entry: AssistantSkillSummary) {
  const trigger = skillTrigger.value;
  if (!trigger) return;
  const applied = applySkillSelection(assistant.prompt, trigger, entry.name);
  commitComposerEdit(applied.text, applied.caret);
  skillTrigger.value = null;
  skillDismissedAt.value = null;
  skillActiveIndex.value = 0;
  void nextTick(() => {
    composerEditor.value?.focus({ preventScroll: true });
    composerEditor.value?.setSelectionRange(applied.caret, applied.caret);
  });
}
function refreshAllComposerTriggers() {
  if (voiceActive.value) {
    slashTrigger.value = null;
    mentionTrigger.value = null;
    skillTrigger.value = null;
    return;
  }
  refreshSlashTrigger();
  refreshMentionTrigger();
  refreshSkillTrigger();
}
function focusComposerEnd() {
  void nextTick(() => {
    const editor = composerEditor.value;
    if (!editor) return;
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(editor.value.length, editor.value.length);
    refreshAllComposerTriggers();
  });
}
let voiceBase: { text: string; start: number; end: number; sessionId?: string } | undefined;
let voicePreviewApplied = false;
function applyVoicePreview(liveText: string) {
  if (!voiceBase || voiceBase.sessionId !== assistant.session?.id) return;
  const inserted = insertTranscriptAtCaret(
    voiceBase.text,
    liveText,
    voiceBase.start,
    voiceBase.end,
    20_000,
  );
  voicePreviewApplied = true;
  composerEditor.value?.setValue(inserted.text, { history: 'none', selection: [inserted.caret, inserted.caret] });
  assistant.prompt = inserted.text;
  void nextTick(() => {
    const input = composerInput.value;
    if (input) input.scrollTop = input.scrollHeight;
  });
}
function restoreVoiceBase(focus = false) {
  const base = voiceBase;
  const hadPreview = voicePreviewApplied;
  voiceBase = undefined;
  voicePreviewApplied = false;
  if (!base) return;
  if (hadPreview && base.sessionId === assistant.session?.id) {
    composerEditor.value?.setValue(base.text, { history: 'none', selection: [base.start, base.end] });
    assistant.prompt = base.text;
  }
  if (focus) {
    void nextTick(() => {
      const editor = composerEditor.value;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(base.start, base.end);
    });
  }
}
const voice = useVoiceInput({
  canUseApi: () => assistant.canTranscribeApi,
  transcribe: (request, signal) => assistant.transcribeAudio(request, signal),
  language: () => uiLocale.value,
  onInterim: text => {
    applyVoicePreview(text);
  },
  onTranscript: text => {
    const base = voiceBase;
    const sameSession = base?.sessionId === assistant.session?.id;
    const baseText = base && sameSession ? base.text : assistant.prompt;
    const start = base && sameSession ? base.start : undefined;
    const end = base && sameSession ? base.end : undefined;
    voiceBase = undefined;
    voicePreviewApplied = false;
    const inserted = insertTranscriptAtCaret(
      baseText,
      text,
      start,
      end,
      20_000,
    );
    commitComposerEdit(inserted.text, inserted.caret);
    notice.value = '';
    void nextTick(() => {
      const editor = composerEditor.value;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(inserted.caret, inserted.caret);
      refreshAllComposerTriggers();
    });
  },
  onError: message => {
    notice.value = message;
  },
});
const voiceActive = computed(() => voice.state.value !== 'idle');
watch([voiceActive, composerInput], ([active, element]) => {
  if (element) element.setAttribute('contenteditable', active ? 'false' : 'true');
  if (active) {
    slashTrigger.value = null;
    mentionTrigger.value = null;
    skillTrigger.value = null;
  } else if (voiceBase) {
    restoreVoiceBase(false);
  }
}, { flush: 'sync' });
function startVoiceInput() {
  closePopover();
  slashTrigger.value = null;
  mentionTrigger.value = null;
  skillTrigger.value = null;
  const editor = composerEditor.value;
  voiceBase = {
    text: assistant.prompt,
    start: editor?.selectionStart ?? assistant.prompt.length,
    end: editor?.selectionEnd ?? assistant.prompt.length,
    sessionId: assistant.session?.id,
  };
  voicePreviewApplied = false;
  notice.value = '';
  void voice.start();
}
function cancelVoiceInput() {
  voice.cancel();
  restoreVoiceBase(true);
}
useVoiceInputShortcuts({
  targetWindow: window,
  targetDocument: document,
  voice,
  binding: () => activeVoiceShortcut.value,
  canStart: event => {
    if (!props.windowed && !assistant.opened) return false;
    if (section.value !== 'conversation' || draftLocked.value) return false;
    if (props.windowed) return true;
    const target = isElement(event.target) ? event.target : null;
    const active = isElement(document.activeElement) ? document.activeElement : null;
    if ((target && panel.value?.contains(target)) || (active && panel.value?.contains(active))) return true;
    if (document.querySelector('.inline-assistant-input')) return false;
    if (target?.closest('.chat-compose') || active?.closest('.chat-compose')) return false;
    return true;
  },
  onStart: startVoiceInput,
  onCancel: cancelVoiceInput,
});
function editQueuedMessage(id?: string) {
  if (assistant.editQueued(id)) {
    notice.value = '';
    focusComposerEnd();
  }
}
async function submitComposer() {
  closePopover();
  const parsed = pendingSlashInvocation.value;
  if (parsed?.command.allowWhileBusy && !draftLocked.value) {
    await executeSlashCommand(parsed.command, parsed.args);
    return;
  }
  if (assistant.pendingUserInput) {
    await steerComposer();
    return;
  }
  if (assistant.busy) {
    if (assistant.enqueue()) {
      notice.value = '';
      slashTrigger.value = null;
      mentionTrigger.value = null;
      skillTrigger.value = null;
      if (!assistant.prompt) {
        clearKnownAttachments();
        composerEditor.value?.setValue('', { history: 'reset' });
      }
      focusComposerEnd();
    }
    return;
  }
  if (parsed && !controlsLocked.value) {
    await executeSlashCommand(parsed.command, parsed.args);
    return;
  }
  const beforeCount = assistant.session?.messages.length ?? 0;
  const sentAttachments = [...assistant.attachments];
  await assistant.send();
  captureSentImagePreviews(beforeCount, sentAttachments);
  if (!assistant.prompt) {
    clearKnownAttachments();
    composerEditor.value?.setValue('', { history: 'reset' });
  }
}
async function steerComposer() {
  closePopover();
  slashTrigger.value = null;
  mentionTrigger.value = null;
  skillTrigger.value = null;
  const parsed = pendingSlashInvocation.value;
  if (parsed?.command.allowWhileBusy && !draftLocked.value) {
    await executeSlashCommand(parsed.command, parsed.args);
    return;
  }
  const beforeCount = assistant.session?.messages.length ?? 0;
  const sentAttachments = [...assistant.attachments];
  await assistant.steerDraft();
  captureSentImagePreviews(beforeCount, sentAttachments);
  if (!assistant.prompt) {
    clearKnownAttachments();
    composerEditor.value?.setValue('', { history: 'reset' });
  }
}
function sendKey(event: KeyboardEvent) {
  if (slashMenuOpen.value) {
    if (event.key === 'ArrowDown' && slashOptions.value.length) {
      event.preventDefault();
      slashActiveIndex.value = (slashActiveIndex.value + 1) % slashOptions.value.length;
      revealActiveSuggestion();
      return;
    }
    if (event.key === 'ArrowUp' && slashOptions.value.length) {
      event.preventDefault();
      slashActiveIndex.value =
        (slashActiveIndex.value - 1 + slashOptions.value.length) % slashOptions.value.length;
      revealActiveSuggestion();
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.isComposing && slashOptions.value.length) {
      event.preventDefault();
      const target = slashOptions.value[slashActiveIndex.value] ?? slashOptions.value[0];
      if (target) selectSlashCommand(target);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismissSlashMenu();
      return;
    }
  }
  if (mentionMenuOpen.value) {
    if (event.key === 'ArrowDown' && mentionCandidates.value.length) {
      event.preventDefault();
      mentionActiveIndex.value = (mentionActiveIndex.value + 1) % mentionCandidates.value.length;
      revealActiveSuggestion();
      return;
    }
    if (event.key === 'ArrowUp' && mentionCandidates.value.length) {
      event.preventDefault();
      mentionActiveIndex.value =
        (mentionActiveIndex.value - 1 + mentionCandidates.value.length) % mentionCandidates.value.length;
      revealActiveSuggestion();
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.isComposing && mentionCandidates.value.length) {
      event.preventDefault();
      const target = mentionCandidates.value[mentionActiveIndex.value] ?? mentionCandidates.value[0];
      if (target) selectMention(target);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismissMentionMenu();
      return;
    }
  }
  if (skillMenuOpen.value) {
    if (event.key === 'ArrowDown' && skillOptions.value.length) {
      event.preventDefault();
      skillActiveIndex.value = (skillActiveIndex.value + 1) % skillOptions.value.length;
      revealActiveSuggestion();
      return;
    }
    if (event.key === 'ArrowUp' && skillOptions.value.length) {
      event.preventDefault();
      skillActiveIndex.value =
        (skillActiveIndex.value - 1 + skillOptions.value.length) % skillOptions.value.length;
      revealActiveSuggestion();
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.isComposing && skillOptions.value.length) {
      event.preventDefault();
      const target = skillOptions.value[skillActiveIndex.value] ?? skillOptions.value[0];
      if (target) selectSkill(target);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismissSkillMenu();
      return;
    }
  }
  if (event.key === 'ArrowUp' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.isComposing
    && !assistant.prompt && !assistant.attachments.length && assistant.queuedMessages.length) {
    event.preventDefault();
    editQueuedMessage();
    return;
  }
  if (assistant.busy && (event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void steerComposer();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void submitComposer(); }
}
// Keep the keyboard-highlighted suggestion visible while arrowing through a long list.
// Pointer hover also moves the highlight but must never scroll the list under the cursor.
function revealActiveSuggestion() {
  void nextTick(() => {
    const id = activeComposerDescendantId.value;
    const item = id ? panel.value?.querySelector<HTMLElement>(`#${id}`) : undefined;
    item?.scrollIntoView?.({ block: 'nearest' });
  });
}
// Each command gets an icon that hints at what it does.
const slashCommandIcons: Partial<Record<SlashCommandDefinition['id'], Component>> = {
  btw: MessageSquarePlus,
  plan: ListChecks, goal: Target, 'grill-me': Flame, learn: GraduationCap,
  compact: FoldVertical, new: MessageCirclePlus, fork: GitBranch, clear: Eraser,
  model: Cpu, skills: Sparkles, memory: Brain, mcp: Server, coding: Code,
};
async function copyBtwAnswer() {
  if (!assistant.btw?.answer) return;
  try { await navigator.clipboard.writeText(assistant.btw.answer); notice.value = t('已复制'); }
  catch { notice.value = t('无法访问剪贴板'); }
}
function mentionFileIcon(path: string) {
  if (/\.(md|markdown)$/i.test(path)) return FileText;
  if (/\.(csv|tsv|xlsx?|table)$/i.test(path)) return Sheet;
  return FileIcon;
}
function parentFolder(path: string) {
  const index = path.lastIndexOf('/');
  return index > 0 ? path.slice(0, index) : '';
}
// The /, @ and $ suggestions span the composer and grow upward into the free space.
const suggestionPosition = ref<Record<string, string>>({});
function updateSuggestionPosition() {
  const trigger = slashMenuOpen.value ? slashTrigger.value : mentionMenuOpen.value ? mentionTrigger.value : skillMenuOpen.value ? skillTrigger.value : null;
  const composer = panel.value?.querySelector('.assistant-composer') ?? panel.value?.querySelector('.assistant-composer-area');
  if (!trigger || !composer) return;
  const bounds = composer.getBoundingClientRect();
  const topBoundary = panel.value?.querySelector('.assistant-heading')?.getBoundingClientRect().bottom ?? 0;
  suggestionPosition.value = { maxHeight: `${Math.max(96, Math.min(320, bounds.top - topBoundary - 12))}px` };
}
watch(() => [activeComposerMenuId.value, slashTrigger.value?.start, mentionTrigger.value?.start, skillTrigger.value?.start, assistant.prompt], () => {
  if (activeComposerMenuId.value) void nextTick(updateSuggestionPosition);
});
function togglePopover(kind: NonNullable<typeof popover.value>, event: MouseEvent) {
  popoverTrigger = event.currentTarget as HTMLButtonElement;
  if (popover.value === kind) { closePopover(true); return; }
  modelView.value = 'main'; modelQuery.value = ''; searchingModels.value = false; addView.value = 'main'; query.value = ''; searchingAdd.value = false;
  historyQuery.value = ''; searchingHistory.value = false;
  popover.value = kind;
  void nextTick(() => {
    updateMenuPosition();
    panel.value?.querySelector<HTMLButtonElement>('.assistant-popover [data-menu-item]:not(:disabled)')?.focus();
  });
  if (kind === 'history') void assistant.loadExternal().catch(error => assistant.error = String(error));
}
function closePopover(focus = false) {
  const wasOpen = popover.value !== null;
  popover.value = null;
  if (focus && wasOpen) popoverTrigger?.focus();
}
function selectDisplayMode(mode: AssistantDisplayMode) {
  closePopover(true);
  assistant.setDisplayMode(mode);
}
// In a standalone window the heading doubles as the native title bar.
function windowChromeTarget(event: MouseEvent) {
  return props.windowed && event.button === 0 && !(event.target as Element).closest('button, input, select, textarea, a, .assistant-popover');
}
function dragWindow(event: MouseEvent) {
  if (windowChromeTarget(event) && event.detail === 1) void windowContext.native?.startDragging();
}
function toggleWindowMaximize(event: MouseEvent) {
  if (windowChromeTarget(event)) void windowContext.native?.toggleMaximize();
}
function startFloatingGesture(event: PointerEvent) {
  if (props.compact || assistant.displayMode !== 'floating' || event.button !== 0 || !panel.value ||
    (event.target as Element).closest('button, input, select, textarea, a, .assistant-popover')) return;
  cancelModeAnimation();
  const { left, top, width, height } = panel.value.getBoundingClientRect();
  const target = event.currentTarget as HTMLElement;
  floatingGesture = { pointer: event.pointerId, target, x: event.clientX, y: event.clientY, rect: { left, top, width, height } };
  floatingRect.value = { left, top, width, height };
  target.setPointerCapture(event.pointerId);
  event.preventDefault();
}
function moveFloatingGesture(event: PointerEvent) {
  const gesture = floatingGesture;
  if (!gesture || gesture.pointer !== event.pointerId) return;
  const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
  const rect = { ...gesture.rect };
  rect.left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, rect.left + dx));
  rect.top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, rect.top + dy));
  floatingRect.value = rect;
}
function endFloatingGesture() {
  const gesture = floatingGesture;
  floatingGesture = undefined;
  if (gesture?.target.hasPointerCapture(gesture.pointer)) gesture.target.releasePointerCapture(gesture.pointer);
}
function outsidePopover(event: PointerEvent) {
  if (!(isElement(event.target)) || !panel.value?.contains(event.target) ||
    !event.target.closest('.assistant-popover, [data-assistant-popover]')) closePopover();
  if (!(isElement(event.target)) || !event.target.closest('.assistant-mention-menu, .assistant-composer-input')) {
    slashTrigger.value = null;
    mentionTrigger.value = null;
    skillTrigger.value = null;
  }
}
function openHistory() {
  closePopover(); section.value = 'history';
  void assistant.loadExternal().catch(error => assistant.error = String(error));
}
function selectHistory(id: string) {
  assistant.selectSession(id); closePopover();
  void nextTick(() => composerEditor.value?.focus());
}
function historyTime(timestamp: number) {
  const age = Math.max(0, Date.now() - timestamp);
  if (age < 60_000) return t('刚刚');
  if (age < 3_600_000) return t('{0} 分钟前', [Math.floor(age / 60_000)]);
  if (age < 86_400_000) return t('{0} 小时前', [Math.floor(age / 3_600_000)]);
  return new Date(timestamp).toLocaleDateString(uiLocale.value, { month: 'numeric', day: 'numeric' });
}
function searchHistory() {
  searchingHistory.value = !searchingHistory.value;
  if (!searchingHistory.value) historyQuery.value = '';
  void nextTick(() => panel.value?.querySelector<HTMLInputElement>(`[aria-label="${t('搜索助手会话')}"]`)?.focus());
}
function openAddView(view: 'skills') {
  addView.value = view;
  query.value = '';
  searchingAdd.value = false;
  void nextTick(() => panel.value?.querySelector<HTMLElement>('#assistant-add-options [data-menu-item]:not(:disabled)')?.focus({ preventScroll: true }));
}
function triggerComposerPrefix(prefix: '@' | '/') {
  closePopover();
  const text = assistant.prompt;
  const editor = composerEditor.value;
  const start = editor?.selectionStart ?? text.length;
  const end = editor?.selectionEnd ?? start;
  const alreadyTriggered =
    start === end &&
    (prefix === '@'
      ? !!detectMentionTrigger(text, start)
      : !!detectSlashCommandTrigger(text, start));

  let caret = start;
  if (!alreadyTriggered) {
    const before = text.slice(0, start);
    const after = text.slice(end);
    const needsGap =
      prefix === '@'
        ? before.length > 0 && !/[\s,，。；;（([{"']$/.test(before)
        : before.length > 0 && !/\s$/.test(before);
    const gap = needsGap ? ' ' : '';
    const nextText = `${before}${gap}${prefix}${after}`;
    caret = before.length + gap.length + prefix.length;
    commitComposerEdit(nextText, caret);
  }
  if (prefix === '@') mentionDismissedAt.value = null;
  else slashDismissedAt.value = null;
  void nextTick(() => {
    composerEditor.value?.focus({ preventScroll: true });
    composerEditor.value?.setSelectionRange(caret, caret);
    refreshAllComposerTriggers();
  });
}
function toggleAddSearch() {
  searchingAdd.value = !searchingAdd.value;
  if (!searchingAdd.value) query.value = '';
  void nextTick(() => panel.value?.querySelector<HTMLElement>(searchingAdd.value ? '#assistant-add-options .assistant-menu-search input' : '#assistant-add-options .assistant-add-search-toggle')?.focus({ preventScroll: true }));
}
function insertAtComposerCaret(token: string) {
  const text = assistant.prompt;
  const editor = composerEditor.value;
  const start = editor?.selectionStart ?? text.length;
  const end = editor?.selectionEnd ?? start;
  const before = text.slice(0, start);
  const gap = before && !/\s$/.test(before) ? ' ' : '';
  const applied = applySkillSelection(text, { start, end, query: '' }, token);
  const caret = applied.caret + gap.length;
  commitComposerEdit(applied.text.slice(0, start) + gap + applied.text.slice(start), caret);
  void nextTick(() => {
    composerEditor.value?.focus({ preventScroll: true });
    composerEditor.value?.setSelectionRange(caret, caret);
  });
}
function pickPanelSkill(entry: AssistantSkillSummary) {
  closePopover();
  insertAtComposerCaret(entry.name);
}
function menuKey(event: KeyboardEvent) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !(isButtonElement(event.target))) return;
  const menu = event.target.closest('.assistant-popover');
  if (!menu) return;
  const items = [...menu.querySelectorAll<HTMLButtonElement>('[data-menu-item]:not(:disabled)')];
  if (!items.length) return;
  const index = items.indexOf(event.target);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  event.preventDefault(); items[next]?.focus();
}
function startNewSession() {
  assistant.newSession(); closePopover(); notice.value = '';
  void nextTick(() => composerEditor.value?.focus());
}
// Keep the selected context inline so draft synchronization preserves it when the instruction changes.
function setStarterPrompt(prompt: string) {
  const index = composerReferenceIndex.value;
  const present = new Set(findInlineReferences(prompt, index).map(({ target }) => target.token));
  const retained = new Set(findInlineReferences(assistant.prompt, index)
    .filter(({ target }) => target.attaches && !present.has(target.token))
    .map(({ target }) => target.token));
  assistant.setBuiltInPrompt(appendInlineReferences(prompt, [...retained]));
  void nextTick(() => composerEditor.value?.focus());
}
function preparePrompt(starter: WelcomeStarter) {
  closePopover();
  const prompt = starter.prompt;
  if (starter.attachActiveDocument && !assistant.files.length && !assistant.attachments.length) {
    const fileId = isTableTab(workspace.activeId)
      ? tableFileId(workspace.activeId)
      : workspace.active?.id;
    if (fileId) {
      if (assistant.files.length >= 20) { notice.value = t('一次最多选择 20 篇文档，请先移除一篇参考文档'); return; }
      assistant.files.push(fileId);
    } else if (workspace.activeId.startsWith('attachment:')) {
      const attachment = workspace.tabs.find(tab => tab.id === workspace.activeId)?.attachment;
      if (attachment) void assistant.attachWorkspaceFile(attachment);
    }
  }
  setStarterPrompt(prompt);
}
function prepareExtensionPrompt(starter: WorkbenchAssistantStarter) {
  closePopover();
  if (starter.requiresActiveDocument) {
    const fileId = workspace.active?.id;
    if (fileId && !assistant.files.includes(fileId)) {
      if (assistant.files.length >= 20) { notice.value = t('一次最多选择 20 篇文档，请先移除一篇参考文档'); return; }
      assistant.files.push(fileId);
    }
  }
  setStarterPrompt(starter.prompt);
}
async function handleProposalFollowUp(payload: { prompt: string; autoSend?: boolean }) {
  if (!payload.prompt.trim()) return;
  closePopover();
  assistant.prompt = payload.prompt;
  await nextTick();
  if (payload.autoSend && !controlsLocked.value && assistant.connection && assistant.modelId) {
    await assistant.send();
  } else {
    composerEditor.value?.focus();
  }
}
// The input grows with its content (capped by CSS); its reveal wrapper tweens the
// visible height, so existing lines move with the top edge instead of jumping.
function resizeInput() {
  updateMenuPosition();
}
function updateMenuPosition() {
  if (!['model', 'reasoning', 'add'].includes(popover.value ?? '') || !popoverTrigger) return;
  const element = panel.value;
  const composer = element?.querySelector('.assistant-composer-area');
  const menu = composer?.querySelector('.assistant-popover');
  if (!element || !composer || !menu) return;
  const composerBounds = composer.getBoundingClientRect();
  const triggerBounds = popoverTrigger.getBoundingClientRect();
  const menuWidth = menu.getBoundingClientRect().width;
  const desiredLeft = triggerBounds.left - composerBounds.left;
  menuPosition.value = {
    left: `${Math.max(0, Math.min(desiredLeft, composerBounds.width - menuWidth))}px`,
    bottom: `${composerBounds.bottom - triggerBounds.top + 8}px`,
  };
  const topBoundary = element.querySelector('.assistant-heading')?.getBoundingClientRect().bottom ?? element.getBoundingClientRect().top;
  menuMaxHeight.value = Math.max(80, triggerBounds.top - topBoundary - 16);
}
// The chip row and the textarea tween their own heights, so whatever sits above
// a change (chips, the composer's top edge) glides while the button row stays put.
const contextsReveal = ref<HTMLElement>();
let stopContextsTween: (() => void) | undefined;
watch(contextsReveal, element => {
  stopContextsTween?.();
  stopContextsTween = element ? followContentHeight(element) : undefined;
}, { flush: 'post' });
onBeforeUnmount(() => stopContextsTween?.());
const textareaReveal = ref<HTMLElement>();
let stopTextareaTween: (() => void) | undefined;
watch(textareaReveal, element => {
  stopTextareaTween?.();
  stopTextareaTween = element ? followContentHeight(element) : undefined;
}, { flush: 'post' });
onBeforeUnmount(() => stopTextareaTween?.());
const modelMenu = ref<HTMLElement>();
const addMenu = ref<HTMLElement>();
let popoverHeightMotion: ReturnType<typeof animate> | undefined;
let popoverHeightElement: HTMLElement | undefined;
let popoverHeightVersion = 0;
function stopPopoverHeightMotion() {
  popoverHeightMotion?.cancel();
  popoverHeightMotion = undefined;
  popoverHeightElement?.style.removeProperty('height');
  popoverHeightElement = undefined;
}
async function animatePopoverHeight(element: HTMLElement | undefined) {
  const version = ++popoverHeightVersion;
  const from = element?.getBoundingClientRect().height ?? 0;
  stopPopoverHeightMotion();
  if (!element || !from) return;
  await nextTick();
  if (version !== popoverHeightVersion || !element.isConnected) return;
  const to = element.getBoundingClientRect().height;
  if (!canAnimate(element) || Math.abs(to - from) < 1) return;
  popoverHeightElement = element;
  const animation = animate(element, { height: [`${from}px`, `${to}px`] }, {
    duration: MOTION_DURATION.smooth / 1000,
    ease: springEasing('smooth'),
  });
  popoverHeightMotion = animation;
  await animation.finished;
  if (version === popoverHeightVersion) stopPopoverHeightMotion();
}
watch(popover, () => { ++popoverHeightVersion; stopPopoverHeightMotion(); });
watch([modelView, () => listedModels.value.length, () => assistant.modelsLoading], () => {
  if (popover.value === 'model') void animatePopoverHeight(modelMenu.value);
});
watch([addView, () => panelSkills.value.length], () => {
  if (popover.value === 'add') void animatePopoverHeight(addMenu.value);
});
onBeforeUnmount(() => { ++popoverHeightVersion; stopPopoverHeightMotion(); });
function viewportResized() {
  cancelModeAnimation();
  constrainSidebarWidth();
  resized();
}
function resized() {
  if (floatingRect.value) {
    const rect = floatingRect.value;
    // On touch browsers, an overflowing dragged panel can inflate innerWidth
    // beyond the layout viewport and prevent the compact layout from kicking in.
    const { clientWidth, clientHeight } = (panel.value?.ownerDocument ?? document).documentElement;
    const width = Math.min(rect.width, clientWidth - 16);
    const height = Math.min(rect.height, clientHeight - 16);
    floatingRect.value = { width, height,
      left: Math.max(8, Math.min(rect.left, clientWidth - width - 8)),
      top: Math.max(8, Math.min(rect.top, clientHeight - height - 8)) };
  }
  updateScroll(); updateMenuPosition(); updateSuggestionPosition();
}
function updateScroll() {
  const element = messages.value;
  showLatest.value = !!element && element.scrollHeight - element.scrollTop - element.clientHeight > 120;
}
function scrollToLatest() {
  if (messages.value) messages.value.scrollTop = messages.value.scrollHeight;
  updateScroll();
}
function messageTime(timestamp: number) {
  return new Date(timestamp).toLocaleTimeString(uiLocale.value, { hour: '2-digit', minute: '2-digit' });
}
function answerReady() {
  void nextTick(updateScroll);
}
onMounted(() => {
  // An async panel may finish loading after the user has already closed it.
  if (!assistant.opened) { emit('closed'); return; }
  window.addEventListener('pointerdown', outsidePopover);
  window.addEventListener('resize', viewportResized);
  if (typeof ResizeObserver !== 'undefined') {
    composerObserver = new ResizeObserver(updateMenuPosition);
    if (panel.value) composerObserver.observe(panel.value);
    const composer = panel.value?.querySelector('.assistant-composer-area');
    if (composer) composerObserver.observe(composer);
  }
  void nextTick(() => { resizeInput(); scrollToLatest(); composerEditor.value?.focus({ preventScroll: true }); });
});
onBeforeUnmount(() => {
  cancelModeAnimation();
  endFloatingGesture();
  composerObserver?.disconnect();
  window.removeEventListener('pointerdown', outsidePopover);
  window.removeEventListener('resize', viewportResized);
});
watch(() => assistant.prompt, value => {
  // 外部改写草稿（发送清空、恢复草稿、排队消息回填…）同步进输入框，并作为独立的一步进入撤销栈。
  const editor = composerEditor.value;
  if (editor && value !== editor.value) editor.setValue(value, { history: 'record' });
  if (!value) {
    slashTrigger.value = null;
    slashDismissedAt.value = null;
    mentionTrigger.value = null;
    mentionDismissedAt.value = null;
    skillTrigger.value = null;
    skillDismissedAt.value = null;
  }
  void nextTick(resizeInput);
});
watch(() => assistant.session?.id, () => {
  if (voiceActive.value) {
    voiceBase = undefined;
    voicePreviewApplied = false;
    voice.cancel();
  }
  clearKnownAttachments();
  composerEditor.value?.setValue(assistant.prompt, { history: 'reset' });
});
watch(() => assistant.pendingUserInput?.request.id, (id, previous) => {
  if (id) closePopover();
  void nextTick(() => { scrollToLatest(); resizeInput(); if (!id && previous) composerEditor.value?.focus({ preventScroll: true }); });
});
watch(() => [assistant.files.length, assistant.selection?.text], () => { void nextTick(updateMenuPosition); });
watch(section, () => { closePopover(); void nextTick(() => { resizeInput(); scrollToLatest(); }); });
const skipLeaveTransition = ref(false);
const panelTransitionCss = computed(
  () =>
    !skipLeaveTransition.value &&
    assistant.displayMode !== 'fullscreen' &&
    assistant.displayMode !== 'window' &&
    !props.windowed,
);
watch(
  () => [assistant.opened, assistant.displayMode] as const,
  ([open, mode], [prevOpen, prevMode]) => {
    if (!open && prevOpen && (prevMode === 'fullscreen' || prevMode === 'window' || mode !== prevMode)) {
      skipLeaveTransition.value = true;
    } else if (open) {
      skipLeaveTransition.value = false;
    }
  },
  { flush: 'pre' },
);
watch(() => assistant.opened, open => {
  if (open) {
    pendingCloseEmit = false;
    void nextTick(() => composerEditor.value?.focus({ preventScroll: true }));
  } else {
    if (voiceActive.value) cancelVoiceInput();
    cancelModeAnimation();
    closePopover();
    endFloatingGesture();
  }
});
watch(() => [assistant.displayMode, props.fullscreenTarget], () => {
  // Park any live sandbox overlays atomically before Vue's Teleport uses insertBefore
  // to move this panel between floating, sidebar, and fullscreen hosts.
  panel.value?.dispatchEvent(new CustomEvent('tano:park-sandbox-overlays', { bubbles: true }));
}, { flush: 'pre' });
watch(() => assistant.displayMode, async (mode, previous, onCleanup) => {
  if (mode === 'window' || previous === 'window') return;
  const element = panel.value;
  // Measure before Vue moves the same conversation between Teleport hosts.
  const before = element?.getBoundingClientRect();
  const radius = element && getComputedStyle(element).borderRadius;
  cancelModeAnimation();
  let stale = false;
  onCleanup(() => { stale = true; });
  await nextTick();
  if (stale || !element || !assistant.opened || !before?.width || !before.height ||
    !element.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const after = element.getBoundingClientRect();
  if (!after.width || !after.height) return;
  modeAnimation = element.animate([
    {
      transform: `translate(${before.left - after.left}px, ${before.top - after.top}px) scale(${before.width / after.width}, ${before.height / after.height})`,
      borderRadius: radius,
    },
    { transform: 'none', borderRadius: getComputedStyle(element).borderRadius },
  ], { duration: MOTION_DURATION.snappy + 40, easing: spring('snappy') });
}, { flush: 'pre' });
watch(() => [assistant.displayMode, props.fullscreenTarget], () => {
  endFloatingGesture();
  void nextTick(() => { resized(); resizeInput(); if (assistant.opened) composerEditor.value?.focus({ preventScroll: true }); });
}, { flush: 'post' });
watch(() => [assistant.session?.id, assistant.connectionId], () => { modelView.value = 'main'; modelQuery.value = ''; searchingModels.value = false; });
watch(() => assistant.session?.id, () => { visibleMessages.value = 30; void nextTick(scrollToLatest); });
watch(() => [controlsLocked.value, assistant.connection?.kind], () => {
  if (popover.value === 'reasoning' && (controlsLocked.value || assistant.connection?.kind !== 'codex-cli')) closePopover();
});
watch(() => [assistant.session?.messages.map(message => `${message.content.length}:${message.activity?.length}`).join(','), assistant.busy, assistant.applying, assistant.progress], () => {
  const element = messages.value;
  if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 160)
    void nextTick(scrollToLatest);
});

</script>

<template>
  <Teleport :to="teleportTarget" :disabled="assistant.displayMode === 'sidebar' || assistant.displayMode === 'window' || !!windowed">
  <Transition :name="assistant.displayMode === 'floating' ? 'assistant-floating' : 'assistant-sidebar'" :css="panelTransitionCss" appear @after-leave="afterPanelLeave">
  <aside @dragover="dragReferences" @dragleave="leaveReferences" @drop="dropReferences" ref="panel" v-show="assistant.opened && (assistant.displayMode !== 'fullscreen' || !!fullscreenTarget)" class="assistant-panel" :class="[`assistant-panel-${assistant.displayMode}`, { 'assistant-panel-compact': compact && !windowed, 'assistant-panel-resizing': resizingSidebar }]" :data-surface-role="assistant.displayMode === 'floating' ? 'dialog' : undefined" :style="{ '--assistant-menu-max-height': `${menuMaxHeight}px`, ...sidebarWidthStyle, ...floatingStyle }" :inert="!assistant.opened || undefined" :aria-hidden="!assistant.opened || undefined" :aria-label="t('Tano 助手')" @keydown.esc="imageLightbox ? closeImageLightbox() : closePopover(true)" @keydown="menuKey">
    <header class="assistant-heading" :class="{ 'assistant-heading-windowed': windowed, 'assistant-heading-macos': windowed && nativeOs === 'macos' }" @mousedown="dragWindow" @dblclick="toggleWindowMaximize" @pointerdown="startFloatingGesture" @pointermove="moveFloatingGesture" @pointerup="endFloatingGesture" @pointercancel="endFloatingGesture" @lostpointercapture="endFloatingGesture">
      <button v-if="compact && navigationVisible && assistant.displayMode === 'fullscreen'" class="icon-button" :aria-label="t('展开侧栏')" @click="emit('showNavigation')"><ArrowLeft :size="17" /></button>
      <button v-if="section !== 'conversation'" class="icon-button" :aria-label="t('返回助手对话')" :data-tooltip="t('返回对话')" @click="section = 'conversation'"><ArrowLeft :size="17" /></button>
      <h2 v-if="section !== 'conversation'">{{ section === 'inbox' ? t('机器人收件箱') : t('会话记录') }}</h2>
      <h2 v-else class="assistant-title-heading">
        <button class="assistant-title" :data-tooltip="title" :aria-label="t('打开助手会话记录')" :aria-expanded="popover === 'history'" aria-controls="assistant-history-options" data-assistant-popover @click="togglePopover('history', $event)"><span>{{ title }}</span><span v-if="backgroundRunningCount" class="assistant-title-running-dot" aria-hidden="true" /><ChevronDown :size="16" /></button>
      </h2>
      <ConversationControls v-if="conversationChrome && !windowed" :chrome="conversationChrome" />
      <button v-if="section === 'conversation'" class="icon-button" :data-tooltip="t('新建会话')" :aria-label="t('新建助手会话')" :disabled="assistant.loading" @mousedown.prevent @click="startNewSession"><MessageCirclePlus :size="18" /></button>
      <!-- One overflow menu holds everything that is not used on every turn: layout, agent inbox, sessions and settings. -->
      <button class="icon-button assistant-more-entry" :data-tooltip="activeAgentTasks ? t('机器人收件箱 · {0} 个进行中', [activeAgentTasks]) : t('更多选项')" :aria-label="t('助手更多选项')" :aria-expanded="popover === 'more'" aria-controls="assistant-more-options" data-assistant-popover @click="togglePopover('more', $event)"><MoreHorizontal :size="19" /><span v-if="activeAgentTasks" class="assistant-more-dot" aria-hidden="true" /></button>
      <div v-surface-motion="'AssistantPanel:1'" v-if="popover === 'more'" id="assistant-more-options" class="assistant-popover assistant-more-menu" data-surface-role="popover" role="menu" :aria-label="t('助手更多选项')">
        <div class="assistant-popover-heading" role="presentation"><span>{{ t('显示模式') }}</span></div>
        <div class="assistant-mode-options" role="group" :aria-label="t('助手显示模式')">
          <button v-for="mode in displayModes" :key="mode.id" class="assistant-menu-item" role="menuitemradio" :aria-checked="assistant.displayMode === mode.id" :class="{ selected: assistant.displayMode === mode.id }" data-menu-item @click="selectDisplayMode(mode.id)"><component :is="mode.icon" class="assistant-mode-icon" :size="16" :stroke-width="1.5" /><span class="assistant-menu-label">{{ mode.label }}</span><Check v-if="assistant.displayMode === mode.id" :size="14" class="assistant-menu-check" /></button>
        </div>
        <div class="assistant-menu-divider" role="separator" />
        <button v-if="hasAgentInbox && section !== 'inbox'" class="assistant-menu-item" role="menuitem" data-menu-item @click="closePopover(); section = 'inbox'"><Bot :size="16" :stroke-width="1.5" /><span class="assistant-menu-label">{{ t('机器人收件箱') }}</span><span v-if="activeAgentTasks" class="assistant-menu-badge assistant-menu-badge-active">{{ activeAgentTasks > 99 ? '99+' : activeAgentTasks }}</span></button>
        <button v-if="section !== 'history'" class="assistant-menu-item" role="menuitem" data-menu-item @click="openHistory"><History :size="16" /><span class="assistant-menu-label">{{ t('管理会话') }}</span></button>
        <button v-if="!assistant.demo" class="assistant-menu-item" role="menuitem" data-menu-item @click="closePopover(); emit('openSettings')"><Settings2 :size="16" /><span class="assistant-menu-label">{{ t('助手设置') }}</span></button>
      </div>
      <button v-if="!windowed" class="icon-button" :data-tooltip="t('收起助手')" :aria-label="t('收起助手')" :aria-keyshortcuts="shortcutAriaLabel(toggleShortcut) || undefined" :data-tooltip-shortcut="shortcutKeys(toggleShortcut)[0]" @click="assistant.opened = false"><ChevronsRight v-if="assistant.displayMode === 'sidebar'" :size="19" /><Minus v-else :size="17" /></button>
      <div v-surface-motion="'AssistantPanel:2'" v-if="popover === 'history'" id="assistant-history-options" class="assistant-popover assistant-history-menu" data-surface-role="popover" role="dialog" :aria-label="t('最近助手会话')">
        <div class="assistant-popover-heading"><span>{{ t('会话记录') }}</span><button class="icon-button" :class="{ selected: searchingHistory }" :aria-label="t('搜索会话记录')" :data-tooltip="t('搜索会话')" @click="searchHistory"><Search :size="16" /></button></div>
        <label v-if="searchingHistory" class="assistant-menu-search"><Search :size="15" /><input v-model="historyQuery" :aria-label="t('搜索助手会话')" :placeholder="t('搜索会话')" /></label>
        <div class="assistant-menu-scroll panel-scrollbar">
          <section v-for="group in historyGroups" :key="group.label" class="assistant-history-group">
            <h3>{{ group.label }}</h3>
            <button v-for="session in group.sessions" :key="session.id" class="assistant-menu-item assistant-session-option" :class="{ selected: assistant.session?.id === session.id }" :data-tooltip="session.title" :aria-pressed="assistant.session?.id === session.id" :disabled="assistant.loading" data-menu-item data-no-selection-pop @click="selectHistory(session.id)"><LoaderCircle v-if="assistant.isSessionBusy(session.id) || assistant.isSessionApplying(session.id)" :size="15" class="spinning assistant-session-running-icon" /><MessageCircle v-else :size="17" /><span class="assistant-menu-label">{{ session.title }}</span><small :class="{ 'is-running': assistant.isSessionBusy(session.id) || assistant.isSessionApplying(session.id) }">{{ assistant.isSessionBusy(session.id) || assistant.isSessionApplying(session.id) ? t('进行中') : historyTime(session.updatedAt) }}</small></button>
          </section>
          <p v-if="!historyGroups.length" class="assistant-menu-empty">{{ historyQuery ? t('没有找到匹配的会话') : t('暂无会话记录') }}</p>
        </div>
        <div class="assistant-menu-divider" />
        <button class="assistant-menu-item" data-menu-item @click="openHistory"><History :size="16" /><span class="assistant-menu-label">{{ t('管理会话') }}</span><span v-if="assistant.externalSessions.length" class="assistant-menu-count">{{ assistant.externalSessions.length }} {{ t('条外部提案') }}</span><ChevronRight :size="15" /></button>
      </div>
    </header>
    <div v-if="assistant.demo" class="assistant-demo-label">{{ t('浏览器演示 · 模型响应为模拟数据') }}</div>
    <p v-if="notice" class="assistant-notice" role="status">{{ notice }}</p>
    <p v-if="assistant.error" class="assistant-error" role="alert">
      <button v-if="assistant.error === assistantConnectionRequiredMessage && !assistant.demo && assistant.canConfigure !== false"
        type="button" class="assistant-error-link"
        @click="closePopover(); emit('openSettings')">{{ t('配置模型连接') }}</button>
      <template v-else>{{ assistant.error }}</template>
    </p>

    <component :is="conversationChrome.anchor" v-if="conversationChrome?.selected.value && !windowed && section === 'conversation'" />
    <AgentInboxPanel v-else-if="section === 'inbox'" />

    <div v-else-if="section === 'history'" class="assistant-history">
      <div v-if="!assistant.demo" class="assistant-proposal-actions"><span>{{ t('外部 MCP 提案') }}</span><button class="icon-button" :aria-label="t('刷新外部 MCP 提案')" :data-tooltip="t('刷新提案')" :disabled="assistant.loading" @click="assistant.loadExternal()"><RefreshCw :size="15" /></button></div>
      <div v-for="external in assistant.externalSessions" :key="external.id" class="assistant-history-row"><button :disabled="assistant.loading" @click="assistant.importExternal(external).then(() => section = 'conversation').catch(error => assistant.error = String(error))"><strong>{{ external.title }}</strong><small>{{ t('外部 Agent · 待审阅') }}</small></button></div>
      <p v-if="!assistant.sessions.length" class="assistant-empty">{{ t('暂无会话记录') }}</p>
      <div v-for="session in assistant.sessions" :key="session.id" class="assistant-history-row">
        <button :disabled="assistant.loading" @click="assistant.selectSession(session.id); section = 'conversation'">
          <strong>{{ session.title }}</strong><small>{{ assistant.isSessionBusy(session.id) || assistant.isSessionApplying(session.id) ? t('进行中') : new Date(session.updatedAt).toLocaleString(uiLocale) }}</small>
        </button>
        <button class="icon-button" :disabled="assistant.loading || assistant.isSessionBusy(session.id) || assistant.isSessionApplying(session.id)" :aria-label="t('删除会话 {0}', [session.title])" :data-tooltip="t('删除会话')" @click="deleting = session.id"><Trash2 :size="15" /></button>
      </div>
      <div v-surface-motion="'AssistantPanel:3'" v-if="deleting" class="assistant-delete-confirm" role="alertdialog" :aria-label="t('删除助手会话')">
        <p>{{ t('删除这条会话及其修改记录？') }}</p>
        <button class="secondary-button" @click="deleting = undefined">{{ t('取消') }}</button>
        <button class="primary-button destructive" @click="assistant.deleteSession(deleting).catch(error => assistant.error = String(error)); deleting = undefined">{{ t('删除会话') }}</button>
      </div>
    </div>

    <template v-else>
      <div class="assistant-transcript">
      <div ref="messages" class="assistant-messages panel-scrollbar" role="log" :aria-label="t('助手对话')" @scroll="updateScroll(); clearMessageImageHover()">
        <LoadingSkeleton v-if="assistant.loading && !assistant.session?.messages.length" :rows="5" />
        <div
          v-else-if="!assistant.session?.messages.length"
          v-enter-stagger="'.assistant-welcome-mark, .assistant-welcome-body h3, .assistant-starters > button'"
          class="assistant-welcome"
        >
          <!-- Reserved for platform AI settings; currently greets with a flutter. -->
          <button type="button" class="assistant-welcome-mark" :aria-label="t('同页助手')" :data-tooltip="t('同页助手')" @click="welcomeButterfly?.flutter()">
            <AssistantButterfly ref="welcomeButterfly" class="assistant-welcome-butterfly" />
          </button>
          <!-- Starters follow what the composer carries: a quote, one note, several notes, attachments or nothing. -->
          <Transition name="assistant-welcome-swap" mode="out-in">
            <div :key="composerContext" class="assistant-welcome-body" :data-context="composerContext">
              <h3>{{ welcomeTitle }}</h3>
              <div class="assistant-starters" :aria-label="t('快捷开始')">
                <button
                  v-for="item in welcomeItems"
                  :key="item.id"
                  type="button"
                  :class="item.kind === 'builtin' ? 'assistant-starter' : 'assistant-extension-starter'"
                  :disabled="controlsLocked || (item.kind === 'extension' && item.starter.requiresActiveDocument && !workspace.active)"
                  @click="item.kind === 'builtin' ? preparePrompt(item.starter) : prepareExtensionPrompt(item.starter)"
                ><component :is="item.icon" :size="17" /><span>{{ item.label }}</span></button>
              </div>
            </div>
          </Transition>
        </div>
        <button v-if="(assistant.session?.messages.length ?? 0) > visibleMessages" class="assistant-text-action" @click="visibleMessages += 30">{{ t('查看较早消息') }}</button>
        <div v-if="displayed.length" class="assistant-conversation-meta">{{ t('同页助手 ·') }} {{ messageTime(displayed[0]!.createdAt) }}</div>
        <article v-for="message in displayed" :key="message.id" :data-message-id="message.id" class="assistant-message" :class="`assistant-message-${message.role}`" :aria-label="message.role === 'user' ? t('你的消息') : t('助手回答')">
          <div v-if="message.role === 'user' && (userSelectionSources(message).length || message.attachments?.length)"
            class="assistant-citations assistant-attachments" :aria-label="message.attachments?.length ? t('已发送的附件') : t('已发送的引用')">
            <button v-for="source in userSelectionSources(message)" :key="source.id" class="assistant-sent-selection" :data-tooltip="`${source.path}\n${source.selection!.text}`" :aria-label="t('引用文字：{0}', [source.selection!.text])" @click="openSource(source)"><Quote :size="12" /><span>{{ source.selection!.text }}</span></button>
            <component
              :is="sentAttachmentClickable(message, attachment) ? 'button' : 'span'"
              v-for="(attachment, index) in message.attachments"
              :key="`attachment-${index}-${attachment.name}`"
              :type="sentAttachmentClickable(message, attachment) ? 'button' : undefined"
              class="assistant-sent-file"
              :data-tooltip="sentAttachmentPreview(message, attachment)?.url ? undefined : sentAttachmentTooltip(attachment)"
              @mouseenter="showSentAttachmentHover($event, message, attachment)"
              @mouseleave="clearMessageImageHover"
              @click="openSentAttachment(message, attachment)"
            >
              <img v-if="sentAttachmentPreview(message, attachment)?.url" class="assistant-sent-file-thumb" :src="sentAttachmentPreview(message, attachment)!.url" alt="" />
              <ResourceIcon v-else :path="attachment.name" :size="12" />
              <span>{{ sentAttachmentLabel(attachment) }}</span>
            </component>
          </div>
          <template v-if="message.role === 'user'">
            <div v-if="message.content" class="assistant-message-text"><template v-for="(segment, index) in userMessageSegments(message)" :key="index"><template v-if="segment.kind === 'text'">{{ segment.text }}</template><span v-else class="assistant-inline-reference" :class="{ 'is-clickable': segment.clickable }" :data-kind="segment.targetKind" :data-tooltip="segment.tooltip" :role="segment.clickable ? 'button' : undefined" :tabindex="segment.clickable ? 0 : undefined" @mouseenter="segment.previewUrl && showMessageImageHover($event, segment)" @mouseleave="segment.previewUrl && clearMessageImageHover()" @click="segment.clickable && openMessageReference(segment)" @keydown.enter.prevent="segment.clickable && openMessageReference(segment)" @keydown.space.prevent="segment.clickable && openMessageReference(segment)"><img v-if="segment.previewUrl" class="assistant-inline-reference-thumb" :src="segment.previewUrl" alt="" /><ResourceIcon v-else-if="segment.path" :path="segment.path" :size="13" /><Plug v-else :size="12" /><span class="assistant-inline-reference-name">{{ segment.name }}</span></span></template></div>
          </template>
          <AssistantMessageBody v-else :message="message">
            <template #input="{ input }"><AssistantQuestionCard v-if="input.id !== assistant.pendingUserInput?.request.id" :request="input" /></template>
            <template #text="{ content, id }"><div class="assistant-answer"><MarkdownEditor :model-value="answerMarkdown({ ...message, content })" :document-id="`assistant-${message.id}-${id}`" :reference-targets="assistant.session?.workspaceId === workspace.workspace?.id ? workspace.referenceTargets : []" readonly :reveal-markdown="false" open-links-on-tap :resolve-image="() => null" @open-link="sourceLink(message, $event)" @open-reference="openAnswerReference" @ready="answerReady" @error="notice = $event" /></div></template>
          </AssistantMessageBody>
          <AgentSuiteNotices v-if="message.agentSuiteEvents?.length" :events="message.agentSuiteEvents"
            :disabled="controlsLocked" @rollback="assistant.rollbackAgentSuite(message.id, $event)" />
          <!-- Failed, cancelled and interrupted runs explain themselves in AssistantRunSummary. -->
          <p v-if="message.error && !['failed', 'cancelled', 'interrupted'].includes(message.state ?? '')" class="assistant-message-error"><CircleAlert :size="14" aria-hidden="true" /><span>{{ message.error }}</span></p>
          <details v-if="!message.activity && message.toolResults?.some(result => result.status === 'failed')" class="assistant-tool-errors">
            <summary>{{ t('工具执行记录：') }}{{ message.toolResults.filter(result => result.status === 'failed').length }} {{ t('次失败') }}</summary>
            <p v-for="(result, index) in message.toolResults.filter(result => result.status === 'failed')" :key="index">{{ assistantToolLabel(result.name) }}：{{ result.error }}</p>
          </details>
          <div v-if="message.state === 'failed' && message.error?.includes(t('模型服务返回 HTTP'))" class="assistant-recovery-actions">
            <button type="button" class="assistant-text-action" :disabled="controlsLocked" @click="chooseRecoveryModel"><Cpu :size="13" />{{ t('切换模型') }}</button>
            <button v-if="!assistant.demo" type="button" class="assistant-text-action" :disabled="controlsLocked" @click="closePopover(); emit('openSettings')"><Plug :size="13" />{{ t('模型连接') }}</button>
          </div>
          <div v-if="message.role === 'assistant' && messageSources.get(message.id)?.length" class="assistant-citations"><button v-for="source in messageSources.get(message.id)" :key="source.id" :data-tooltip="source.path" @click="openSource(source)"><FileText :size="12" />{{ source.id }} · {{ source.path }}</button></div>
          <small v-if="message.rules?.length" class="assistant-rules">{{ t('工作区约定：') }}{{ message.rules.join('、') }}</small>
          <AssistantChangeList v-if="message.proposals?.length" :proposals="message.proposals" :busy="assistant.busy || assistant.applying"
            @review="assistant.review" @reject="assistant.reject" @verify="assistant.verify" @undo="assistant.undo"
            @suggestions="assistant.publishSuggestions" @open-reference="openAnswerReference" @send-follow-up="handleProposalFollowUp" />
          <div v-if="message.role === 'assistant' && !['running', 'waiting'].includes(message.state ?? '')" class="assistant-message-actions">
            <button class="icon-button" :data-tooltip="t('复制回答')" :aria-label="t('复制助手回答')" :disabled="!assistantAnswerText(message).trim()" @click="copy(message)"><Copy :size="14" /></button>
            <button v-if="assistant.replyTarget" class="icon-button" :data-tooltip="t('填写回复草稿：{0}', [assistant.replyTarget.label])" :aria-label="t('将助手回答填入回复草稿')" :disabled="assistant.busy || assistant.applying || !assistantAnswerText(message).trim()" @click="draftReply(message)"><Reply :size="14" /></button>
            <button class="icon-button" :data-tooltip="t('保存为文档')" :aria-label="t('将助手回答保存为文档')" :disabled="assistant.busy || assistant.applying || !assistantAnswerText(message).trim()" @click="exportMessage = message"><FilePlus2 :size="14" /></button>
            <button class="icon-button" :data-tooltip="t('从此处分叉新会话')" :aria-label="t('从此处分叉新会话')" :disabled="assistant.busy || assistant.applying" @click="forkFrom(message)"><GitBranch :size="14" /></button>
            <button v-if="hasCodeEdits(message)" class="icon-button" :data-tooltip="t('撤回本轮代码修改')" :aria-label="t('撤回本轮代码修改')" :disabled="assistant.busy || assistant.applying" @click="rollbackCode(message)"><Undo2 :size="14" /></button>
            <small v-if="message.usage && (message.usage.input || message.usage.output) || message.timing" class="assistant-message-stats" :aria-label="t('回答统计')">
              <span v-if="message.usage && (message.usage.input || message.usage.output)" class="assistant-stat-group" :title="t('输入与输出的 token 用量')">
                <span>{{ t('输入') }} {{ message.usage.input.toLocaleString(uiLocale) }}</span><span aria-hidden="true">·</span><span>{{ t('输出') }} {{ message.usage.output.toLocaleString(uiLocale) }} token</span>
              </span>
              <span v-if="message.timing" class="assistant-stat-group">
                <template v-if="message.timing.firstContentMs !== undefined"><span>{{ t('首段') }} {{ (message.timing.firstContentMs / 1000).toFixed(1) }} {{ t('秒') }}</span><span aria-hidden="true">·</span></template><span>{{ t('总计') }} {{ (message.timing.totalMs / 1000).toFixed(1) }} {{ t('秒') }}</span>
              </span>
            </small>
          </div>
        </article>
        <div v-if="assistant.busy || assistant.applying" class="assistant-progress">
          <span class="assistant-progress-status" role="status"><LoaderCircle v-if="!assistant.pendingUserInput" :size="14" class="spinning" /><span>{{ assistant.applying ? t('正在处理修改') : assistant.progress }}</span></span>
          <AssistantGenerationHint v-if="assistant.busy && !assistant.applying && !assistant.pendingUserInput" :connection-kind="assistant.connection?.kind" />
        </div>
      </div>
      <button v-if="showLatest" class="assistant-jump-latest" :data-tooltip="t('回到最新消息')" :aria-label="t('滚动到最新消息')" @click="scrollToLatest"><ArrowDown :size="20" /></button>
      </div>
      <form v-if="exportMessage" class="assistant-export" @submit.prevent="exportAnswer"><label>{{ t('文档路径') }}<input v-model="exportPath" required maxlength="220" /></label><button class="secondary-button" type="button" @click="exportMessage = undefined">{{ t('取消') }}</button><button class="primary-button"><FilePlus2 :size="14" />{{ t('生成保存建议') }}</button></form>
      <slot name="quota" />
      <div class="assistant-composer-area" :class="{ 'assistant-composer-area-question': assistant.pendingUserInput }">
        <div ref="modelMenu" v-surface-motion="'AssistantPanel:5'" v-if="popover === 'model'" id="assistant-model-options" class="assistant-popover assistant-model-menu" data-surface-role="popover" :style="menuPosition" :aria-label="t('模型选择')">
          <div class="assistant-popover-heading">
            <button v-if="modelView !== 'main'" class="icon-button" :data-tooltip="t('返回模型列表')" :aria-label="t('返回模型列表')" @click="setModelView('main')"><ArrowLeft :size="16" /></button>
            <span>{{ modelView === 'connections' ? t('模型连接') : modelView === 'manual' ? t('指定模型') : t('选择模型') }}</span>
            <button v-if="modelView === 'main' && !assistant.demo && assistant.canConfigure !== false"
              type="button" class="icon-button" :aria-label="t('配置模型连接')" :data-tooltip="t('配置模型连接')"
              @click="closePopover(); emit('openSettings')"><Settings2 :size="15" /></button>
            <button v-if="modelView === 'main'" class="icon-button" :class="{ selected: searchingModels }" :aria-label="t('搜索模型列表')" :data-tooltip="searchingModels ? t('收起搜索') : t('搜索模型')" :aria-expanded="searchingModels" aria-controls="assistant-model-search" @click="searchModels"><Search :size="15" /></button>
            <button v-if="modelView === 'main'" class="icon-button" :aria-label="t('刷新模型列表')" :data-tooltip="t('刷新模型列表')" :disabled="assistant.modelsLoading || controlsLocked" @click="assistant.refreshModels()"><LoaderCircle v-if="assistant.modelsLoading" :size="15" class="spinning" /><RefreshCw v-else :size="15" /></button>
          </div>
          <template v-if="modelView === 'connections'">
            <div class="assistant-menu-scroll panel-scrollbar">
              <button v-for="connection in assistant.connections" :key="connection.id" class="assistant-menu-item" :class="{ selected: assistant.connectionId === connection.id }" :aria-pressed="assistant.connectionId === connection.id" :disabled="controlsLocked" data-menu-item data-no-selection-pop @click="changeConnection(connection.id)">
                <AssistantConnectionAvatar class="assistant-connection-avatar" :connection="connection" :size="18" />
                <span class="assistant-menu-label">{{ connection.name }}</span>
                <Check v-if="assistant.connectionId === connection.id" :size="16" class="assistant-menu-check" />
              </button>
            </div>
            <div v-if="!assistant.demo && assistant.canConfigure !== false" class="assistant-menu-divider" />
            <button v-if="!assistant.demo && assistant.canConfigure !== false" class="assistant-menu-item" data-menu-item @click="closePopover(); emit('openSettings')"><Plus :size="17" /><span class="assistant-menu-label">{{ t('添加模型连接') }}</span></button>
          </template>
          <template v-else-if="modelView === 'manual'">
            <form class="assistant-manual-model" @submit.prevent="changeModel(manualModelId)">
              <input id="assistant-model-id" v-model="manualModelId" :aria-label="t('当前对话的模型 ID')" :placeholder="t('模型 ID')" maxlength="200" autocomplete="off" :disabled="controlsLocked" />
              <button class="icon-button" :aria-label="t('确认对话模型')" :data-tooltip="t('确认模型')" :disabled="!manualModelId.trim() || controlsLocked"><Check :size="16" /></button>
            </form>
          </template>
          <template v-else>
            <button class="assistant-menu-item assistant-connection-option" :aria-label="t('选择模型连接')" :disabled="controlsLocked" data-menu-item @click="setModelView('connections')">
              <AssistantConnectionAvatar v-if="assistant.connection" class="assistant-connection-avatar" :connection="assistant.connection" :size="18" />
              <Plug v-else :size="17" />
              <span class="assistant-menu-label">{{ assistant.connection?.name ?? (assistant.connectionId ? t('连接已移除') : t('选择模型连接')) }}</span>
              <ChevronRight :size="16" />
            </button>
            <div class="assistant-menu-divider" />
            <div class="assistant-model-search-reveal" :class="{ expanded: searchingModels }" :inert="!searchingModels">
              <div>
                <label class="assistant-menu-search"><Search :size="15" /><input id="assistant-model-search" v-model="modelQuery" :aria-label="t('搜索模型')" :placeholder="t('搜索模型')" /></label>
              </div>
            </div>
            <div class="assistant-menu-scroll panel-scrollbar" :aria-label="t('模型列表')">
              <button v-for="model in listedModels" :key="model" class="assistant-menu-item assistant-model-option" :class="{ selected: assistant.modelId === model }" :data-tooltip="model" :aria-label="t('使用模型 {0}', [model])" :aria-pressed="assistant.modelId === model" :disabled="controlsLocked" data-menu-item data-no-selection-pop @click="changeModel(model)">
                <span class="assistant-model-icon-slot"><AssistantModelIcon :model="model" :size="12" /></span>
                <span class="assistant-menu-label">{{ model === 'cli-default' ? t('CLI 默认模型') : model }}</span>
                <span v-if="!assistant.models.includes(model)" class="assistant-menu-badge">{{ t('自定义') }}</span>
                <Check v-if="assistant.modelId === model" :size="16" class="assistant-menu-check" />
              </button>
              <LoadingSkeleton v-if="assistant.modelsLoading && !listedModels.length" :rows="3" />
              <p v-else-if="!listedModels.length" class="assistant-menu-empty">{{ modelQuery ? t('没有找到匹配的模型') : assistant.connection ? t('暂无可用模型') : t('请选择模型连接') }}</p>
              <!-- 手动指定是低频兜底入口，放在列表末尾随滚动出现，不常驻占用底部空间。 -->
              <template v-if="assistant.connection && !assistant.connection.platformProvider">
                <div class="assistant-menu-divider" />
                <button class="assistant-menu-item" :aria-label="t('手动指定对话模型')" :disabled="controlsLocked" data-menu-item @click="inputModel"><Pencil :size="16" /><span class="assistant-menu-label">{{ t('手动指定模型') }}</span></button>
              </template>
            </div>
            <p v-if="assistant.modelsError" class="assistant-model-error" role="alert">{{ assistant.modelsError }}</p>
            <div v-if="!assistant.connections.length && !assistant.demo && assistant.canConfigure !== false" class="assistant-menu-divider" />
            <button v-if="!assistant.connections.length && !assistant.demo && assistant.canConfigure !== false" class="assistant-menu-item" data-menu-item @click="closePopover(); emit('openSettings')"><Plus :size="16" /><span class="assistant-menu-label">{{ t('添加模型连接') }}</span></button>
          </template>
        </div>
        <div ref="addMenu" v-surface-motion="'AssistantPanel:6'" v-if="popover === 'add'" id="assistant-add-options" class="assistant-popover assistant-add-menu" data-surface-role="popover" :style="menuPosition" :aria-label="addView === 'skills' ? t('技能') : t('添加内容')">
          <template v-if="addView === 'main'">
            <button class="assistant-menu-item" data-menu-item :disabled="draftLocked || !hasMentionSources" @click="triggerComposerPrefix('@')"><AtSign :size="18" /><span class="assistant-menu-label">{{ t('引用资料') }}</span></button>
            <button class="assistant-menu-item" data-menu-item :disabled="draftLocked" @click="triggerComposerPrefix('/')"><SquareSlash :size="18" /><span class="assistant-menu-label">{{ t('命令') }}</span></button>
            <button v-if="assistant.availableSkills.length" class="assistant-menu-item" data-menu-item :disabled="draftLocked" @click="openAddView('skills')"><Wand :size="18" /><span class="assistant-menu-label">{{ t('技能') }}</span><ChevronRight :size="15" /></button>
            <div class="assistant-menu-divider" />
            <button class="assistant-menu-item" :disabled="assistant.demo || assistant.canConfigure === false || controlsLocked" data-menu-item @click="closePopover(); emit('openSettings')"><Plug :size="18" /><span class="assistant-menu-label">{{ t('添加模型连接') }}</span><span v-if="assistant.demo" class="assistant-menu-badge">{{ t('桌面版') }}</span></button>
          </template>
          <template v-else>
            <div class="assistant-popover-heading"><button class="icon-button" :aria-label="t('返回添加内容')" :data-tooltip="t('返回')" @click="addView = 'main'"><ArrowLeft :size="16" /></button><span>{{ t('技能') }}</span><button type="button" class="icon-button assistant-add-search-toggle" :class="{ selected: searchingAdd }" :aria-label="t('搜索')" :data-tooltip="searchingAdd ? t('收起搜索') : t('搜索')" :aria-expanded="searchingAdd" @click="toggleAddSearch"><Search :size="15" /></button></div>
            <div class="assistant-model-search-reveal" :class="{ expanded: searchingAdd }" :inert="!searchingAdd"><div><label class="assistant-menu-search"><Search :size="15" /><input v-model="query" :aria-label="t('搜索技能')" :placeholder="t('搜索技能')" /></label></div></div>
            <div class="assistant-menu-scroll panel-scrollbar">
              <button v-for="entry in panelSkills" :key="entry.name" class="assistant-menu-item" :data-tooltip="entry.description" :disabled="draftLocked" data-menu-item @click="pickPanelSkill(entry)">
                <Wand :size="16" />
                <span class="assistant-add-entry assistant-add-entry-fade"><span>{{ entry.name }}</span><small>{{ entry.description }}</small></span>
              </button>
              <p v-if="!panelSkills.length" class="assistant-menu-empty">{{ t('没有匹配的技能') }}</p>
            </div>
          </template>
        </div>
        <div v-surface-motion="'AssistantPanel:7'" v-if="popover === 'reasoning' && assistant.connection?.kind === 'codex-cli'" id="assistant-reasoning-options" class="assistant-popover assistant-reasoning-menu" data-surface-role="popover" :style="menuPosition" role="dialog" :aria-label="t('当前对话的推理强度')">
          <h3 class="assistant-reasoning-heading">
            <span>{{ t('推理强度') }}</span>
            <span class="assistant-reasoning-info" tabindex="0" role="img" :aria-label="t('用于当前对话。可用强度取决于所选模型。')" :data-tooltip="t('用于当前对话。可用强度取决于所选模型。')"><Info :size="12" /></span>
          </h3>
          <div role="radiogroup" :aria-label="t('推理强度')">
            <button v-for="choice in reasoningChoices" :key="choice.id" type="button" role="radio" :aria-label="choice.label"
              :aria-describedby="`assistant-reasoning-detail-${choice.id}`" :aria-checked="assistant.reasoningEffort === choice.id"
              class="assistant-menu-item assistant-reasoning-option" :class="{ selected: assistant.reasoningEffort === choice.id }"
              :disabled="controlsLocked" data-menu-item data-no-selection-pop @click="changeReasoning(choice.id)">
              <span class="assistant-reasoning-label">
                <span>{{ choice.label }}</span>
                <small :id="`assistant-reasoning-detail-${choice.id}`">{{ choice.detail }}</small>
              </span>
              <Check v-if="assistant.reasoningEffort === choice.id" class="assistant-menu-check" :size="16" />
            </button>
          </div>
        </div>
      <AssistantQuestionCard v-if="assistant.pendingUserInput" :key="assistant.pendingUserInput.request.id" :request="assistant.pendingUserInput.request" />
      <section v-if="assistant.btw" class="assistant-btw-card" :aria-label="t('顺便问一下回答')" data-surface-role="card">
        <header class="assistant-btw-header">
          <span class="assistant-btw-title">
            <MessageSquarePlus :size="13" />
            <strong>{{ t('顺便问一下') }}</strong>
            <small>{{ t('独立上下文 · 不写入主会话') }}</small>
          </span>
          <div class="assistant-btw-actions">
            <button
              v-if="assistant.btw.answer"
              type="button"
              class="icon-button"
              :aria-label="t('复制顺便问一下回答')"
              :data-tooltip="t('复制回答')"
              @click="copyBtwAnswer"
            ><Copy :size="12" /></button>
            <button
              v-if="assistant.btw.state === 'running'"
              type="button"
              class="icon-button"
              :aria-label="t('停止顺便问一下生成')"
              :data-tooltip="t('停止生成')"
              @click="assistant.stopBtw()"
            ><Square :size="11" fill="currentColor" /></button>
            <button
              type="button"
              class="icon-button"
              :aria-label="t('关闭顺便问一下')"
              :data-tooltip="t('关闭')"
              @click="assistant.dismissBtw()"
            ><X :size="13" /></button>
          </div>
        </header>
        <div class="assistant-btw-body panel-scrollbar">
          <p class="assistant-btw-question">{{ assistant.btw.question }}</p>
          <div v-if="assistant.btw.answer" class="assistant-answer assistant-btw-answer">
            <MarkdownEditor
              :model-value="assistant.btw.answer"
              :document-id="`assistant-btw-${assistant.btw.id}`"
              readonly
              :reveal-markdown="false"
              open-links-on-tap
              :resolve-image="() => null"
            />
          </div>
          <p v-else-if="assistant.btw.state === 'running'" class="assistant-btw-status">
            <LoaderCircle :size="13" class="assistant-process-spinner" />
            <span>{{ t('正在快速回答…') }}</span>
          </p>
          <p v-if="assistant.btw.error" class="assistant-message-error">{{ assistant.btw.error }}</p>
          <p v-else-if="assistant.btw.state === 'cancelled'" class="assistant-btw-status">{{ t('已停止') }}</p>
        </div>
      </section>
      <AssistantQueueTray
        v-if="assistant.queuedMessages.length"
        :items="assistant.queuedMessages"
        :busy="assistant.busy"
        :disabled="draftLocked"
        @steer="assistant.steerQueued($event)"
        @edit="editQueuedMessage($event)"
        @remove="assistant.removeQueued($event)"
        @reorder="(id, toIndex) => assistant.reorderQueued(id, toIndex)"
        @resume="assistant.resumeQueue()"
      />
      <form class="assistant-composer" :class="{ 'is-drop-target': dropTargetActive, 'is-voice-active': voiceActive }" @submit.prevent="submitComposer" @keydown.esc="voiceActive && cancelVoiceInput()">
        <div
          v-if="slashMenuOpen"
          v-surface-motion="'AssistantPanel:slash'"
          id="assistant-slash-options"
          class="assistant-popover assistant-mention-menu"
          data-surface-role="popover"
          role="listbox"
          :style="suggestionPosition"
          :aria-label="t('斜杠命令联想')"
        >
          <div class="assistant-menu-scroll panel-scrollbar">
            <button
              v-for="(cmd, index) in slashOptions"
              :id="`assistant-slash-item-${index}`"
              :key="cmd.id"
              type="button"
              role="option"
              class="assistant-mention-option"
              :class="{ selected: index === slashActiveIndex }"
              :aria-selected="index === slashActiveIndex"
              :title="`/${cmd.name} · ${cmd.label} · ${cmd.description}`"
              @mouseenter="slashActiveIndex = index"
              @mousedown.prevent="selectSlashCommand(cmd)"
            >
              <component :is="slashCommandIcons[cmd.id] ?? Terminal" :size="13" />
              <strong>{{ cmd.name }}<em v-if="cmd.argHint">{{ cmd.argHint }}</em></strong>
              <span>{{ cmd.description }}</span>
            </button>
            <p v-if="!slashOptions.length" class="assistant-menu-empty">{{ t('没有匹配的命令') }}</p>
          </div>
        </div>
        <div
          v-if="mentionMenuOpen"
          v-surface-motion="'AssistantPanel:mention'"
          id="assistant-mention-options"
          class="assistant-popover assistant-mention-menu" data-surface-role="popover"
          role="listbox"
          :style="suggestionPosition"
          :aria-label="t('上下文引用联想')"
        >
          <div class="assistant-menu-scroll panel-scrollbar">
            <button
              v-for="(candidate, index) in mentionCandidates"
              :id="`assistant-mention-item-${index}`"
              :key="candidate.key"
              type="button"
              role="option"
              class="assistant-mention-option"
              :class="{ selected: index === mentionActiveIndex }"
              :aria-selected="index === mentionActiveIndex"
              :title="candidate.kind === 'plugin' ? `${candidate.token} · ${candidate.entry.pluginName} · ${candidate.entry.provider.description}` : candidate.file.path"
              @mouseenter="mentionActiveIndex = index"
              @mousedown.prevent="selectMention(candidate)"
            >
              <template v-if="candidate.kind === 'plugin'">
                <Plug :size="13" />
                <strong>{{ candidate.token }}</strong>
                <span>{{ candidate.entry.provider.label }} · {{ candidate.entry.pluginName }}</span>
              </template>
              <template v-else>
                <component :is="mentionFileIcon(candidate.file.path)" :size="13" />
                <strong>{{ candidate.file.name }}</strong>
                <span>{{ candidate.file.id === workspace.active?.id ? t('当前文档') : parentFolder(candidate.file.path) }}</span>
              </template>
              <Check
                v-if="candidate.kind === 'plugin' ? assistant.pluginContextKeys.includes(candidate.entry.key) : (assistant.files.includes(candidate.file.id) || assistant.attachments.some(item => item.workspacePath === candidate.file.path))"
                :size="13"
                class="assistant-menu-check"
              />
            </button>
            <p v-if="!mentionCandidates.length" class="assistant-menu-empty">{{ t('没有匹配的文件或插件上下文') }}</p>
          </div>
        </div>
        <div
          v-if="skillMenuOpen"
          v-surface-motion="'AssistantPanel:skill'"
          id="assistant-skill-options"
          class="assistant-popover assistant-mention-menu"
          data-surface-role="popover"
          role="listbox"
          :style="suggestionPosition"
          :aria-label="t('技能联想')"
        >
          <div class="assistant-menu-scroll panel-scrollbar">
            <button
              v-for="(entry, index) in skillOptions"
              :id="`assistant-skill-item-${index}`"
              :key="entry.name"
              type="button"
              role="option"
              class="assistant-mention-option"
              :class="{ selected: index === skillActiveIndex }"
              :aria-selected="index === skillActiveIndex"
              :title="`$${entry.name} · ${entry.sourceLabel ?? entry.source} · ${entry.description}`"
              @mouseenter="skillActiveIndex = index"
              @mousedown.prevent="selectSkill(entry)"
            >
              <Wand :size="13" />
              <strong>{{ entry.name }}</strong>
              <span>{{ entry.description }}</span>
            </button>
            <p v-if="!skillOptions.length" class="assistant-menu-empty">{{ assistant.availableSkills.length ? t('没有匹配的技能') : t('当前未发现 Agent Skill（可在 .tano/skills/ 或 .agents/skills/ 添加 SKILL.md）') }}</p>
          </div>
        </div>
        <div
          v-if="assistant.workflowMode"
          class="assistant-workflow-bar"
          :class="`is-${assistant.workflowMode}`"
          role="status"
        >
          <span class="assistant-workflow-badge">
            <component :is="slashCommandIcons[assistant.workflowMode] ?? Terminal" :size="13" />
            <strong v-if="assistant.workflowMode === 'plan'">{{ t('计划模式 · 只读沙箱') }}</strong>
            <strong v-else-if="assistant.workflowMode === 'grill-me'">{{ t('深度追问 · 只读访谈') }}</strong>
            <strong v-else>{{ t('深度目标 · 自动闭环') }}</strong>
          </span>
          <div class="assistant-workflow-actions">
            <button
              v-if="assistant.workflowMode === 'plan' && assistant.session?.messages.length"
              type="button"
              class="assistant-workflow-cta"
              :disabled="assistant.busy || assistant.loading || assistant.applying"
              @click="assistant.approvePlanAndExecute()"
            >{{ t('按计划执行') }}</button>
            <button
              v-else-if="assistant.workflowMode === 'grill-me' && assistant.session?.messages.length"
              type="button"
              class="assistant-workflow-cta"
              :disabled="assistant.busy || assistant.loading || assistant.applying"
              @click="assistant.synthesizeGrillToPlan()"
            >{{ t('生成实施计划') }}</button>
            <button
              v-else-if="assistant.workflowMode === 'goal' && assistant.session?.messages.length && !assistant.busy"
              type="button"
              class="assistant-workflow-cta"
              :disabled="assistant.loading || assistant.applying"
              @click="assistant.continueGoal()"
            >{{ t('继续推进') }}</button>
            <button
              type="button"
              class="icon-button assistant-workflow-exit"
              :aria-label="t('退出当前模式')"
              :data-tooltip="t('退出模式')"
              :disabled="assistant.busy"
              @click="assistant.setWorkflowMode(null)"
            ><X :size="12" /></button>
          </div>
        </div>
        <div ref="contextsReveal" class="assistant-contexts-reveal"><div>
        <div v-if="assistant.selection || assistant.attachments.length" class="assistant-contexts" :aria-label="t('已附加的上下文')">
          <div v-if="assistant.selection" :key="`selection-${assistant.selection.text}`" class="assistant-context assistant-selection" :title="`${workspace.workspace?.files.find(file => file.id === assistant.selection?.fileId)?.path ?? assistant.selection.fileId}\n${assistant.selection.text}`" :aria-label="t('引用文字：{0}', [assistant.selection.text])"><Quote :size="13" /><span>{{ assistant.selection.text }}</span><button type="button" class="icon-button" :aria-label="t('清除助手选区')" :data-tooltip="t('清除选区')" :disabled="draftLocked" @click="assistant.selection = null"><X :size="13" /></button></div>
          <div
            v-for="attachment in assistant.attachments"
            :key="attachment.id"
            class="assistant-context assistant-attachment-chip"
            :class="{ 'is-clickable': !!attachmentPreviews.get(attachment.id)?.url }"
            :data-tooltip="attachmentPreviews.get(attachment.id)?.url ? undefined : attachmentChipTooltip(attachment)"
            @mouseenter="showComposerAttachmentHover($event, attachment)"
            @mouseleave="clearComposerReferenceHover"
            @click="openDraftAttachmentLightbox(attachment)"
          >
            <img v-if="attachmentPreviews.get(attachment.id)?.url" class="assistant-context-thumb" :src="attachmentPreviews.get(attachment.id)!.url" alt="" />
            <ResourceIcon v-else :path="attachmentTokenPath(attachment)" :size="13" />
            <span>{{ attachmentChipLabel(attachment) }}</span>
            <button
              type="button"
              class="icon-button"
              :aria-label="t('移除附件：{0}', [attachmentChipLabel(attachment)])"
              :data-tooltip="t('移除附件：{0}', [attachmentChipLabel(attachment)])"
              :disabled="draftLocked"
              @click.stop="removeComposerAttachment(attachment.id)"
            ><X :size="10" /></button>
          </div>
        </div>
        </div></div>
        <div ref="textareaReveal" class="assistant-textarea-reveal">
        <!-- 单层输入框：文字、光标与 @引用 都在同一个可编辑元素里，引用是占真实宽度的不可编辑内联元素。 -->
        <div
          ref="composerInput"
          class="assistant-composer-input"
          tabindex="0"
          :aria-label="t('给助手的任务')"
          :aria-placeholder="composerPlaceholder"
          :aria-expanded="!!activeComposerMenuId || undefined"
          :aria-controls="activeComposerMenuId"
          :aria-activedescendant="activeComposerDescendantId"
          @focus="textareaFocused = true"
          @blur="textareaFocused = false"
          @scroll="clearComposerReferenceHover"
          @mouseover="hoverComposerReference"
          @mouseleave="clearComposerReferenceHover"
          @mousedown="clearComposerReferenceHover"
          @click="clickComposerReference"
          @keydown="sendKey"
          @paste="pasteAttachments"
        />
        <!-- 叠层占位文字，在聚焦/失焦时交叉淡入。 -->
        <Transition name="assistant-placeholder-swap">
          <span v-if="!assistant.prompt && !isComposing" :key="composerPlaceholder" class="assistant-composer-placeholder" aria-hidden="true">{{ composerPlaceholder }}</span>
        </Transition>
        </div>
        <div v-if="composerReferenceHover?.visible" ref="composerReferenceTip" class="assistant-inline-reference-tip" :class="{ 'is-image': !!composerReferenceHover.previewUrl, 'is-prose': composerReferenceHover.prose }" role="tooltip"
          :style="{ left: `${composerReferenceHover.x}px`, top: `${composerReferenceHover.y}px` }">
          <template v-if="composerReferenceHover.previewUrl">
            <img class="assistant-inline-reference-preview" :src="composerReferenceHover.previewUrl" alt="" />
            <span v-if="composerReferenceHover.dims" class="assistant-inline-reference-preview-dims">{{ composerReferenceHover.dims }}</span>
          </template>
          <bdi v-else dir="ltr">{{ composerReferenceHover.label }}</bdi>
        </div>
        <div class="assistant-compose-actions" :class="{ 'is-voice-active': voiceActive }">
          <VoiceInputBar
            v-if="voiceActive"
            :state="voice.state.value"
            :mode="voice.mode.value"
            :elapsed-ms="voice.elapsedMs.value"
            :levels="voice.levels.value"
            :interim-text="voice.interimText.value"
            :voice-shortcut="activeVoiceShortcut"
            @confirm="voice.confirm()"
            @cancel="cancelVoiceInput()"
          />
          <template v-else>
          <button type="button" class="icon-button assistant-compose-tool" :data-tooltip="t('添加内容')" :aria-label="t('添加内容')" :disabled="draftLocked" :aria-expanded="popover === 'add'" aria-controls="assistant-add-options" data-assistant-popover @click="togglePopover('add', $event)"><Plus :size="15" :stroke-width="2" /></button>
          <button type="button" class="assistant-compose-model" :data-tooltip="`${assistant.connection?.name ?? t('模型连接')} · ${modelLabel}`" :aria-label="t('选择助手模型')" :aria-expanded="popover === 'model'" aria-controls="assistant-model-options" data-assistant-popover @click="togglePopover('model', $event)"><span>{{ modelLabel }}</span></button>
          <button v-if="assistant.connection?.kind === 'codex-cli'" type="button" class="assistant-compose-reasoning" :data-tooltip="t('推理强度：{0}', [reasoningLabel])" :aria-label="t('选择推理强度')" :disabled="controlsLocked" :aria-expanded="popover === 'reasoning'" aria-controls="assistant-reasoning-options" data-assistant-popover @click="togglePopover('reasoning', $event)"><span>{{ reasoningLabel }}</span></button>
          <button
            v-if="voice.supported.value"
            type="button"
            class="icon-button assistant-compose-tool assistant-voice-trigger"
            :aria-label="t('语音输入')"
            :aria-keyshortcuts="shortcutAriaLabel(activeVoiceShortcut) || undefined"
            :data-tooltip="t('语音输入')"
            :data-tooltip-shortcut="shortcutKeys(activeVoiceShortcut)[0]"
            :disabled="draftLocked"
            @click="startVoiceInput"
          >
            <Mic :size="16" />
          </button>
          <button
            v-if="assistant.busy && !assistant.hasDraft"
            type="button"
            class="icon-button assistant-stop"
            :aria-label="t('停止助手生成')"
            :data-tooltip="assistant.pendingUserInput ? t('停止询问') : t('停止生成')"
            @click="assistant.stop()"
          ><Square :size="12" fill="currentColor" /></button>
          <button
            v-else
            class="assistant-send"
            :class="{ 'assistant-queue-submit': assistant.busy && !assistant.pendingUserInput }"
            :aria-label="assistant.pendingUserInput ? (pendingSlashInvocation?.command.allowWhileBusy ? t('顺便问一下') : t('发送给助手')) : assistant.busy ? (pendingSlashInvocation?.command.allowWhileBusy ? t('顺便问一下') : t('加入待发送队列')) : t('发送给助手')"
            :data-tooltip="assistant.pendingUserInput ? (pendingSlashInvocation?.command.allowWhileBusy ? t('顺便问一下（不打断主任务）') : t('立即发送')) : assistant.busy ? (pendingSlashInvocation?.command.allowWhileBusy ? t('顺便问一下（不打断主任务）') : t('加入队列 (Enter)')) : t('发送')"
            :disabled="assistant.busy ? ((pendingSubmitRequiresModel && (!assistant.connection || !assistant.modelId)) || draftLocked) : ((pendingSubmitRequiresModel && (!assistant.hasDraft || !assistant.connection || !assistant.modelId)) || assistant.loading || assistant.applying)"
          ><ArrowUp :size="17" :stroke-width="2.25" /></button>
          </template>
        </div>
      </form>
      </div>
    </template>
    <div v-if="messageImageHover" class="assistant-inline-reference-tip assistant-message-image-tip is-image" role="tooltip"
      :style="{ left: `${messageImageHover.x}px`, top: `${messageImageHover.y}px` }">
      <img class="assistant-inline-reference-preview" :src="messageImageHover.url" alt="" />
      <span v-if="messageImageHover.dims" class="assistant-inline-reference-preview-dims">{{ messageImageHover.dims }}</span>
    </div>
    <AssistantImageLightbox :image="imageLightbox" @close="closeImageLightbox" />
    <div
      v-if="canResizeSidebar"
      class="assistant-sidebar-resize-handle"
      role="separator"
      :aria-label="t('调整助手侧栏宽度')"
      :data-tooltip="t('拖动调宽，向右拖到底收起')"
      :data-tooltip-shortcut="shortcutKeys(toggleShortcut)[0]"
      data-tooltip-anchor="pointer"
      data-tooltip-delay="700"
      aria-orientation="vertical"
      :aria-valuenow="sidebarAriaValueNow"
      :aria-valuemin="ASSISTANT_SIDEBAR_MIN_WIDTH"
      :aria-valuemax="sidebarWidthLimit()"
      tabindex="0"
      @pointerdown="startSidebarResize"
      @keydown="resizeSidebarWithKeyboard"
      @dblclick="resetSidebarWidth"
    />
  </aside>
  </Transition>
  </Teleport>
</template>

<style scoped>
@layer components {
.assistant-panel { position: relative; --assistant-sidebar-width: clamp(360px, 32vw, 480px); flex: 0 1 var(--assistant-sidebar-width); width: var(--assistant-sidebar-width); min-width: 0; min-height: 0; display: flex; flex-direction: column; border-left: 1px solid var(--line); background: var(--paper); color: var(--text); }
.assistant-panel { transform-origin: top left; }
.assistant-sidebar-resize-handle {
  --resize-rail: color-mix(in srgb, var(--text) 14%, transparent);
  --resize-rail-active: color-mix(in srgb, var(--text) 26%, transparent);
  --resize-pill: color-mix(in srgb, var(--text) 24%, transparent);
  --resize-pill-active: color-mix(in srgb, var(--text) 42%, transparent);
  --resize-pill-ring: color-mix(in srgb, var(--paper) 65%, transparent);
  position: absolute;
  top: 0;
  left: -6px;
  bottom: 0;
  z-index: 11;
  width: 11px;
  cursor: col-resize;
  touch-action: none;
}
.assistant-sidebar-resize-handle:focus { outline: none; }
.assistant-sidebar-resize-handle::before {
  content: '';
  position: absolute;
  top: 10px;
  bottom: 10px;
  left: 50%;
  width: 1px;
  border-radius: 999px;
  transform: translateX(-50%) scaleY(0.96);
  background: linear-gradient(
    to bottom,
    transparent 0%,
    var(--resize-rail) 28px,
    var(--resize-rail) calc(100% - 28px),
    transparent 100%
  );
  opacity: 0;
  pointer-events: none;
  transition:
    opacity var(--motion-quick) var(--ease-standard),
    transform var(--motion-base) var(--ease-spring-smooth),
    width var(--motion-quick) var(--ease-standard);
}
.assistant-sidebar-resize-handle::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 3px;
  height: 32px;
  border-radius: 999px;
  background: var(--resize-pill);
  box-shadow: 0 0 0 1px var(--resize-pill-ring);
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, -50%) scaleY(0.55);
  transition:
    opacity var(--motion-quick) var(--ease-standard),
    transform var(--motion-base) var(--ease-spring-smooth),
    width var(--motion-quick) var(--ease-standard),
    height var(--motion-base) var(--ease-spring-smooth),
    background-color var(--motion-quick) var(--ease-standard);
}
.assistant-sidebar-resize-handle:hover::before,
.assistant-sidebar-resize-handle:focus-visible::before,
.assistant-panel-resizing .assistant-sidebar-resize-handle::before {
  opacity: 1;
  transform: translateX(-50%) scaleY(1);
}
.assistant-sidebar-resize-handle:focus-visible::before,
.assistant-panel-resizing .assistant-sidebar-resize-handle::before {
  --resize-rail: var(--resize-rail-active);
  width: 2px;
}
.assistant-sidebar-resize-handle:hover::after {
  opacity: 1;
  transform: translate(-50%, -50%) scaleY(1);
}
.assistant-sidebar-resize-handle:focus-visible::after,
.assistant-panel-resizing .assistant-sidebar-resize-handle::after {
  width: 4px;
  height: 44px;
  background: var(--resize-pill-active);
  opacity: 1;
  transform: translate(-50%, -50%) scaleY(1);
}
@media (forced-colors: active) {
  .assistant-sidebar-resize-handle:hover::before,
  .assistant-sidebar-resize-handle:focus-visible::before,
  .assistant-panel-resizing .assistant-sidebar-resize-handle::before,
  .assistant-sidebar-resize-handle:hover::after,
  .assistant-sidebar-resize-handle:focus-visible::after,
  .assistant-panel-resizing .assistant-sidebar-resize-handle::after {
    background: Highlight;
  }
}
/* Slide a full-width conversation into view while its margin gives the editor
   the same amount of space back. Messages do not rewrap during the slide. */
.assistant-panel-sidebar.assistant-sidebar-enter-active,
.assistant-panel-sidebar.assistant-sidebar-leave-active {
  transition: margin-right var(--motion-spring) var(--ease-spring-smooth);
}
.assistant-panel-sidebar.assistant-sidebar-leave-active {
  transition-duration: var(--motion-base);
  transition-timing-function: var(--ease-exit);
}
.assistant-panel-sidebar.assistant-sidebar-enter-from,
.assistant-panel-sidebar.assistant-sidebar-leave-to {
  margin-right: calc(-1 * var(--assistant-sidebar-width));
}
.assistant-panel-sidebar.assistant-panel-compact.assistant-sidebar-enter-active,
.assistant-panel-sidebar.assistant-panel-compact.assistant-sidebar-leave-active {
  transition-property: transform;
}
.assistant-panel-sidebar.assistant-panel-compact.assistant-sidebar-enter-from,
.assistant-panel-sidebar.assistant-panel-compact.assistant-sidebar-leave-to {
  margin-right: 0;
  transform: translateX(100%);
}
.assistant-panel-floating.assistant-floating-enter-active,
.assistant-panel-floating.assistant-floating-leave-active {
  transform-origin: bottom right;
  transition: opacity var(--motion-base) var(--ease-standard), transform var(--motion-bouncy) var(--ease-spring);
}
.assistant-panel-floating.assistant-floating-leave-active {
  transition-duration: var(--motion-quick);
  transition-timing-function: var(--ease-exit);
}
.assistant-panel-floating.assistant-floating-enter-from,
.assistant-panel-floating.assistant-floating-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.96);
}
.assistant-panel-floating.assistant-floating-leave-active { pointer-events: none; }
@media (prefers-reduced-motion: reduce) {
  .assistant-panel-floating.assistant-floating-enter-active,
  .assistant-panel-floating.assistant-floating-leave-active,
  .assistant-panel-sidebar.assistant-sidebar-enter-active,
  .assistant-panel-sidebar.assistant-sidebar-leave-active { transition: none; }
}
.assistant-heading { position: relative; display: flex; flex: 0 0 auto; align-items: center; gap: 3px; min-height: 54px; padding: 8px 16px; background: var(--paper); }
.assistant-heading h2 { flex: 1; min-width: 0; font-size: 14px; font-weight: 500; margin: 0; }
.assistant-heading .icon-button { flex: 0 0 30px; width: 30px; height: 30px; border-radius: 6px; color: var(--text-secondary); }
.assistant-title { display: inline-flex; align-items: center; gap: 9px; max-width: 100%; padding: 6px 5px; border-radius: 6px; color: var(--text); font-size: 14px; font-weight: 500; text-align: left; }
.assistant-title span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.assistant-title svg { flex-shrink: 0; color: var(--text-secondary); }
.assistant-title:hover, .assistant-title[aria-expanded='true'] { background: var(--surface); }
.assistant-demo-label { flex: 0 0 auto; padding: 4px 22px 7px; color: var(--muted); font-size: 10px; }
.assistant-error, .assistant-notice { margin: 0; padding: 10px 20px; font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
.assistant-error { color: var(--danger); background: var(--danger-bg); }
.assistant-error-link { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.assistant-error-link:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.assistant-notice { color: var(--text-secondary); background: var(--surface); }
.assistant-popover { box-sizing: border-box; position: absolute; z-index: 5; padding: 4px; border: 1px solid color-mix(in srgb, var(--line) 80%, transparent); border-radius: 12px; background: var(--paper); box-shadow: 0 1px 2px rgb(0 0 0 / 4%), 0 10px 32px -6px rgb(0 0 0 / 14%); font-size: 12px; line-height: 16px; }
.assistant-more-menu { z-index: 10; top: calc(100% - 4px); right: 12px; width: 200px; }
.assistant-more-menu .assistant-menu-item { min-height: 30px; }
.assistant-more-menu .assistant-mode-icon { width: 16px; height: 16px; }
.assistant-more-menu :deep(.assistant-mode-region) { fill: var(--muted); }
.assistant-more-menu .selected :deep(.assistant-mode-region) { fill: var(--text); }
.assistant-more-entry { position: relative; }
.assistant-more-entry[aria-expanded='true'] { background: var(--surface); color: var(--text); }
/* A quiet dot signals running agent tasks without giving the inbox its own header button. */
.assistant-more-dot { position: absolute; top: 5px; right: 4px; width: 7px; height: 7px; border: 1.5px solid var(--paper); border-radius: 50%; background: var(--green, var(--text)); pointer-events: none; }
.assistant-menu-badge-active { color: var(--text); font-variant-numeric: tabular-nums; }
.assistant-model-menu, .assistant-add-menu { z-index: 70; max-height: min(440px, var(--assistant-menu-max-height)); overflow: auto; }
.assistant-model-menu { width: min(288px, 100%); }
.assistant-reasoning-menu { z-index: 70; width: min(264px, 100%); max-height: min(440px, var(--assistant-menu-max-height)); overflow: auto; }
.assistant-add-menu { width: min(272px, 100%); }
/* 命令/技能一行：名称居左、简介居右；技能介绍较长时右缘淡出（不用省略号），完整介绍见悬停提示。 */
.assistant-add-entry { display: flex; flex: 1; align-items: baseline; gap: 8px; min-width: 0; overflow: hidden; white-space: nowrap; }
.assistant-add-entry-fade { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 18px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 18px), transparent); }
.assistant-add-entry > span { flex-shrink: 0; color: var(--text); }
.assistant-add-entry > small { margin-left: auto; color: var(--muted); font-size: 12px; }
.assistant-history-menu { top: calc(100% + 2px); left: 12px; width: min(360px, calc(100% - 24px)); max-height: min(440px, calc(100dvh - 90px)); overflow: auto; }
.assistant-model-menu, .assistant-add-menu, .assistant-history-menu { display: flex; flex-direction: column; overflow: hidden; }
.assistant-model-menu > :not(.assistant-menu-scroll), .assistant-add-menu > :not(.assistant-menu-scroll), .assistant-history-menu > :not(.assistant-menu-scroll) { flex-shrink: 0; }
.assistant-popover-heading { display: flex; align-items: center; gap: 4px; min-height: 26px; padding: 0 4px 2px 8px; color: var(--muted); font-size: 11px; }
.assistant-popover-heading > span { display: inline-flex; align-items: center; gap: 6px; flex: 1; min-width: 0; font-weight: 500; }
.assistant-popover-heading small { color: var(--muted); font-size: 11px; white-space: nowrap; }
.assistant-popover-heading .icon-button { flex: 0 0 22px; width: 22px; height: 22px; min-height: 22px; border-radius: 6px; }
.assistant-popover-heading .icon-button > svg { width: 13px; height: 13px; }
.assistant-menu-item { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 28px; padding: 4px 8px; border-radius: 7px; color: var(--text-secondary); font-size: 12px; line-height: 16px; text-align: left; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-menu-item:hover:not(:disabled), .assistant-menu-item.selected { background: var(--surface); color: var(--text); }
.assistant-menu-item > svg { flex-shrink: 0; width: 14px; height: 14px; color: var(--muted); transition: color var(--motion-quick) var(--ease-standard); }
.assistant-menu-item:hover:not(:disabled) > svg, .assistant-menu-item.selected > svg { color: var(--text-secondary); }
.assistant-model-icon-slot { display: grid; place-items: center; flex: 0 0 18px; }
.assistant-menu-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.assistant-menu-check { color: var(--text) !important; }
.assistant-menu-count { color: var(--muted); font-size: 11px; white-space: nowrap; }
.assistant-menu-badge { flex-shrink: 0; padding: 1px 5px; border-radius: 999px; color: var(--muted); background: var(--surface); font-size: 10px; line-height: 14px; }
.assistant-menu-divider { height: 1px; margin: 4px 4px; background: color-mix(in srgb, var(--line) 70%, transparent); }
.assistant-history-group h3 { margin: 0; padding: 4px 7px 3px; color: var(--muted); font-size: 11px; font-weight: 500; }
.assistant-menu-scroll { flex: 0 1 auto; max-height: 258px; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.assistant-model-menu .assistant-menu-scroll { margin-right: -4px; padding-right: 4px; overflow-x: hidden; }
/* 列表项一律单行省略，从不需要横向滚动；与模型、@ 联想菜单保持一致，避免偶发的横向滚动条。 */
.assistant-add-menu .assistant-menu-scroll { overflow-x: hidden; }
.assistant-menu-empty { display: flex; align-items: center; justify-content: center; gap: 6px; margin: 0; padding: 16px 7px; color: var(--muted); font-size: 12px; }
.assistant-reasoning-heading { display: flex; align-items: center; gap: 4px; margin: 0; padding: 4px 8px 4px; color: var(--muted); font-size: 11px; font-weight: 500; }
.assistant-reasoning-info { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; color: var(--muted); opacity: 0.75; cursor: help; outline: none; transition: opacity var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-reasoning-info:hover, .assistant-reasoning-info:focus-visible { opacity: 1; color: var(--text-secondary); }
.assistant-reasoning-info:focus-visible { box-shadow: 0 0 0 2px var(--focus-ring, color-mix(in srgb, var(--text) 20%, transparent)); }
.assistant-reasoning-option { padding: 4px 8px; }
.assistant-reasoning-label { display: flex; align-items: baseline; flex: 1; min-width: 0; gap: 8px; white-space: nowrap; }
.assistant-reasoning-label > span { flex-shrink: 0; color: var(--text); font-weight: 500; }
.assistant-reasoning-label small { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--muted); font-size: 11px; line-height: 16px; }
.assistant-model-error { margin: 4px 7px; color: var(--danger); font-size: 11px; overflow-wrap: anywhere; }
.assistant-menu-search { display: flex; align-items: center; gap: 7px; margin: 2px 3px 5px; padding: 6px 8px; border: 1px solid color-mix(in srgb, var(--line) 80%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--surface) 60%, var(--paper)); color: var(--muted); transition: border-color var(--motion-quick) var(--ease-standard), background-color var(--motion-quick) var(--ease-standard); }
.assistant-menu-search:focus-within { border-color: var(--control-border); background: var(--paper); }
.assistant-menu-search input { width: 100%; min-width: 0; border: 0; padding: 0; background: transparent; color: var(--text); font-size: 12px; outline: none; box-shadow: none; }
.assistant-menu-search svg { flex-shrink: 0; width: 14px; height: 14px; }
.assistant-model-search-reveal { display: grid; grid-template-rows: 0fr; transition: grid-template-rows var(--motion-base) var(--ease-standard); }
.assistant-model-search-reveal.expanded { grid-template-rows: 1fr; }
.assistant-model-search-reveal > div { min-height: 0; overflow: hidden; }
.assistant-model-menu .assistant-menu-search { margin: 3px 3px 6px; }
.assistant-model-menu .assistant-menu-search input { outline: none; box-shadow: none; }
.assistant-manual-model { display: flex; align-items: center; gap: 5px; padding: 4px 7px 6px; font-size: 12px; }
.assistant-manual-model input { flex: 1; width: 100%; min-width: 0; padding: 6px; border: 1px solid var(--line); border-radius: 5px; background: var(--paper); color: var(--text); }
.assistant-manual-model input:focus { outline: none; border-color: var(--focus-ring); }
.assistant-session-option small { flex-shrink: 0; color: var(--muted); font-size: 11px; }
.assistant-session-option small.is-running { color: var(--green, var(--text)); font-weight: 500; }
.assistant-session-running-icon { color: var(--green, var(--text-secondary)); }
.assistant-title-running-dot { flex-shrink: 0; width: 6px; height: 6px; border-radius: 50%; background: var(--green, var(--text)); }
.assistant-history-group + .assistant-history-group { margin-top: 3px; }
.assistant-contexts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; max-height: 122px; overflow: auto; margin: -6px -6px 0 0; padding: 6px 6px 10px 0; }
.assistant-text-action { display: inline-flex; align-items: center; gap: 5px; border: 0; padding: 5px 0; color: var(--text-secondary); background: transparent; font-size: 12px; }
.assistant-text-action:hover { color: var(--text); }
.assistant-context { display: inline-flex; align-items: center; gap: 5px; max-width: min(240px, 100%); height: 26px; padding: 0 6px 0 8px; border: 1px solid var(--assistant-composer-line); border-radius: 8px; color: var(--text-secondary); background: color-mix(in srgb, var(--surface) 60%, var(--paper)); font-size: 12px; line-height: 1; animation: assistant-chip-in var(--motion-base) var(--ease-spring-smooth, var(--ease-standard)) both; transition: border-color var(--motion-quick) var(--ease-standard), background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
@keyframes assistant-chip-in { from { opacity: 0; transform: scale(0.92); } }
.assistant-context > svg:first-child { color: var(--muted); }
.assistant-context > svg:last-child:not(:first-child), .assistant-selection .icon-button { opacity: 0.55; transition: opacity var(--motion-quick) var(--ease-standard); }
.assistant-context:hover > svg:last-child, .assistant-selection:hover .icon-button { opacity: 1; }
.assistant-context:hover:not(:disabled) { border-color: var(--line); background: var(--surface); color: var(--text); }
.assistant-attachment-chip { position: relative; max-width: min(160px, 100%); padding: 0 9px 0 8px; }
.assistant-attachment-chip.is-clickable { cursor: pointer; }
.assistant-attachment-chip .icon-button { position: absolute; top: -6px; right: -6px; z-index: 2; display: grid; place-items: center; width: 17px; height: 17px; min-width: 0; min-height: 0; padding: 0; border: 1px solid var(--line); border-radius: 50%; background: var(--paper); color: var(--text-secondary); box-shadow: 0 1px 3px rgb(0 0 0 / 12%); opacity: 0; pointer-events: none; transform: scale(0.85); transition: opacity var(--motion-quick) var(--ease-standard), transform var(--motion-quick) var(--ease-standard), background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-attachment-chip:is(:hover, :focus-within) .icon-button { opacity: 1; pointer-events: auto; transform: scale(1); }
.assistant-attachment-chip .icon-button:hover:not(:disabled) { background: var(--surface); color: var(--text); }
@media (hover: none) { .assistant-attachment-chip .icon-button { opacity: 1; pointer-events: auto; transform: scale(1); } }
.assistant-context-thumb { width: 16px; height: 16px; border-radius: 3px; object-fit: cover; flex-shrink: 0; border: 1px solid color-mix(in srgb, var(--text) 14%, transparent); }
.assistant-selection { position: relative; padding-left: 12px; }
.assistant-selection::before { content: ''; position: absolute; left: 5px; top: 6px; bottom: 6px; width: 2px; border-radius: 1px; background: color-mix(in srgb, var(--green, var(--text)) 70%, transparent); }
.assistant-selection > svg:first-child { display: none; }
.assistant-context span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.assistant-context svg { flex-shrink: 0; }
.assistant-selection .icon-button { flex-shrink: 0; width: 16px; height: 16px; min-width: 0; padding: 0; border-radius: 4px; color: inherit; }
.assistant-sent-selection span, .assistant-sent-file span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.assistant-sent-file-thumb { width: 14px; height: 14px; border-radius: 3px; object-fit: cover; flex-shrink: 0; border: 1px solid color-mix(in srgb, var(--text) 14%, transparent); }
.assistant-transcript { position: relative; flex: 1; min-height: 0; display: flex; }
.assistant-messages { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: auto; overscroll-behavior: contain; padding: 12px 26px 18px;
  /* Content dissolves under the header and above the composer instead of being cut by a hard edge. */
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 14px, #000 calc(100% - 10px), transparent 100%);
  mask-image: linear-gradient(to bottom, transparent 0, #000 14px, #000 calc(100% - 10px), transparent 100%); }
.assistant-empty { margin: auto; padding: 30px 12px; color: var(--muted); font-size: 13px; text-align: center; }
.assistant-welcome { flex-shrink: 0; margin-top: auto; padding: 30px 0 0; }
.assistant-welcome-mark { display: grid; place-items: center; width: 48px; height: 48px; padding: 0; margin-bottom: 16px; border: 0; border-radius: 50%; background: transparent; box-shadow: none; cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
.assistant-welcome-mark:focus-visible { outline: 2px solid var(--green); outline-offset: 4px; }
.assistant-welcome-butterfly { width: 36px; height: 36px; }
.assistant-welcome-body { display: grid; }
.assistant-welcome h3 { margin: 0 0 14px; font-size: 19px; line-height: 1.5; font-weight: 600; }
.assistant-starters { display: grid; gap: 2px; margin-left: -10px; }
.assistant-starters > button { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 38px; padding: 7px 10px; border-radius: 10px; color: var(--text-secondary); text-align: left; font-size: 14px; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard), transform var(--motion-quick) var(--ease-standard); }
.assistant-starters > button svg { flex-shrink: 0; color: var(--muted); transition: color var(--motion-quick) var(--ease-standard); }
.assistant-starters > button:hover:not(:disabled) svg { color: var(--text); }
.assistant-starters > button:active:not(:disabled) { transform: scale(0.985); }
.assistant-starters > button:disabled { opacity: 0.5; }
.assistant-starters > button:hover:not(:disabled) { background: var(--surface); color: var(--text); }
.assistant-welcome-swap-enter-active { transition: opacity var(--motion-base) var(--ease-standard), transform var(--motion-base) var(--ease-spring-smooth, var(--ease-standard)); }
.assistant-welcome-swap-leave-active { transition: opacity var(--motion-quick) var(--ease-exit), transform var(--motion-quick) var(--ease-exit); }
.assistant-welcome-swap-enter-from { opacity: 0; transform: translateY(6px); }
.assistant-welcome-swap-leave-to { opacity: 0; transform: translateY(-4px); }
@media (prefers-reduced-motion: reduce) { .assistant-welcome-swap-enter-active, .assistant-welcome-swap-leave-active { transition: none; } .assistant-context { animation: none; } .assistant-attachment-chip .icon-button { transition: none; } }
.assistant-conversation-meta { flex: 0 0 auto; padding: 4px 0 18px; color: var(--muted); font-size: 11px; text-align: center; }
.assistant-message { flex-shrink: 0; width: 100%; padding: 10px 0 4px; }
.assistant-message-user { display: flex; flex-direction: column; align-items: flex-end; color: var(--text-secondary); }
.assistant-message-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; line-height: 1.75; }
.assistant-message-user .assistant-message-text { max-width: 88%; padding: 10px 16px; border-radius: 22px; background: var(--surface); color: var(--text); }
.assistant-message-assistant { padding-top: 24px; }
.assistant-answer { min-width: 0; font-size: 14px; line-height: 1.75; overflow-wrap: anywhere; }
/* Answers fill the message column; the document reading measure and block rail would center and indent them. */
.assistant-answer :deep(.milkdown-host) { max-width: none; margin: 0; }
.assistant-answer :deep(.tano-prose) { --tano-block-padding-inline: 0px; }
.assistant-answer :deep(.ProseMirror) { padding: 0; min-height: 0; font-size: 14px; line-height: 1.75; }
.assistant-answer :deep(.frontmatter-panel) { display: none; }
.assistant-answer :deep(h1), .assistant-answer :deep(h2), .assistant-answer :deep(h3) { font-size: 16px; line-height: 1.5; margin: 12px 0 6px; }
.assistant-answer :deep(pre) { max-width: 100%; overflow: auto; font-size: 11px; }
.assistant-answer :deep(p) { margin: 6px 0; }
.assistant-answer :deep(ul), .assistant-answer :deep(ol) { padding-left: 23px; }
.assistant-answer :deep(li) { margin: 5px 0; }
.assistant-message-error { display: flex; align-items: flex-start; gap: 7px; margin: 10px 0 0; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; color: var(--danger); }
.assistant-message-error > svg { flex-shrink: 0; margin-top: 2px; }
.assistant-citations { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
.assistant-citations button, .assistant-sent-file { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-height: 26px; padding: 4px 10px 4px 8px; border: 0; border-radius: 9px; background: var(--surface); color: var(--text-secondary); font-size: 12px; line-height: 18px; text-align: left; overflow-wrap: anywhere; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-citations button:hover { background: var(--hover); color: var(--text); }
.assistant-citations svg { flex-shrink: 0; color: var(--muted); }
.assistant-attachments { justify-content: flex-end; max-width: 88%; margin: 0 0 8px; }
.assistant-attachments .assistant-sent-file { max-width: min(160px, 100%); }
.assistant-rules { display: block; margin-top: 9px; color: var(--muted); font-size: 11px; overflow-wrap: anywhere; }
.assistant-tool-errors { margin: 10px 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
.assistant-tool-errors summary { width: fit-content; cursor: pointer; transition: color var(--motion-quick) var(--ease-standard); }
.assistant-tool-errors summary:hover { color: var(--text-secondary); }
.assistant-tool-errors p { overflow-wrap: anywhere; }
.assistant-proposal-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }
.assistant-proposal-actions button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 30px; padding: 5px 8px; font-size: 11px; line-height: 16px; }
.assistant-proposal-actions .icon-button { padding: 0; }
.assistant-message-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; margin: 10px 0 0 -6px; color: var(--muted); transition: opacity var(--motion-base) var(--ease-standard); }
.assistant-message-actions .icon-button { width: 28px; height: 28px; border-radius: 8px; color: var(--muted); transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-message-actions .icon-button:hover:not(:disabled) { background: var(--surface); color: var(--text); }
/* Only the latest answer keeps its toolbar visible; earlier ones reveal it on hover or focus. */
@media (hover: hover) {
  .assistant-message-assistant:not(:last-of-type) .assistant-message-actions { opacity: 0; }
  .assistant-message-assistant:not(:last-of-type):is(:hover, :focus-within) .assistant-message-actions { opacity: 1; }
}
.assistant-message-stats { flex: 1 1 240px; min-width: 0; display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 2px 12px; margin-left: auto; font-size: 11px; line-height: 18px; font-variant-numeric: tabular-nums; opacity: 0; transition: opacity 120ms ease; }
.assistant-stat-group { display: inline-flex; align-items: baseline; gap: 4px; white-space: nowrap; }
.assistant-message-assistant:hover .assistant-message-stats,
.assistant-message-assistant:has(:focus-visible) .assistant-message-stats { opacity: 1; }
@media (hover: none) { .assistant-message-stats { opacity: 1; } }
.assistant-jump-latest { position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%); display: grid; place-items: center; width: 32px; height: 32px; border: 1px solid color-mix(in srgb, var(--line) 80%, transparent); border-radius: 50%; background: var(--paper); color: var(--text-secondary); box-shadow: 0 1px 2px rgb(0 0 0 / 4%), 0 6px 16px -4px rgb(0 0 0 / 12%); transition: color var(--motion-quick) var(--ease-standard), box-shadow var(--motion-quick) var(--ease-standard); }
.assistant-jump-latest:hover { color: var(--text); background: var(--paper); box-shadow: 0 1px 2px rgb(0 0 0 / 5%), 0 8px 20px -4px rgb(0 0 0 / 16%); }
.assistant-composer-area { --assistant-dock-radius: calc(var(--radius-card, 10px) + 12px); position: relative; flex: 0 0 auto; min-width: 0; margin: 4px 18px 18px; }
.assistant-composer-area .assistant-popover { transform-origin: bottom left; animation: assistant-popover-in var(--motion-base) var(--ease-spring-smooth, var(--ease-standard)) both; transition: translate var(--motion-quick) var(--ease-exit), scale var(--motion-quick) var(--ease-exit); }
.assistant-composer-area .assistant-mention-menu { transform-origin: bottom center; }
.assistant-composer-area .assistant-popover[data-surface-leaving] { translate: 0 4px; scale: 0.98; }
@keyframes assistant-popover-in { from { translate: 0 6px; scale: 0.97; } }
@media (prefers-reduced-motion: reduce) { .assistant-composer-area .assistant-popover { animation: none; transition: none; } }
.assistant-composer-area-question { display: flex; flex-direction: column; flex-shrink: 1; min-height: 0; max-height: min(70%, 540px); }
.assistant-composer-area-question > :deep(.assistant-question-card) { flex: 0 1 auto; min-height: 0; margin-bottom: 6px; }
/* --assistant-composer-bleed：输入区向左探出、再用等量内边距抵回，文字位置不变，行首引用的悬停底色不会被裁掉。 */
.assistant-composer { flex-shrink: 0; --assistant-composer-padding-inline: 16px; --assistant-composer-bleed: 6px; --assistant-composer-muted: color-mix(in srgb, var(--text-secondary) 80%, var(--paper)); --assistant-composer-placeholder: color-mix(in srgb, var(--muted) 85%, var(--paper)); --assistant-composer-line: color-mix(in srgb, var(--line) 70%, var(--paper)); position: relative; margin: 0; padding: 13px var(--assistant-composer-padding-inline) 9px; border: 1px solid var(--assistant-composer-line); border-radius: var(--assistant-dock-radius); background: var(--paper); box-shadow: 0 2px 6px -2px rgb(0 0 0 / 6%); transition: border-color var(--motion-base) var(--ease-standard), box-shadow var(--motion-base) var(--ease-standard); }
.assistant-composer:focus-within { border-color: color-mix(in srgb, var(--line) 100%, var(--paper)); box-shadow: 0 4px 14px -6px rgb(0 0 0 / 10%); }
.assistant-composer.is-drop-target { border-color: var(--syntax-blue); background: color-mix(in srgb, var(--syntax-blue) 4%, var(--paper)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--syntax-blue) 16%, transparent); }
.assistant-composer.is-voice-active { border-color: color-mix(in srgb, var(--line) 100%, var(--paper)); box-shadow: 0 4px 14px -6px rgb(0 0 0 / 10%); }
:global(:root[data-theme='dark'] .assistant-composer) { --assistant-composer-placeholder: var(--assistant-composer-muted); }
.assistant-contexts-reveal > div { display: flow-root; }
/* Clip only while tweening (set by the tween); the input extends into the inline padding. */
.assistant-textarea-reveal { position: relative; margin-inline: calc(-1 * var(--assistant-composer-bleed)) calc(-1 * var(--assistant-composer-padding-inline)); }
.assistant-composer-placeholder { position: absolute; inset: 0 var(--assistant-composer-padding-inline) auto var(--assistant-composer-bleed); overflow: hidden; color: var(--assistant-composer-placeholder); font-size: 14px; line-height: 24px; white-space: nowrap; text-overflow: ellipsis; pointer-events: none; user-select: none; }
.assistant-placeholder-swap-enter-active { transition: opacity var(--motion-base) var(--ease-standard), transform var(--motion-base) var(--ease-standard); }
.assistant-placeholder-swap-leave-active { transition: opacity var(--motion-quick) var(--ease-standard), transform var(--motion-quick) var(--ease-standard); }
.assistant-placeholder-swap-enter-from { opacity: 0; transform: translateY(4px); }
.assistant-placeholder-swap-leave-to { opacity: 0; transform: translateY(-3px); }
.assistant-composer-input {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-height: 24px;
  max-height: 168px;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0;
  padding-inline: var(--assistant-composer-bleed) var(--assistant-composer-padding-inline);
  color: var(--text);
  caret-color: var(--text);
  font: inherit;
  font-size: 14px;
  line-height: 24px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  outline: none;
  cursor: text;
}
.assistant-composer-input ::selection { background: color-mix(in srgb, var(--syntax-blue) 24%, transparent); }
/* 正文内联引用：真实占位的不可编辑元素，图标 + 名称；两侧只留很窄的内边距，字距与正文一致。输入框与已发送消息共用同一套视觉样式。 */
.assistant-composer-input :deep(.assistant-inline-reference),
.assistant-message-text .assistant-inline-reference {
  margin-inline: 1px;
  /* 内联元素的背景高度取自字体上下伸部（Inter 上伸远大于下伸），对称内边距会让悬停底色比图标偏高约 1.3px；
     上 0、下 0.18em 把底色中心压回基线上方 0.3em，与图标/缩略图中心重合（实测偏差 <0.1px）。 */
  padding: 0 3px 0.18em;
  border-radius: 4px;
  color: var(--syntax-blue);
  cursor: default;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
  transition: background-color var(--motion-quick) var(--ease-standard);
}
/* 文件引用与斜杠命令共用同一种悬停反馈：淡灰底（不再用蓝色底）。 */
.assistant-composer-input :deep(.assistant-inline-reference.is-hovered) { background: color-mix(in srgb, var(--text) 8%, transparent); }
.assistant-composer-input :deep(.assistant-inline-reference[data-has-preview='true']) { cursor: pointer; }
.assistant-message-text .assistant-inline-reference.is-clickable { cursor: pointer; }
.assistant-message-text .assistant-inline-reference.is-clickable:hover { background: color-mix(in srgb, var(--text) 8%, transparent); }
.assistant-message-text .assistant-inline-reference.is-clickable:focus-visible { outline: 2px solid var(--focus-ring, var(--syntax-blue)); outline-offset: 1px; }
/* 图标/缩略图的视觉中心落在基线上方 0.3em：介于小写字母 x 高中心与大写/中文字面中心之间（Inter 14px 实测 x 高 7、大写 10、中文字面中心约 4.5）。
   vertical-align = 0.3em - 自身高度/2；13px 图标、16px 缩略图各自换算。 */
.assistant-composer-input :deep(.assistant-inline-reference > svg),
.assistant-message-text .assistant-inline-reference > svg { margin-inline-end: 4px; vertical-align: calc(0.3em - 6.5px); }
.assistant-composer-input :deep(.assistant-inline-reference-thumb),
.assistant-message-text .assistant-inline-reference-thumb { display: inline-block; width: 16px; height: 16px; margin-inline-end: 4px; vertical-align: calc(0.3em - 8px); border-radius: 3px; object-fit: cover; }
/* 路径过长时省略左侧、保留文件名：外层 rtl 让省略号落在左边，内层 bdi 保持路径按从左到右排列。 */
.assistant-inline-reference-tip { position: absolute; z-index: 5; max-width: 100%; box-sizing: border-box; padding: 5px 10px; border: 1px solid var(--assistant-composer-line); border-radius: 8px; background: var(--paper); box-shadow: 0 4px 14px -6px rgb(0 0 0 / 16%); color: var(--text-secondary); font-size: 12px; line-height: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; direction: rtl; text-align: left; pointer-events: none; translate: -50% calc(-100% - 8px); animation: assistant-chip-in var(--motion-base) var(--ease-spring-smooth, var(--ease-standard)) both; }
/* 斜杠命令：平时只是图标 + 正文色名称，与蓝色的文件引用区分开；悬停才出现淡灰底与说明浮层（说明是一句话，按从左到右排、可换行）。 */
.assistant-composer-input :deep(.assistant-inline-command) { color: var(--text); }
.assistant-composer-input :deep(.assistant-inline-command > svg) { color: var(--text-secondary); }
.assistant-inline-reference-tip.is-prose { direction: ltr; white-space: normal; max-width: min(100%, 280px); width: max-content; }
.assistant-inline-reference-tip.is-image { z-index: 60; padding: 6px; border-radius: 10px; direction: ltr; white-space: normal; overflow: visible; max-width: 244px; }
.assistant-message-image-tip { z-index: 80; }
.assistant-inline-reference-preview { display: block; max-width: 230px; max-height: 156px; border-radius: 6px; object-fit: contain; background: var(--surface); }
.assistant-inline-reference-preview-dims { position: absolute; top: 9px; right: 11px; color: #fff; opacity: 0.45; mix-blend-mode: difference; font-size: 10px; line-height: 14px; font-variant-numeric: tabular-nums; white-space: nowrap; }
@media (prefers-reduced-motion: reduce) { .assistant-composer-input :deep(.assistant-inline-reference), .assistant-message-text .assistant-inline-reference, .assistant-inline-reference-tip { transition: none; animation: none; } }
.assistant-workflow-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 8px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); font-size: 12px; line-height: 1.3; }
.assistant-workflow-bar.is-plan { border-color: color-mix(in srgb, var(--accent, #2563eb) 32%, var(--line)); background: color-mix(in srgb, var(--accent, #2563eb) 8%, var(--paper)); }
.assistant-workflow-bar.is-grill-me { border-color: color-mix(in srgb, var(--warning, #b97a16) 35%, var(--line)); background: color-mix(in srgb, var(--warning, #b97a16) 9%, var(--paper)); }
.assistant-workflow-bar.is-goal { border-color: color-mix(in srgb, var(--success, #16a34a) 32%, var(--line)); background: color-mix(in srgb, var(--success, #16a34a) 8%, var(--paper)); }
.assistant-workflow-badge { display: inline-flex; align-items: center; gap: 6px; min-width: 0; color: var(--text); }
.assistant-workflow-badge strong { font-size: 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.assistant-workflow-actions { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
.assistant-workflow-cta { height: 22px; padding: 0 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--paper); color: var(--text); font-size: 11px; font-weight: 500; line-height: 1; white-space: nowrap; transition: background-color var(--motion-quick) var(--ease-standard), border-color var(--motion-quick) var(--ease-standard); }
.assistant-workflow-cta:hover:not(:disabled) { border-color: var(--accent, var(--line)); background: var(--surface); }
.assistant-workflow-cta:disabled { opacity: 0.5; }
.assistant-workflow-exit { width: 20px; height: 20px; min-height: 20px; padding: 0; border-radius: 5px; color: var(--text-secondary); }
.assistant-btw-card { margin: 0 0 8px; border: 1px solid color-mix(in srgb, var(--accent, #2563eb) 28%, var(--line)); border-radius: 12px; background: color-mix(in srgb, var(--accent, #2563eb) 4%, var(--paper)); overflow: hidden; }
.assistant-btw-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px 6px 10px; border-bottom: 1px solid var(--line); background: color-mix(in srgb, var(--surface) 60%, transparent); }
.assistant-btw-title { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--text); }
.assistant-btw-title strong { font-weight: 500; white-space: nowrap; }
.assistant-btw-title small { color: var(--muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.assistant-btw-actions { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; }
.assistant-btw-actions .icon-button { width: 22px; height: 22px; min-height: 22px; padding: 0; border-radius: 5px; color: var(--text-secondary); }
.assistant-btw-body { max-height: 220px; overflow-y: auto; padding: 8px 10px; display: grid; gap: 6px; }
.assistant-btw-question { margin: 0; font-size: 12px; font-weight: 500; color: var(--text-secondary); line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
.assistant-btw-answer { font-size: 13px; }
.assistant-btw-status { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 12px; color: var(--muted); }
.assistant-compose-actions { display: flex; align-items: center; gap: 2px; min-height: 32px; margin: 10px -6px 0 -4px; }
.assistant-compose-actions.is-voice-active { margin-left: -6px; }
.assistant-compose-tool { flex: 0 0 26px; width: 26px; height: 26px; min-height: 26px; padding: 0; border-radius: 50%; color: var(--text-secondary); transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-compose-tool svg { transition: transform var(--motion-base) var(--ease-spring-smooth, var(--ease-standard)); }
.assistant-compose-tool[aria-expanded='true'] svg { transform: rotate(45deg); }
.assistant-compose-tool:hover:not(:disabled), .assistant-compose-tool[aria-expanded='true'] { background: var(--surface); color: var(--text); }
.assistant-mention-menu { z-index: 75; left: -1px; right: -1px; bottom: calc(100% + 6px); display: flex; flex-direction: column; overflow: hidden; max-height: min(320px, var(--assistant-menu-max-height)); padding: 4px; border-radius: 12px; }
.assistant-mention-menu .assistant-menu-scroll { max-height: none; margin-right: -4px; padding-right: 4px; overflow-x: hidden; }
.assistant-mention-option { display: flex; align-items: center; gap: 8px; width: 100%; height: 26px; padding: 0 10px; border-radius: 6px; color: var(--muted); font-size: 12px; line-height: 26px; text-align: left; white-space: nowrap; transition: background-color var(--motion-quick) var(--ease-standard); }
.assistant-mention-option.selected { background: var(--surface); }
.assistant-mention-option > svg { flex-shrink: 0; width: 14px; height: 14px; color: var(--text-secondary); }
.assistant-mention-option > strong em { margin-left: 4px; color: var(--muted); font-style: normal; font-weight: 400; }
.assistant-mention-option > strong { flex-shrink: 0; max-width: 50%; overflow: hidden; text-overflow: ellipsis; color: var(--text); font-size: 12.5px; font-weight: 500; }
.assistant-mention-option > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: color-mix(in srgb, var(--muted) 90%, var(--paper)); }
.assistant-mention-option > .assistant-menu-check { margin-left: auto; }
.assistant-compose-model { display: inline-flex; align-items: center; min-width: 0; max-width: 52%; height: 26px; padding: 0 8px; border-radius: 999px; color: var(--text-secondary); font-size: 12px; font-weight: 500; line-height: 1; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-compose-model span { min-width: 0; line-height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.assistant-compose-model:hover, .assistant-compose-model[aria-expanded='true'] { background: var(--surface); color: var(--text); }
.assistant-compose-reasoning { display: inline-flex; align-items: center; flex-shrink: 0; height: 26px; padding: 0 7px; border-radius: 999px; color: var(--muted); font-size: 12px; line-height: 1; white-space: nowrap; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-compose-reasoning:hover:not(:disabled), .assistant-compose-reasoning[aria-expanded='true'] { background: var(--surface); color: var(--text); }
.assistant-voice-trigger { margin-left: auto; }
.assistant-send, .assistant-stop { display: grid; place-items: center; flex: 0 0 32px; width: 32px; height: 32px; min-height: 32px; padding: 0; margin-left: auto; border: 0; border-radius: 50%; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard), transform var(--motion-quick) var(--ease-spring-smooth, var(--ease-standard)); }
.assistant-voice-trigger + :is(.assistant-send, .assistant-stop) { margin-left: 6px; }
.assistant-send:active:not(:disabled), .assistant-stop:active { transform: scale(0.9); }
.assistant-stop { background: var(--text); color: var(--paper); }
.assistant-stop:hover { background: var(--text-secondary); color: var(--paper); }
.assistant-send { background: var(--text); color: var(--paper); }
.assistant-send:hover:not(:disabled) { background: var(--text-secondary); }
.assistant-send:disabled { background: color-mix(in srgb, var(--text) 14%, var(--paper)); color: var(--paper); opacity: 1; }
.assistant-progress { display: flex; flex-shrink: 0; align-items: flex-start; gap: 16px; margin: 12px 0 6px; color: var(--muted); font-size: 11px; line-height: 18px; }
.assistant-progress-status { display: flex; align-items: flex-start; gap: 5px; min-width: 0; max-width: 50%; overflow-wrap: anywhere; }
.assistant-progress-status svg { flex-shrink: 0; margin-top: 2px; }
.assistant-recovery-actions { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0 4px -8px; }
.assistant-recovery-actions .assistant-text-action { padding: 4px 8px; border-radius: 8px; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-recovery-actions .assistant-text-action:hover:not(:disabled) { background: var(--surface); }
.assistant-history { flex: 1; overflow: auto; padding: 20px; }
.assistant-history-row { display: flex; gap: 6px; align-items: center; border-bottom: 1px solid var(--line); }
.assistant-history-row > button:first-child { flex: 1; min-width: 0; padding: 12px 0; display: grid; gap: 4px; color: var(--text); border: 0; background: transparent; text-align: left; overflow-wrap: anywhere; }
.assistant-history-row small { font-size: 11px; color: var(--muted); }
.assistant-history-row strong { font-size: 13px; font-weight: 500; }
.assistant-delete-confirm, .assistant-export { border-top: 1px solid var(--line); padding: 16px 20px; font-size: 12px; }
.assistant-export { display: flex; flex-wrap: wrap; gap: 8px; }
.assistant-export label { flex-basis: 100%; }
.assistant-export input { width: 100%; min-width: 0; margin-top: 6px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; color: var(--text); background: var(--paper); }
@media (max-width: 1100px) { .assistant-panel { --assistant-sidebar-width: 360px; } }
@media (max-width: 700px) { .assistant-panel:not(.assistant-panel-window) { position: absolute; inset: 0; z-index: 45; width: 100%; border-left: 0; } .assistant-sidebar-resize-handle { display: none; } .assistant-composer-area { margin: 4px 14px 14px; } .assistant-messages { padding-left: 22px; padding-right: 22px; } }
.assistant-panel-window { position: relative; inset: auto; z-index: auto; flex: 1; width: 100%; height: 100%; border-left: 0; }
.assistant-panel-floating { position: fixed; inset: auto 24px 24px auto; z-index: 50; flex: none; width: min(460px, calc(100vw - 32px)); height: min(520px, calc(100dvh - 80px)); border: 1px solid var(--line); border-radius: 24px; box-shadow: var(--surface-popover-shadow, 0 4px 8px rgb(0 0 0 / 3%), 0 12px 32px rgb(0 0 0 / 8%)); overflow: hidden; }
.assistant-panel-floating .assistant-heading { min-height: 48px; padding: 8px 12px; cursor: move; touch-action: none; user-select: none; }
.assistant-panel-floating .assistant-title { font-size: 13px; }
.assistant-panel-floating .assistant-demo-label { padding: 0 24px 6px; }
.assistant-panel-floating .assistant-messages { padding: 12px 24px 16px; }
.assistant-panel-floating .assistant-welcome { padding-top: 24px; }
.assistant-panel-floating .assistant-welcome h3 { margin-bottom: 12px; font-size: 17px; }
.assistant-panel-floating .assistant-starters > button { min-height: 35px; gap: 10px; font-size: 13px; }
.assistant-panel-floating .assistant-conversation-meta { padding-bottom: 12px; }
.assistant-panel-floating .assistant-message-user .assistant-message-text { padding: 8px 14px; border-radius: 18px; }
.assistant-panel-floating .assistant-composer-area { --assistant-dock-radius: calc(var(--radius-card, 10px) + 10px); margin: 0 14px 14px; }
.assistant-panel-floating .assistant-composer-area-question { max-height: min(74%, 400px); }
.assistant-panel-floating .assistant-composer { padding-bottom: 8px; }
.assistant-panel-floating .assistant-composer-input { min-height: 24px; }
.assistant-panel-floating .assistant-compose-actions { margin-top: 8px; }
.assistant-panel-floating .assistant-context { height: 24px; }
.assistant-panel-fullscreen { position: relative; inset: auto; z-index: auto; flex: 1; width: 100%; height: 100%; border-left: 0; background: transparent; }
.assistant-panel-fullscreen .assistant-heading { background: transparent; }
/* Standalone window: one row shared with the native window controls (138px, see DesktopWindow). */
.assistant-heading.assistant-heading-windowed { height: var(--desktop-titlebar-height, 44px); min-height: 0; padding: 0 142px 0 10px; cursor: grab; user-select: none; }
.assistant-heading.assistant-heading-windowed:active { cursor: grabbing; }
.assistant-heading-windowed .assistant-popover { cursor: default; }
.assistant-heading-windowed .assistant-title { font-size: 13px; }
.assistant-heading-windowed .assistant-more-menu { right: 138px; }
/* macOS: traffic lights sit on the left (~70px incl. inset), nothing on the right. */
.assistant-heading.assistant-heading-macos { padding: 0 10px 0 80px; }
.assistant-heading-macos .assistant-more-menu { right: 6px; }
.assistant-panel-fullscreen .assistant-messages { scrollbar-gutter: stable both-edges; }
.assistant-panel-fullscreen .assistant-messages > :not(.tano-scrollbars) { width: 100%; max-width: 768px; margin-inline: auto; }
.assistant-panel-fullscreen .assistant-composer-area { width: calc(100% - 36px); max-width: 768px; margin: 4px auto 18px; }
.assistant-panel-fullscreen .assistant-welcome { padding-bottom: 24px; }
@media (max-width: 700px) { .assistant-panel-floating { right: 16px; bottom: 16px; } .assistant-panel-fullscreen .assistant-composer-area { width: calc(100% - 28px); margin-bottom: 14px; } }
}
</style>
