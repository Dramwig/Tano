<script setup lang="ts">
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { computed, getCurrentInstance, inject, ref, toRefs, watch } from 'vue';
import type { Pinia } from 'pinia';
import { AlertTriangle, ArrowUpRight, Eye, ListTodo, WrapText } from 'lucide-vue-next';
import { defaultSelectionContext } from '@tano.page/editor/selection-context';
import type { EditorExtension } from '@tano.page/editor/extension';
import { safeRemoteImage, type WorkspacePane } from '@tano.page/protocol';
import { resolveEditorInputRulesRegistry } from '../editor/input-rules';
import { t } from '@tano.page/workbench/i18n';
import type { OpenDocument } from '@tano.page/workspace/stores/workspace-types';
import { shortcutAriaLabel, shortcutKeys } from '@tano.page/workbench/shortcuts';
import { createEditorPluginAdapters } from '@tano.page/workspace/documents/editor-plugin-adapters';
import {
  CalloutIconPicker,
  CodeEditor,
  EditorTools,
  MarkdownEditor,
  SourceEditor,
} from '../editor/async-components';
import { DocumentComments } from '../editor/async-components';
import {
  workbenchDocumentsKey,
  workbenchModalsKey,
  workbenchPrefsKey,
  workbenchShellKey,
} from '@tano.page/workbench/shell/workbench-context';
import ButtonVisibilityGroup from '@tano.page/workbench/shell/components/toolbar/ButtonVisibilityGroup.vue';
import LayoutDocumentChrome from './toolbar/LayoutDocumentChrome.vue';
import PageSearch from '@tano.page/workbench/shell/components/PageSearch.vue';
import { useOptionalRegion } from '@tano.page/workbench/protocol-registry';
const PluginDocumentSlot = useOptionalRegion('plugin-document-slot');
import DocumentScrollbar from '@tano.page/workspace/documents/components/DocumentScrollbar.vue';
import DocumentStarter from './DocumentStarter.vue';
import DocumentConflictMerge from './review/DocumentConflictMerge.vue';
import DocumentSuggestions from './review/DocumentSuggestions.vue';
import DocumentTitle from './DocumentTitle.vue';
const DataTableBlock = useOptionalRegion('data-table-block');
import { createHostBlocks } from '@tano.page/workspace/documents/host-blocks';
import MarkdownRevealToggle from './menus/MarkdownRevealToggle.vue';
import SourceCodeIcon from './menus/SourceCodeIcon.vue';

const props = defineProps<{
  pane: WorkspacePane;
  active: OpenDocument;
  isAuxiliaryWindow: boolean;
}>();

const isCodeDocument = computed(() => props.active.format === 'code');
const codeWordWrap = ref(false);
const inlineConflictMerge = ref(true);
const applyingConflict = ref(false);
watch(
  () => props.active.id,
  () => {
    inlineConflictMerge.value = true;
    applyingConflict.value = false;
  },
);
async function applyConflictMerge(mergedContent: string) {
  if (applyingConflict.value) return;
  applyingConflict.value = true;
  try {
    await store.value.applyConflictResolution(props.active, mergedContent);
  } finally {
    applyingConflict.value = false;
  }
}
const codeLanguageTag = computed(() => {
  const name = props.active.path.split('/').at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(dot + 1) : name).toUpperCase() || 'TEXT';
});
const codeLineCount = computed(() => props.active.content.split('\n').length);
const canSwitchCodePreview = computed(() => /\.(json|jsonc|csv|tsv)$/i.test(props.active.path));

const contributions = useWorkbenchContributions();
const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
const modals = inject(workbenchModalsKey);
if (!shell || !prefs || !documents || !modals) throw new Error('Workbench context is required');

const assistantAvailable = computed(() => shell.assistant.available && !!contributions.get('regions', 'assistant-panel'));
const templatesAvailable = computed(() => Boolean(contributions.service('templates')));

const {
  workspace,
  store,
  assistant,
  extensions,
  extensionActions,
  documentToolItems,
  closeButtonVisibilityMenus,
  attachments,
  touchLayout,
  openReference,
} = toRefs(shell);
const {
  shortcuts,
  shortcutHint,
  toolbarMode,
  appearance,
  revealMarkdown,
  selectedVisualFontFamily,
  visualFontSize,
  sourceFontSize,
  limitPageWidth,
  showPageTitle,
  editorPreferences,
  showAllLineNumbers,
  showDocumentProperties,
  showDocumentDiscussion,
  workspaceLocked,
  pageLocked,
  togglePageLock,
} = toRefs(prefs);
const {
  openAssistant,
  assistantTaskActive,
  setPaneSearch,
  paneSource,
  setPaneSource,
  paneSourceEditors,
  paneEditors,
  paneReadonly,
  paneSearchRevisions,
  setPaneElement,
  scheduleActiveHeading,
  editing,
  beginSelectionTodo,
  paneComments,
  paneEditorScrolls,
  paneSelections,
  showSourceTodo,
  openPageContextMenu,
  uploadFile,
  resourceRevision,
  sessionBlocksFileMutation,
  renameDocumentTitle,
  insertBlockBelowTitle,
  commentAnchors,
  paneEditorReady,
  paneSourceSelections,
  insertSourceFiles,
  setPaneEditor,
  openDocumentLink,
  openWikiLink,
  openBlankBlockAssistant,
  startDocumentDraft,
  quickInitialize,
  chooseInitialTemplate,
  setPaneComments,
  discussWithAssistant,
  capturePaneCommentSelection,
  focusPaneComment,
  paneCommentGeometry,
  paneScrolls,
} = toRefs(documents);
const { selectedDiff, showModal } = toRefs(modals);

function switchCodeToPreview() {
  const entry = workspace.value?.files.find((item) => item.id === props.active.id);
  if (entry) {
    store.value.focusPane(props.pane.id);
    void store.value.openAttachment(entry);
  }
}

const documentEditorPreferences = computed(() => editorPreferences.value);
const canUnlockActivePage = computed(
  () =>
    Boolean(pageLocked.value) &&
    !workspaceLocked.value &&
    !workspace.value?.readOnly &&
    !props.active.missing &&
    !props.active.conflict,
);

const activePinia =
  (getCurrentInstance()?.appContext.config.globalProperties.$pinia as Pinia | undefined) ?? null;
const activeEditorInputRules = computed(() => {
  const registry = resolveEditorInputRulesRegistry(activePinia);
  if (!registry) return undefined;
  return registry.resolveRules().active;
});

const {
  editorPluginSlashCommands,
  editorPluginDecorations,
  editorPluginCodeBlockRenderers,
} = createEditorPluginAdapters(
  () => store.value,
  () => workspace.value,
);
// Live data table views and record buttons inside the page (see host-blocks.ts).
const hostBlocks = createHostBlocks();
</script>

<template>
  <PageSearch
    :shortcuts="shortcuts"
    :key="`search:${active.id}`"
    :ref="(el) => setPaneSearch(pane.id, el)"
    :editor="
      isCodeDocument || paneSource(pane.activeId)
        ? paneSourceEditors.get(pane.id)
        : paneEditors.get(pane.id)
    "
    :content="active.content"
    :readonly="paneReadonly(active)"
    :revision="paneSearchRevisions[pane.id]"
  />
  <div :key="active.id" class="document-scroll-shell" :class="{ 'has-assistant-launcher': assistantAvailable }">
    <div
      :id="`document-scroll-${pane.id}`"
      :ref="(el) => setPaneElement('scroll', pane.id, el)"
      class="document-layout"
      :data-toolbar-dock="
        !isCodeDocument &&
        pane.id === store.activePaneId &&
        !paneSource(pane.activeId) &&
        !paneReadonly(active)
          ? toolbarMode
          : undefined
      "
      @scroll.passive="scheduleActiveHeading"
    >
      <main class="document-main">
        <LayoutDocumentChrome :layout="appearance.layout" :path="active.path" />
        <EditorTools
          v-if="!isCodeDocument"
          :shortcuts="shortcuts"
          v-model:mode="toolbarMode"
          :assistant="assistantAvailable"
          :assistant-disabled="assistantTaskActive()"
          @assistant="openAssistant(pane.id, active.id)"
          annotation
          :todo="
            store.capabilities.features.objectReferences &&
            !paneReadonly(active) &&
            !editing.isManaging(active.id)
          "
          @todo="beginSelectionTodo(pane.id, active.id)"
          @annotation="paneComments.get(pane.id)?.beginAnnotation()"
          :active="pane.id === store.activePaneId"
          :editor-element="paneEditorScrolls.get(pane.id)"
          :features="store.capabilities.features"
          :context="paneSelections[pane.id] ?? defaultSelectionContext"
          :source="paneSource(pane.activeId)"
          :disabled="paneReadonly(active)"
          @command="(name, value) => paneEditors.get(pane.id)?.command(name, value)"
        >
          <template v-if="isAuxiliaryWindow || showSourceTodo(pane.id, active)" #trailing>
            <button
              v-if="showSourceTodo(pane.id, active)"
              type="button"
              class="icon-button"
              :aria-label="t('从选区创建任务或事件')"
              :data-tooltip="t('从选区创建任务或事件')"
              @mousedown.prevent
              @click="beginSelectionTodo(pane.id, active.id)"
            >
              <ListTodo :size="17" />
            </button>
            <ButtonVisibilityGroup
              v-if="isAuxiliaryWindow"
              v-slot="{ isVisible }"
              :items="documentToolItems"
              preference-key="tano.preference.documentHiddenTools"
              group-class="detached-editor-actions document-tool-buttons"
              :label="t('文档工具')"
              :menu-label="t('文档工具按钮显示设置')"
              @open="closeButtonVisibilityMenus"
            >
              <MarkdownRevealToggle
                v-if="isVisible('markdown-reveal')"
                v-model="revealMarkdown"
                :source="paneSource(pane.activeId)"
                :shortcut="shortcuts.toggleMarkdownReveal"
              />
              <button
                v-if="isVisible('source-mode')"
                type="button"
                class="icon-button"
                :class="{ active: paneSource(pane.activeId) }"
                :disabled="!!editing.active || editing.activeBusy"
                :aria-label="paneSource(pane.activeId) ? t('返回编辑') : t('切换源码模式')"
                :aria-pressed="paneSource(pane.activeId)"
                :aria-keyshortcuts="shortcutAriaLabel(shortcuts.toggleSource) || undefined"
                :data-tooltip-shortcut="shortcutKeys(shortcuts.toggleSource)[0]"
                :data-tooltip="paneSource(pane.activeId) ? t('返回编辑') : t('切换源码模式')"
                @click="setPaneSource(pane.activeId, !paneSource(pane.activeId))"
              >
                <SourceCodeIcon :size="17" :off="!paneSource(pane.activeId)" />
              </button>
            </ButtonVisibilityGroup>
          </template>
        </EditorTools>

        <component
          :is="extensions.regions['editing-panel']"
          v-if="pane.id === store.activePaneId && extensions.regions['editing-panel']"
          :actions="extensionActions"
        />
        <p v-if="active.creating && !active.error" class="creation-status" role="status">
          {{ t('正在创建… 可以继续编辑') }}
        </p>
        <div v-if="active.conflict" class="conflict-banner" role="alert">
          <AlertTriangle :size="19" />
          <div>
            <strong>{{ t('这一页有两份新的想法') }}</strong>
            <p>
              {{ t('外部修改与你的修改重叠。你的内容已保存为 conflict 副本，原文件保留外部版本。') }}
            </p>
            <button @click="store.resolveConflict(active, true)">
              {{ t('打开我的副本') }} <ArrowUpRight :size="14" /></button
            ><button @click="store.resolveConflict(active, false)">
              {{ t('载入磁盘版本') }}
            </button>
            <button @click="inlineConflictMerge = !inlineConflictMerge">
              {{ inlineConflictMerge ? t('查看只读原稿') : t('内联解决冲突') }}
            </button>
            <button
              @click="
                selectedDiff = {
                  title: active.path,
                  before: active.conflict.disk.content,
                  after: active.content,
                  beforeLabel: t('磁盘版本'),
                  afterLabel: t('我的副本'),
                }
              "
            >
              {{ t('比较两个版本') }}
            </button>
          </div>
        </div>
        <div
          v-else-if="active.missing || active.error"
          class="conflict-banner"
          role="alert"
        >
          <AlertTriangle :size="19" />
          <div>
            <strong>{{
              active.missing
                ? t('文件已在工作文件夹中移除')
                : active.creating
                  ? t('文档尚未创建成功')
                  : t('这次保存没有完成')
            }}</strong>
            <p>
              {{
                active.error ?? t('编辑器中的内容仍然保留，你可以把它另存为一个新文档。')
              }}
            </p>
            <button @click="showModal('saveAs')">
              {{ t('另存副本') }} <ArrowUpRight :size="14" /></button
            ><button v-if="!active.missing" @click="store.flush()">{{ t('重试保存') }}</button>
          </div>
        </div>
        <div
          :ref="(el) => setPaneElement('editor', pane.id, el)"
          class="editor-scroll"
          :style="{
            '--tano-prose-font-family': selectedVisualFontFamily,
            '--tano-prose-font-size': `${visualFontSize}px`,
            '--tano-source-font-size': `${sourceFontSize}px`,
          }"
          :class="{
            'source-view': paneSource(pane.activeId) || isCodeDocument,
            'code-view': isCodeDocument,
            'conflicted-editor': active.conflict,
            'width-unlimited': !limitPageWidth || isCodeDocument,
          }"
          tabindex="-1"
          @mousedown.self="
            !isCodeDocument &&
            !paneSource(pane.activeId) &&
            paneEditors.get(pane.id)?.focusTrailingParagraph($event)
          "
          @contextmenu="openPageContextMenu"
        >
          <DocumentConflictMerge
            v-if="active.conflict && inlineConflictMerge"
            :base="active.base.content"
            :ours="active.content"
            :theirs="active.conflict.disk.content"
            :copy-path="active.conflict.copyPath"
            :saving="applyingConflict"
            @apply="applyConflictMerge"
          />
          <template v-else-if="isCodeDocument">
            <div class="code-editor-bar">
              <span class="code-editor-lang">{{ codeLanguageTag }}</span>
              <span class="code-editor-meta">{{ codeLineCount }} {{ t('行') }}</span>
              <span class="code-editor-spacer" />
              <button
                type="button"
                class="code-editor-bar-btn"
                :class="{ active: codeWordWrap }"
                :aria-pressed="codeWordWrap"
                @click="codeWordWrap = !codeWordWrap"
              >
                <WrapText :size="14" />
                <span>{{ t('自动换行') }}</span>
              </button>
              <button
                v-if="canSwitchCodePreview"
                type="button"
                class="code-editor-bar-btn"
                @click="switchCodeToPreview"
              >
                <Eye :size="14" />
                <span>{{ t('预览') }}</span>
              </button>
            </div>
            <CodeEditor
              :key="active.id"
              :ref="(el) => setPaneElement('source', pane.id, el)"
              :model-value="active.content"
              :path="active.path"
              :readonly="paneReadonly(active)"
              :word-wrap="codeWordWrap"
              @ready="paneEditorReady(pane.id, active.id, true)"
              @selection-change="paneSourceSelections[pane.id] = $event"
              @update:model-value="store.editDocument(active.id, $event)"
            />
          </template>
          <DocumentSuggestions
            v-else
            v-slot="suggestions"
            :document="active"
            :readonly="paneReadonly(active)"
            :source="paneSource(pane.activeId)"
            :managed="!!editing.active"
            :author="extensions.commentAuthor?.() ?? { id: 'local', name: t('本机用户') }"
          >
            <component :is="PluginDocumentSlot"
              v-if="PluginDocumentSlot && workspace && pane.id === store.activePaneId"
              location="documentHeader"
              :views="store.pluginViews"
              :runtimes="store.pluginRuntime"
              :workspace-id="workspace.id"
              :execute="store.interactWithPlugin"
            />
            <DocumentTitle
              v-if="workspace && showPageTitle"
              :key="`${workspace.id}:${active.id}`"
              :workspace-id="workspace.id"
              :document-id="active.id"
              :path="store.displayPath(active)"
              :title-source="store.workspaceSettings.pageTitleSource"
              :model-value="suggestions.content"
              :files="workspace.files"
              :mode="store.isDemo ? 'demo' : store.isWeb ? 'web' : 'local'"
              :resolve-image="(reference) => attachments ? attachments.imageUrl(workspace, active.path, reference) : safeRemoteImage(reference)"
              :upload-cover="attachments && !store.isDemo ? (file) => uploadFile(file, true, active) : undefined"
              :resource-revision="resourceRevision"
              :readonly="
                suggestions.readonly ||
                suggestions.suggesting ||
                active.missing ||
                sessionBlocksFileMutation(active.id) ||
                editing.activeBusy
              "
              :rename="renameDocumentTitle"
              @update:model-value="suggestions.edit($event)"
              @enter="insertBlockBelowTitle"
              @comment="paneComments.get(pane.id)?.showDiscussion()"
            />
            <SourceEditor
              :reference-targets="store.referenceTargets"
              :capabilities="store.capabilities"
              :preferences="documentEditorPreferences"
              :input-rules="activeEditorInputRules"
              :suggestion-marks="suggestions.sourceMarks"
              :translate="t"
              :show-all-line-numbers="showAllLineNumbers"
              v-if="paneSource(pane.activeId)"
              :key="active.id"
              :content-revision="suggestions.viewKey"
              :ref="(el) => setPaneElement('source', pane.id, el)"
              :model-value="suggestions.content"
              :readonly="suggestions.readonly"
              :local-native="!!attachments && !suggestions.suggesting"
              :comment-anchors="commentAnchors[active.id]"
              @ready="paneEditorReady(pane.id, active.id, true)"
              @selection-change="paneSourceSelections[pane.id] = $event"
              @update:model-value="suggestions.edit($event)"
              @files="
                (files, requireImage, position) =>
                  insertSourceFiles(files, position, requireImage, active, pane.id)
              "
            />
            <MarkdownEditor
              :shortcut-hints="{
                delete: shortcutHint('deleteBlock'),
                'move-up': shortcutHint('moveBlockUp'),
                'move-down': shortcutHint('moveBlockDown'),
                indent: shortcutHint('indentBlock'),
                outdent: shortcutHint('outdentBlock'),
              }"
              :suggestion-marks="suggestions.richMarks"
              :transform-change="suggestions.transformChange"
              v-else
              :custom-callout-icon="CalloutIconPicker"
              :slash-commands="editorPluginSlashCommands(active.id)"
              :decorations="editorPluginDecorations(active.id)"
              :code-block-renderers="editorPluginCodeBlockRenderers(active.id)"
              :block-renderers="hostBlocks.renderers"
              :content-revision="suggestions.viewKey"
              :key="`${active.id}:${active.id === store.active?.id ? (editing.active?.key ?? 'local') : 'local'}`"
              :ref="(el) => setPaneEditor(pane.id, el)"
              :document-id="active.id"
              :readonly="suggestions.readonly"
              :can-unlock-page="canUnlockActivePage && !suggestions.suggesting"
              :open-links-on-tap="touchLayout"
              :reveal-markdown="suggestions.suggesting ? false : revealMarkdown"
              :show-document-properties="showDocumentProperties"
              :capabilities="store.capabilities"
              :reference-targets="store.referenceTargets"
              :preferences="documentEditorPreferences"
              :input-rules="activeEditorInputRules"
              :translate="t"
              :extension="active.id === store.active?.id ? (editing.active?.extension as EditorExtension | undefined) : undefined"
              :model-value="suggestions.content"
              :table-layouts="active.tableLayout?.file.tables"
              :comment-anchors="commentAnchors[active.id]"
              :resolve-image="
                (reference) =>
                  attachments
                    ? attachments.imageUrl(workspace, active.path, reference)
                    : safeRemoteImage(reference)
              "
              :resource-revision="resourceRevision"
              :import-file="
                attachments && !suggestions.suggesting ? (file, image) => uploadFile(file, image, active) : undefined
              "
              @update:model-value="suggestions.edit($event)"
              @table-layout-change="!suggestions.suggesting && store.editTableLayout(active.id, $event)"
              @error="store.report"
              @ready="paneEditorReady(pane.id, active.id, false)"
              @search-change="paneSearchRevisions[pane.id] = (paneSearchRevisions[pane.id] ?? 0) + 1"
              @open-link="(reference, newTab) => openDocumentLink(reference, newTab, active.path)"
              @open-wiki-link="openWikiLink"
              @open-reference="openReference"
              @edit-source="setPaneSource(pane.activeId, true)"
              @selection-change="paneSelections[pane.id] = $event"
              @blank-block-ai="openBlankBlockAssistant(pane.id, active.id)"
              @unlock-page="togglePageLock()"
            >
              <template
                v-if="!suggestions.suggesting && !active.missing && !active.conflict && !active.error"
                #empty-document
              >
                <DocumentStarter
                  :assistant="assistantAvailable"
                  :assistant-busy="assistant.loading"
                  :templates="templatesAvailable"
                  @draft="startDocumentDraft(pane.id, active.id)"
                  @initialize="quickInitialize(pane.id, active.id, $event)"
                  @template="chooseInitialTemplate(pane.id, active.id)"
                />
              </template>
            </MarkdownEditor>
            <component :is="PluginDocumentSlot"
              v-if="PluginDocumentSlot && workspace && pane.id === store.activePaneId"
              location="documentFooter"
              :views="store.pluginViews"
              :runtimes="store.pluginRuntime"
              :workspace-id="workspace.id"
              :execute="store.interactWithPlugin"
            />
            <DocumentComments
              v-if="workspace"
              v-model:discussion-visible="showDocumentDiscussion"
              :ref="(el) => setPaneComments(pane.id, el)"
              :workspace-id="workspace.id"
              :document="active"
              :assistant="assistantAvailable"
              @assistant="discussWithAssistant(pane.id, active.id, $event)"
              :readonly="suggestions.readonly"
              :author="extensions.commentAuthor?.() ?? { id: 'local', name: t('本机用户') }"
              :capture-selection="() => capturePaneCommentSelection(pane.id, active.id)"
              :focus-anchor="(anchor) => focusPaneComment(pane.id, active.id, anchor)"
              :editor-element="paneEditorScrolls.get(pane.id)"
              :geometry="(anchors) => paneCommentGeometry(pane.id, active.id, anchors)"
              @annotations="commentAnchors[active.id] = $event"
            />
          </DocumentSuggestions>
        </div>
      </main>
    </div>
    <DocumentScrollbar v-if="!touchLayout" :scroll-element="paneScrolls.get(pane.id)" />
    <Teleport v-for="[id, slot] in hostBlocks.slots" :key="id" :to="slot.element">
      <component :is="DataTableBlock" v-if="DataTableBlock" :context="slot.context" :document-path="active.path" />
    </Teleport>
  </div>
</template>

<style scoped>
.code-editor-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  font-size: 12px;
  color: var(--muted);
}
.code-editor-lang {
  font-family: var(--font-mono);
  font-weight: 600;
  color: var(--text);
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 1px 6px;
}
.code-editor-spacer {
  flex: 1;
}
.code-editor-bar-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text);
  border-radius: 5px;
  padding: 2px 8px;
  font-size: 12px;
  cursor: pointer;
}
.code-editor-bar-btn:hover,
.code-editor-bar-btn.active {
  background: var(--hover);
  border-color: var(--accent);
}
</style>
