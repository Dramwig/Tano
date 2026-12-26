<script setup lang="ts">
import LoadingSkeleton from '@tano.page/workbench/components/LoadingSkeleton.vue';
import { t } from '@tano.page/workbench/i18n';
import { computed, inject, nextTick, onMounted, ref, watch } from 'vue';
import { ArrowRight, Check, Eye, FilePlus2, FileText, Files, Folder, LayoutTemplate, Plus, Save, Search, Table2, X } from 'lucide-vue-next';
import type { MarketplaceBreadcrumbPage } from '@tano.page/workbench/plugins/workspace-plugins';
import MarkdownEditor from '@tano.page/editor';
import { dataValueText, isDataTableFilePath, parseDataTable } from '@tano.page/protocol';
import type { DataField, DataValue, FileEntry } from '@tano.page/protocol';
import { optionStyle } from '@tano.page/workspace/documents/option-style';
import { localDayKey } from '@tano.page/protocol/assistant-tasks';
import { allTemplateVariables, materializeTemplate, nameTemplate, renderTemplate, templateEntryPath, templateFiles, templateShape } from '../workspace-templates';
import type { DocumentTemplate } from '../workspace-templates';
import { filterTemplates, orderedBuiltinTemplates, previewTableContent, templateCategories, templateDocumentPath, templateFolderPath, templateInfo, templatePreview, templateStructureLabel } from '../template-catalog';
import type { TemplateCategory } from '../template-catalog';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { recordHelpCompleted } from '@tano.page/workbench/help/help-checklist';
import TemplateThumbnail from './TemplateThumbnail.vue';
import TemplateCover from './TemplateCover.vue';
import TemplateBlockPreview from './TemplateBlockPreview.vue';
import WorkspaceIcon from '@tano.page/workspace/workspace/components/WorkspaceIcon.vue';
import { createHostBlocks } from '@tano.page/workspace/documents/host-blocks';
import { appearanceText } from '@tano.page/workspace/documents/document-appearance';
import { pageWidthProperty } from '@tano.page/workbench/appearance/frontmatter-text';
import { splitFrontmatter } from '@tano.page/editor/syntax';
import { frontmatterValue } from '@tano.page/editor/frontmatter-display';
import WorkspaceBreadcrumb from '@tano.page/workbench/shell/components/sidebar/WorkspaceBreadcrumb.vue';
import { workbenchTreeMenusKey } from '@tano.page/workbench/shell/workbench-context';

const props = defineProps<{
  source?: string;
  demoLabel?: string | null;
  initialize?: { title: string; apply: (content: string) => void | Promise<void> };
  embedded?: boolean;
  externalQuery?: string;
  initialTemplateId?: string;
}>();
const emit = defineEmits<{
  close: [];
  openFile: [file: FileEntry];
  openDirectory: [path: string];
  clearQuery: [];
  breadcrumb: [pages: MarketplaceBreadcrumbPage[]];
}>();
const store = useWorkspaceStore(), workspaceId = store.workspace!.id;
const treeMenus = inject(workbenchTreeMenusKey, undefined);
const page = ref<HTMLElement>(), scroller = ref<HTMLElement>();
const custom = ref<DocumentTemplate[]>([]), selected = ref<DocumentTemplate>();
const query = ref(''), category = ref<TemplateCategory>('all');
const activeQuery = computed(() => (props.embedded && props.externalQuery !== undefined ? props.externalQuery : query.value));
const mode = ref<'browse' | 'detail' | 'preview' | 'edit'>('browse');
const busy = ref(false), loading = ref(true), error = ref(''), loadError = ref('');
const body = ref(''), templateName = ref(''), editBase = ref<DocumentTemplate>();
const targetPath = ref(''), values = ref<Record<string, string>>({});
const labels: Record<string, string> = { get title() { return t('标题'); }, get date() { return t('日期 / 周期'); }, get owner() { return t('负责人 / 参与人'); }, get project() { return t('项目 / 目录'); } };
const templateLabel = (template: DocumentTemplate) => template.path ? template.name : t(template.name);
const allBuiltins = orderedBuiltinTemplates();
// Initializing an existing page can only take a single-page template.
const builtins = props.initialize ? allBuiltins.filter(item => templateShape(item) === 'page') : allBuiltins;
const builtinById = (id: string) => allBuiltins.find(item => item.id === id)!;
const visibleBuiltins = computed(() => filterTemplates(builtins, category.value, activeQuery.value));
const visibleCustom = computed(() => filterTemplates(custom.value, category.value, activeQuery.value));
const shape = computed(() => (selected.value ? templateShape(selected.value) : 'page'));
const multiFile = computed(() => shape.value !== 'page');
const fieldOrder = ['title', 'date', 'owner', 'project'];
const variables = computed(() => (selected.value ? allTemplateVariables(selected.value) : [])
  .sort((a, b) => (fieldOrder.indexOf(a) + 1 || 99) - (fieldOrder.indexOf(b) + 1 || 99)));
const fields = computed(() => variables.value.filter(key => !props.initialize || key !== 'title'));
const missing = computed(() => variables.value.filter(key => !values.value[key]?.trim()));
const rendered = computed(() => { try { return renderTemplate(selected.value?.content ?? '', values.value); } catch { return ''; } });
const folderHome = computed(() => store.workspaceSettings.folderHomeFileName ?? 'README.md');
/** File of a multi-file template currently shown in the preview. */
const previewPath = ref('');
const previewFile = computed(() => selected.value && templateFiles(selected.value).find(file => file.path === previewPath.value));
const preview = computed(() => {
  if (!selected.value) return '';
  try { return templatePreview(selected.value, values.value, previewFile.value?.content ?? selected.value.content); } catch { return ''; }
});
const previewBlocks = createHostBlocks();
const previewCover = computed(() => appearanceText(previewFile.value?.content ?? selected.value?.content ?? '', 'cover'));
/** Pages keep their title in YAML (like real pages), so the preview shows it above the body. */
const previewTitle = computed(() => {
  try {
    const property = frontmatterValue(splitFrontmatter(preview.value).prefix, 'title');
    return property?.kind === 'text' ? property.value : previewFile.value ? fileName(previewFile.value.path) : '';
  } catch { return ''; }
});
const previewWide = computed(() => pageWidthProperty(previewFile.value?.content ?? selected.value?.content ?? '') === 'full');
const previewIcon = computed(() => appearanceText(previewFile.value?.content ?? selected.value?.content ?? '', 'icon'));
const previewTable = computed(() => {
  const file = previewFile.value;
  if (!file || !isDataTableFilePath(file.path)) return null;
  try {
    const table = parseDataTable(previewTableContent(file.content, values.value));
    const fields = table.fields.filter(field => field.type !== 'formula');
    const chips = (field: DataField, value: DataValue | undefined) =>
      field.type === 'select' || field.type === 'multiselect'
        ? (Array.isArray(value) ? value : value ? [String(value)] : []).map(option => ({ text: option, style: optionStyle(field, option) }))
        : null;
    return {
      fields,
      rows: table.rows.map(row => fields.map(field => ({ text: dataValueText(row.values[field.id] ?? null), chips: chips(field, row.values[field.id]) }))),
      views: table.views.map(view => view.name),
    };
  } catch { return null; }
});
const fileName = (path: string) => path.split('/').at(-1)!.replace(/\.table\.json$|\.md$/i, '');
interface StructureRow { key: string; name: string; depth: number; kind: 'page' | 'folder' | 'table'; path?: string; home?: boolean }
/** Folder rows represent their README home page, matching how the file tree shows folder homes. */
const structure = computed<StructureRow[]>(() => {
  if (!selected.value || !multiFile.value) return [];
  const files = templateFiles(selected.value);
  const rows: StructureRow[] = [];
  const rootName = targetPath.value.trim().split('/').at(-1) || templateLabel(selected.value);
  const parent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const visit = (dir: string, depth: number) => {
    const home = files.find(file => file.path === (dir ? `${dir}/README.md` : 'README.md'));
    rows.push({ key: `dir:${dir}`, name: dir ? dir.split('/').at(-1)! : rootName, depth, kind: home ? 'page' : 'folder', path: home?.path, home: !!home });
    const seen = new Set<string>();
    for (const file of files) {
      if (file === home) continue;
      if (parent(file.path) === dir) {
        rows.push({ key: file.path, name: fileName(file.path), depth: depth + 1, kind: isDataTableFilePath(file.path) ? 'table' : 'page', path: file.path });
        continue;
      }
      const rest = dir ? (file.path.startsWith(`${dir}/`) ? file.path.slice(dir.length + 1) : '') : file.path;
      const child = rest.includes('/') ? (dir ? `${dir}/` : '') + rest.split('/')[0] : '';
      if (child && !seen.has(child)) { seen.add(child); visit(child, depth + 1); }
    }
  };
  visit('', 0);
  return rows;
});
const fileCount = computed(() => (selected.value ? templateFiles(selected.value).length : 0));
const disabled = computed(() => busy.value || store.workspace?.id !== workspaceId || store.workspace.readOnly);
const canAdd = computed(() => !disabled.value && !!rendered.value && missing.value.length === 0 && (!!props.initialize || !!targetPath.value.trim()));
const addLabel = computed(() => props.initialize ? t('添加到当前文档') : t('添加到工作区'));
const pathLabel = computed(() => multiFile.value ? t('新文件夹路径') : t('新文档路径'));
const breadcrumbPages = computed(() => [
  { id: 'browse', get label() { return t('模板库'); }, icon: LayoutTemplate, current: mode.value === 'browse', disabled: busy.value },
  ...(selected.value && (mode.value === 'detail' || mode.value === 'preview')
    ? [{ id: 'detail', label: templateLabel(selected.value), current: mode.value === 'detail', disabled: busy.value }] : []),
  ...(mode.value === 'preview' ? [{ id: 'preview', get label() { return t('预览'); }, current: true }] : []),
  ...(mode.value === 'edit' ? [{ id: 'edit', label: editBase.value?.path ? t('编辑模板') : t('创建模板'), current: true }] : []),
]);
let browseScroll = 0;

async function load() {
  const result = await store.templates(workspaceId);
  custom.value = result.templates; loadError.value = result.errors.join('\n');
}
async function navigate(next: typeof mode.value) {
  if (mode.value === 'browse') browseScroll = scroller.value?.scrollTop ?? 0;
  mode.value = next; error.value = '';
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = next === 'browse' ? browseScroll : 0;
  if (next === 'browse' && selected.value) {
    const card = [...page.value?.querySelectorAll<HTMLElement>('[data-template-id]') ?? []].find(element => element.dataset.templateId === selected.value?.id);
    if (card) { card.focus({ preventScroll: true }); return; }
  }
  page.value?.querySelector<HTMLElement>('h1[tabindex]')?.focus({ preventScroll: true });
}
function navigateBreadcrumb(id: string) {
  if (!busy.value && (id === 'browse' || id === 'detail')) void navigate(id);
}
function choose(template: DocumentTemplate) {
  selected.value = template;
  values.value = { title: props.initialize?.title ?? template.name, date: localDayKey(new Date()), owner: '', project: store.workspace?.name ?? '' };
  const paths = store.workspace?.files.map(file => file.path) ?? [];
  targetPath.value = templateShape(template) === 'page' ? templateDocumentPath(template.name, paths) : templateFolderPath(template.name, paths);
  previewPath.value = template.entry ?? '';
  void navigate('detail');
}
function cancelEdit() {
  if (busy.value) return;
  void navigate(selected.value ? 'detail' : 'browse');
}
function edit(fresh = false) {
  editBase.value = fresh ? undefined : selected.value;
  body.value = fresh ? props.source || '# {{title}}\n\n## 内容\n\n' : selected.value?.content ?? '';
  templateName.value = fresh ? '' : selected.value?.name ?? '';
  void navigate('edit');
}
async function save(copy = false) {
  if (disabled.value) return;
  busy.value = true; error.value = '';
  try {
    const path = await store.writeTemplate(nameTemplate(body.value, templateName.value), workspaceId, copy ? undefined : editBase.value);
    await load();
    const saved = custom.value.find(item => item.path === path);
    if (!saved) throw new Error(t('模板已保存，但暂时无法重新读取，请从模板库重新打开。'));
    choose(saved);
  } catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason); }
  finally { busy.value = false; }
}
async function create() {
  if (!canAdd.value) return;
  busy.value = true; error.value = '';
  try {
    if (props.initialize) await props.initialize.apply(rendered.value);
    else if (multiFile.value && selected.value) {
      const home = folderHome.value;
      await store.createTemplateFiles(targetPath.value.trim(), materializeTemplate(selected.value, values.value, home),
        templateEntryPath(selected.value, home), workspaceId);
    } else await store.create(targetPath.value.trim(), false, rendered.value, workspaceId);
    recordHelpCompleted('use-template'); emit('close');
  } catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason); }
  finally { busy.value = false; }
}
function resetFilters() {
  query.value = '';
  category.value = 'all';
  emit('clearQuery');
}
function resetToBrowse() {
  if (!busy.value && mode.value !== 'browse') void navigate('browse');
}
function openTemplateById(id?: string) {
  if (!id) return;
  const match = builtins.find(item => item.id === id) ?? custom.value.find(item => item.id === id);
  // Deep links may target a multi-file template while initializing a page; those stay unavailable.
  if (match) choose(match);
}
const embeddedSubPages = computed<MarketplaceBreadcrumbPage[]>(() => [
  ...(selected.value && (mode.value === 'detail' || mode.value === 'preview')
    ? [{
        id: 'template-detail',
        label: templateLabel(selected.value),
        current: mode.value === 'detail',
        disabled: busy.value,
        action: () => { if (!busy.value) void navigate('detail'); },
      }]
    : []),
  ...(mode.value === 'preview' ? [{ id: 'template-preview', label: t('预览'), current: true }] : []),
  ...(mode.value === 'edit' ? [{ id: 'template-edit', label: editBase.value?.path ? t('编辑模板') : t('创建模板'), current: true }] : []),
]);
watch(embeddedSubPages, (pages) => {
  if (props.embedded) emit('breadcrumb', pages);
}, { immediate: true });
defineExpose({ resetToBrowse });
watch(() => props.initialTemplateId, (id) => {
  if (id) openTemplateById(id);
});
onMounted(async () => {
  if (!props.embedded) page.value?.querySelector<HTMLElement>('h1[tabindex]')?.focus({ preventScroll: true });
  try { await load(); } catch (reason) { loadError.value = String(reason); }
  finally {
    loading.value = false;
    if (props.initialTemplateId) openTemplateById(props.initialTemplateId);
  }
});
</script>

<template>
  <section ref="page" class="template-library" :class="{ 'is-embedded': embedded }" :aria-label="t('模板库')">
    <header v-if="!embedded" class="topbar template-library-nav">
      <slot name="navigation" />
      <div class="template-breadcrumb" :class="{ 'template-breadcrumb-preview': mode === 'preview' }"><WorkspaceBreadcrumb
        :workspace-id="store.workspace?.id" :workspace-name="store.workspace?.name ?? 'Tano'"
        :workspace-icon="store.workspaceSettings.icon" :workspace-mode="store.isDemo ? 'demo' : store.isWeb ? 'web' : 'local'"
        :entries="store.workspace?.files ?? []" :demo-label="demoLabel" :read-only="store.workspace?.readOnly"
        :pages="breadcrumbPages" @navigate="navigateBreadcrumb" @open="emit('openFile', $event)" @open-directory="emit('openDirectory', $event)"
        @context-menu="(target, event) => treeMenus?.openBreadcrumbContextMenu(target, event)"
      /></div>
      <button v-if="mode === 'preview'" class="template-button template-button-primary" @click="navigate('detail')"><FilePlus2 :size="15" />{{ t('使用模板') }}</button>
    </header>

    <div ref="scroller" class="template-library-scroll" :class="{ 'panel-scrollbar': !embedded }">
      <main class="template-library-content" :class="{ 'template-preview-content': mode === 'preview', 'is-wide': mode === 'preview' && previewWide }">
        <div v-if="embedded && initialize" class="template-init-banner" role="status">
          <span>{{ t('正在为「{0}」选择模板', [initialize.title]) }}</span>
          <button type="button" class="template-button" :disabled="busy" @click="emit('close')">{{ t('取消并返回') }}</button>
        </div>
        <div v-if="embedded && mode === 'preview'" class="template-embedded-bar">
          <button type="button" class="template-button template-button-primary" @click="navigate('detail')">
            <FilePlus2 :size="15" />{{ t('使用模板') }}
          </button>
        </div>
        <template v-if="mode === 'browse'">
          <div v-if="!embedded" class="template-library-hero">
            <div><h1 tabindex="-1">{{ t('下一页，从这里开始。') }}</h1><p>{{ t('为工作、学习和生活，找到一个好用的起点。') }}</p></div>
            <div class="template-search"><Search :size="17" /><input v-model="query" data-view-search-input :aria-label="t('搜索模板')" :placeholder="t('搜索模板')" type="search" /><button v-if="query" class="icon-button" :aria-label="t('清空搜索')" @click="query = ''"><X :size="15" /></button></div>
          </div>
          <div class="template-browse-toolbar">
            <div class="template-categories" role="group" :aria-label="t('模板分类')">
              <button v-for="item in templateCategories" :key="item.id" :aria-pressed="category === item.id" :class="{ selected: category === item.id }" @click="category = item.id">{{ item.label }}</button>
            </div>
            <button class="template-button" :disabled="disabled" @click="edit(true)"><Plus :size="15" />{{ t('创建模板') }}</button>
          </div>
          <p v-if="loadError" class="template-error" role="alert">{{ loadError }}</p>
          <div v-if="category === 'all' && !activeQuery.trim()" class="template-collections">
            <button class="template-collection collection-work" @click="category = 'work'">
              <div><strong>{{ t('让工作，有条不紊。') }}</strong><span>{{ t('浏览工作模板') }}<ArrowRight :size="15" /></span></div>
              <div class="template-collection-pages" aria-hidden="true"><TemplateThumbnail :template="builtinById('project')" /><TemplateThumbnail :template="builtinById('meeting')" /></div>
            </button>
            <button class="template-collection collection-life" @click="category = 'life'">
              <div><strong>{{ t('给生活，留一点空间。') }}</strong><span>{{ t('浏览生活模板') }}<ArrowRight :size="15" /></span></div>
              <div class="template-collection-pages" aria-hidden="true"><TemplateThumbnail :template="builtinById('finance')" /><TemplateThumbnail :template="builtinById('reading')" /></div>
            </button>
          </div>
          <section v-if="visibleBuiltins.length" class="template-section" :aria-label="t('精选模板')">
            <div class="template-section-heading"><h2>{{ activeQuery.trim() ? t('搜索结果') : category === 'all' ? t('精选模板') : t('{0}模板', [templateCategories.find(item => item.id === category)?.label]) }}</h2><span>{{ visibleBuiltins.length }} {{ t('个模板') }}</span></div>
            <div class="template-grid">
              <button v-for="item in visibleBuiltins" :key="item.id" class="template-card" :data-template-id="item.id" :aria-label="t('查看{0}模板', [templateLabel(item)])" @click="choose(item)">
                <TemplateThumbnail :template="item" />
                <div class="template-card-caption"><div><strong>{{ templateLabel(item) }}</strong><p>{{ templateInfo(item).description }}</p></div><span>{{ templateStructureLabel(item) }}</span></div>
              </button>
            </div>
          </section>
          <section v-if="(category === 'all' || category === 'custom') && (!activeQuery.trim() || visibleCustom.length)" class="template-section" :aria-label="t('我的模板')">
            <div class="template-section-heading"><h2>{{ t('我的模板') }}</h2><span>{{ t('当前工作区') }}</span></div>
            <LoadingSkeleton v-if="loading && !visibleCustom.length" :rows="4" />
            <div v-else-if="visibleCustom.length" class="template-grid">
              <button v-for="item in visibleCustom" :key="item.id" class="template-card" :data-template-id="item.id" :aria-label="t('查看{0}模板', [templateLabel(item)])" @click="choose(item)">
                <TemplateThumbnail :template="item" /><div class="template-card-caption"><div><strong>{{ templateLabel(item) }}</strong><p>{{ templateInfo(item).description }}</p></div><span>{{ t('工作区') }}</span></div>
              </button>
            </div>
            <div v-else class="template-custom-empty"><Files :size="26" /><div><strong>{{ t('把常用的内容，留作下一次的起点') }}</strong><p>{{ t('将文档保存为模板，在这个工作区重复使用。') }}</p></div><button class="template-button" :disabled="disabled" @click="edit(true)"><Plus :size="15" />{{ t('创建模板') }}</button></div>
          </section>
          <div v-if="!visibleBuiltins.length && !visibleCustom.length && (activeQuery.trim() || !['all', 'custom'].includes(category))" class="template-no-results" role="status"><Search :size="28" /><h2>{{ t('没有找到匹配的模板') }}</h2><p>{{ t('试试其他关键词，或查看全部模板。') }}</p><button class="template-button" @click="resetFilters">{{ t('查看全部模板') }}</button></div>
          <p class="template-library-note">{{ t('内置模板与当前工作区模板') }}</p>
        </template>

        <template v-else-if="mode === 'edit'">
          <div class="template-detail-heading"><h1 tabindex="-1">{{ editBase?.path ? t('编辑模板') : t('创建模板') }}</h1><p>{{ t('保存常用的文档结构，让下一次开始更轻松。') }}</p></div>
          <form class="template-edit-form" @submit.prevent="save()">
            <label>{{ t('模板名称') }}<input v-model="templateName" required maxlength="100" :disabled="disabled" :placeholder="t('例如：团队周报')" /></label>
            <label>{{ t('模板 Markdown') }}<textarea v-model="body" required rows="16" :disabled="disabled" spellcheck="false" /></label>
            <p class="template-hint">{{ t('使用双花括号定义填写字段，例如') }} <code v-text="'{{title}}'" /> {{ t('和') }} <code v-text="'{{date}}'" />。</p>
            <p v-if="error" class="template-error" role="alert">{{ error }}</p>
            <div class="template-edit-actions"><button class="template-button template-button-primary" type="submit" :disabled="disabled || !body.trim() || !templateName.trim()"><Save :size="15" />{{ busy ? t('正在保存…') : t('保存模板') }}</button><button v-if="editBase?.path" class="template-button" type="button" :disabled="disabled || !body.trim() || !templateName.trim()" @click="save(true)"><Plus :size="15" />{{ t('另存模板') }}</button><button class="template-button" type="button" :disabled="busy" @click="cancelEdit">{{ t('取消') }}</button></div>
          </form>
        </template>

        <template v-else-if="selected">
          <div v-if="mode === 'preview'" class="template-detail-heading"><h1 tabindex="-1">{{ templateLabel(selected) }}</h1><p>{{ t('模板预览') }}</p></div>
          <div class="template-detail-layout" :class="{ 'is-preview': mode === 'preview' }">
            <div class="template-document-stage" :class="`tone-${templateInfo(selected).tone}`">
              <div v-if="multiFile && mode === 'preview'" class="template-preview-files" role="group" :aria-label="t('模板包含的文件')">
                <button v-for="row in structure.filter(item => item.path)" :key="row.key" type="button" :aria-pressed="previewPath === row.path" @click="previewPath = row.path!">
                  <component :is="row.kind === 'table' ? Table2 : FileText" :size="14" />{{ row.name }}
                </button>
              </div>
              <div class="template-document-paper" :aria-label="t('模板内容预览')">
                <div v-if="previewTable" class="template-table-preview">
                  <h2><Table2 :size="18" />{{ fileName(previewPath) }}</h2>
                  <div class="template-table-views"><span v-for="name in previewTable.views" :key="name">{{ name }}</span></div>
                  <div class="template-table-scroll">
                    <table>
                      <thead><tr><th v-for="field in previewTable.fields" :key="field.id">{{ field.name }}</th></tr></thead>
                      <tbody><tr v-for="(row, index) in previewTable.rows" :key="index"><td v-for="(cell, cellIndex) in row" :key="cellIndex">
                        <template v-if="cell.chips"><span v-for="chip in cell.chips" :key="chip.text" class="template-table-chip" :style="chip.style">{{ chip.text }}</span></template>
                        <template v-else>{{ cell.text }}</template>
                      </td></tr></tbody>
                    </table>
                  </div>
                  <p>{{ t('数据表：可切换表格、看板和卡片视图，字段与公式可以继续调整。') }}</p>
                </div>
                <template v-else>
                <div v-if="previewCover || previewIcon" class="template-paper-appearance" :class="{ 'has-cover': previewCover }">
                  <TemplateCover v-if="previewCover" class="template-paper-cover" :cover="previewCover" />
                  <span v-if="previewIcon" class="template-paper-icon"><WorkspaceIcon :icon="previewIcon" :size="46" /></span>
                </div>
                <h2 v-if="previewTitle" class="template-paper-title">{{ previewTitle }}</h2>
                <MarkdownEditor :block-renderers="previewBlocks.renderers" :key="`${selected.id}:${previewPath}`" :model-value="preview" :document-id="`template-preview-${workspaceId}-${selected.id}`" readonly :preferences="{ folding: false, previewMathWhileEditing: true, blankBlockAiShortcut: false }" :show-document-properties="false" :reveal-markdown="false" :resolve-image="() => null" @error="error = $event" />
                </template>
              </div>
            </div>
            <aside v-if="mode === 'detail'" class="template-detail-sidebar" :aria-label="t('使用模板')">
              <div class="template-detail-heading"><span class="template-detail-category" :class="`tone-${templateInfo(selected!).tone}`">{{ templateCategories.find(item => item.id === templateInfo(selected!).category)?.label }}</span><h1 tabindex="-1">{{ templateLabel(selected) }}</h1><p>{{ templateInfo(selected).description }}</p></div>
              <div class="template-author"><FileText :size="15" />{{ selected.path ? t('当前工作区 · 自定义模板') : t('同页 · 内置模板') }}</div>
              <section v-if="multiFile" class="template-structure" :aria-label="t('模板结构')">
                <h2>{{ shape === 'pages' ? t('页面与子页面') : t('文件夹结构') }}<span>{{ t('{0} 项', [fileCount]) }}</span></h2>
                <ul>
                  <li v-for="row in structure" :key="row.key" :style="{ '--depth': row.depth }">
                    <button v-if="row.path" type="button" :class="{ selected: previewPath === row.path }" :aria-current="previewPath === row.path ? 'true' : undefined" @click="previewPath = row.path!">
                      <component :is="row.kind === 'table' ? Table2 : row.home ? Folder : FileText" :size="14" /><span>{{ row.name }}</span>
                    </button>
                    <div v-else class="template-structure-folder"><Folder :size="14" /><span>{{ row.name }}</span></div>
                  </li>
                </ul>
              </section>
              <form @submit.prevent="create">
                <button type="submit" class="template-button template-button-primary template-wide" :disabled="!canAdd"><FilePlus2 :size="17" />{{ busy ? t('正在添加…') : addLabel }}</button>
                <button type="button" class="template-button template-wide" @click="navigate('preview')"><Eye :size="17" />{{ t('预览模板') }}</button>
                <p v-if="initialize" class="template-target"><span>{{ t('添加到「') }}{{ initialize.title }}{{ t('」，保留当前标题和文档属性。') }}</span></p>
                <p v-else-if="multiFile" class="template-target"><span>{{ t('在当前工作区创建一个文件夹，共 {0} 个文件。', [fileCount]) }}</span></p>
                <p v-else class="template-target"><span>{{ t('在当前工作区创建一篇新文档。') }}</span></p>
                <div v-if="fields.length || !initialize" class="template-fields">
                  <h2>{{ t('填写模板信息') }}</h2>
                  <label v-for="key in fields" :key="key">{{ labels[key] ?? key }}<input v-model="values[key]" :aria-label="labels[key] ?? key" :disabled="disabled" required :placeholder="t('填写{0}', [labels[key] ?? key])" /></label>
                  <label v-if="!initialize">{{ pathLabel }}<input v-model="targetPath" required :disabled="disabled" /></label>
                </div>
                <p v-if="missing.length" class="template-hint">{{ t('填写') }}{{ missing.map(key => labels[key] ?? key).join('、') }}{{ t('后即可添加。') }}</p>
                <p v-if="error" class="template-error" role="alert">{{ error }}</p>
              </form>
              <div class="template-about"><h2>{{ t('关于这个模板') }}</h2><p><Check :size="14" />{{ t('添加后可自由编辑内容') }}</p>
                <p v-if="shape === 'pages'"><Check :size="14" />{{ t('子页面以文件夹首页组织，可继续新建子文档') }}</p>
                <p v-else-if="multiFile"><Check :size="14" />{{ t('页面与数据表按文件夹组织，可自由调整') }}</p>
                <p v-else><Check :size="14" />{{ t('以 Markdown 文档保存在工作区') }}</p></div>
              <button v-if="!multiFile" class="template-customize" :disabled="disabled" @click="edit()">{{ selected.path ? t('编辑模板') : t('自定义这个模板') }}<ArrowRight :size="15" /></button>
            </aside>
          </div>
          <p v-if="mode === 'preview'" class="template-library-note">{{ t('模板预览 · 只读，尚未添加到文档') }}</p>
        </template>
      </main>
    </div>
    <Teleport v-for="[id, slot] in previewBlocks.slots" :key="id" :to="slot.element">
      <TemplateBlockPreview v-if="selected" :context="slot.context" :files="templateFiles(selected)" :document-path="previewFile?.path || selected.entry || ''" :values="values" />
    </Teleport>
  </section>
</template>

<style scoped>
.template-library { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; width: 100%; color: var(--text); container-type: inline-size; }
.template-library.is-embedded .template-library-scroll { overflow: visible; }
.template-library.is-embedded .template-library-content { max-width: none; margin: 0; padding: 0 0 24px; }
/* The market header is sticky above an embedded library, so the detail sidebar scrolls normally there. */
.template-library.is-embedded .template-detail-sidebar { position: static; }
.template-init-banner { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; margin-bottom: 18px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); font-size: 13px; color: var(--text); }
.template-embedded-bar { display: flex; align-items: center; justify-content: flex-end; gap: 12px; margin-bottom: 12px; }
.template-library-nav > .template-button { flex-shrink: 0; }
.template-breadcrumb { display: flex; flex: 1; min-width: 0; }
.template-breadcrumb :deep(.breadcrumb) { flex: 1; }
.template-breadcrumb :deep(.breadcrumb > svg) { flex-shrink: 0; display: block; }
.template-breadcrumb-preview :deep(.breadcrumb-current) { flex-shrink: 0; }
.template-library-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.template-library-content { max-width: 1360px; margin: 0 auto; padding: 34px 46px 44px; }
.template-library h1 { margin: 0; font-size: 34px; line-height: 1.4; letter-spacing: -1px; font-weight: 600; overflow-wrap: anywhere; outline: none; }
.template-library h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.template-library p { margin: 0; line-height: 1.7; }
.template-library-hero { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; padding: 6px 0 34px; }
.template-library-hero p { margin: 10px 0 0; font-size: 13px; color: var(--muted); }
.template-search { display: flex; align-items: center; gap: 10px; flex: 0 1 330px; height: 40px; padding: 0 12px; border: 1px solid transparent; border-radius: 10px; color: var(--muted); background: var(--surface); transition: background var(--motion-quick) var(--ease-standard), border-color var(--motion-quick) var(--ease-standard), box-shadow var(--motion-base) var(--ease-standard); }
.template-search:hover { background: var(--hover); }
.template-search:focus-within { border-color: var(--control-border); background: var(--paper); box-shadow: 0 0 0 3px color-mix(in srgb, var(--text) 6%, transparent); }
.template-search input { flex: 1; min-width: 0; padding: 0; border: 0; outline: none; background: transparent; height: 100%; font-size: 13px; }
.template-search input::-webkit-search-cancel-button { display: none; }
.template-search .icon-button { width: 25px; height: 25px; }
.template-browse-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; margin-bottom: 24px; }
.template-browse-toolbar > .template-button { margin-left: auto; }
.template-categories { display: flex; align-items: center; gap: 6px; min-width: 0; }
.template-categories button { height: 30px; padding: 0 13px; border: 1px solid var(--line); border-radius: 999px; background: var(--paper); color: var(--text-secondary); font-size: 12.5px; line-height: 18px; white-space: nowrap; }
.template-categories button:hover:not(.selected) { border-color: var(--control-border); color: var(--text); }
.template-categories button.selected { border-color: var(--text); background: var(--text); color: var(--paper); font-weight: 500; }
.template-collections { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-bottom: 30px; }
.template-collection { position: relative; display: flex; align-items: center; min-height: 148px; padding: 26px 28px; border: 0; border-radius: 14px; text-align: left; overflow: hidden; color: var(--text); isolation: isolate; transition: box-shadow var(--motion-base) var(--ease-standard); }
.template-collection:hover { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 8%, transparent); }
.collection-work { background: radial-gradient(120% 140% at 100% 0%, color-mix(in srgb, #a6b39a 30%, transparent), transparent 60%), color-mix(in srgb, #a6b39a 16%, var(--paper)); }
.collection-life { background: radial-gradient(120% 140% at 100% 0%, color-mix(in srgb, #d1bd93 30%, transparent), transparent 60%), color-mix(in srgb, #d1bd93 15%, var(--paper)); }
.template-collection > div:first-child { position: relative; z-index: 1; }
.template-collection strong { display: block; max-width: 230px; font-size: 20px; line-height: 1.5; font-weight: 600; letter-spacing: -.5px; }
.template-collection span { display: inline-flex; align-items: center; gap: 6px; margin-top: 16px; color: var(--text-secondary); font-size: 12px; font-weight: 500; }
.template-collection span svg { transition: transform var(--motion-base) var(--ease-standard); }
.template-collection:hover span { color: var(--text); }
.template-collection:hover span svg { transform: translateX(3px); }
.template-collection-pages { position: absolute; pointer-events: none; left: 64%; top: 28px; width: 50%; height: 180px; transition: transform var(--motion-base) var(--ease-standard); }
.template-collection:hover .template-collection-pages { transform: translateY(-4px); }
.template-collection-pages :deep(.template-thumbnail) { position: absolute; width: 155px; height: 210px; padding: 0; background: transparent; border: 0; box-shadow: 0 6px 18px -6px rgb(0 0 0 / 14%); transform: rotate(-12deg); }
.template-collection-pages :deep(.template-thumbnail + .template-thumbnail) { left: 84px; top: 20px; transform: rotate(10deg); }
.template-collection-pages :deep(.template-mini-page) { min-height: 340px; }
.template-section { margin-bottom: 40px; }
.template-section-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; padding: 0 2px; }
.template-section-heading > span { color: var(--muted); font-size: 12px; }
.template-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 28px 18px; align-items: start; }
.template-card { display: block; width: 100%; padding: 0; min-width: 0; text-align: left; border: 0; border-radius: 10px; background: transparent; color: var(--text); }
.template-card :deep(.template-thumbnail) { transition: box-shadow var(--motion-base) var(--ease-standard), transform var(--motion-base) var(--ease-standard); }
.template-card:hover :deep(.template-thumbnail) { box-shadow: 0 10px 24px -14px rgb(0 0 0 / 28%), 0 0 0 1px var(--line); transform: translateY(-2px); }
.template-card-caption { display: flex; align-items: flex-start; gap: 8px; padding: 12px 2px 0; }
.template-card-caption > div { flex: 1; min-width: 0; }
.template-card-caption > span { flex-shrink: 0; margin-top: 2px; padding: 0 6px; border-radius: 999px; background: var(--surface); color: var(--muted); font-size: 10.5px; line-height: 18px; }
.template-card-caption strong { display: block; font-size: 13.5px; font-weight: 500; line-height: 22px; overflow-wrap: anywhere; }
.template-card-caption p { margin-top: 2px; color: var(--muted); font-size: 12px; line-height: 1.55; }
.template-button { display: inline-flex; justify-content: center; align-items: center; gap: 7px; padding: 7px 14px; min-height: 34px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); color: var(--text); font-size: 12.5px; font-weight: 500; line-height: 18px; }
.template-button:hover:not(:disabled) { background: var(--surface); border-color: var(--control-border); }
.template-button-primary { background: var(--text); border-color: var(--text); color: var(--paper); }
.template-button-primary:hover:not(:disabled) { background: var(--text-secondary); border-color: var(--text-secondary); }
.template-button:disabled { opacity: .45; }
.template-custom-empty { display: flex; align-items: center; gap: 18px; padding: 24px 26px; border: 1px dashed var(--control-border); border-radius: 12px; color: var(--muted); }
.template-custom-empty > svg { flex-shrink: 0; opacity: .7; }
.template-custom-empty > div { flex: 1; }
.template-custom-empty strong { color: var(--text-secondary); font-size: 13px; font-weight: 500; }
.template-custom-empty p { margin-top: 4px; font-size: 12px; }
.template-empty, .template-no-results { text-align: center; padding: 40px 12px; color: var(--muted); }
.template-no-results { display: grid; justify-items: center; gap: 14px; }
.template-no-results p { font-size: 13px; }
.template-library-note { text-align: center; color: var(--muted); font-size: 11px; padding-top: 8px; }
.template-detail-heading { margin: 4px 0 28px; }
.template-detail-heading > p { margin-top: 9px; font-size: 13px; color: var(--muted); }
.template-detail-layout { display: grid; grid-template-columns: minmax(0, 1fr) 300px; align-items: start; gap: 48px; }
.template-document-stage { --template-tint: #9db7a8; background: color-mix(in srgb, var(--template-tint) 13%, var(--paper)); border: 0; border-radius: 14px; padding: 40px 40px 0; min-width: 0; overflow: hidden; }
.template-document-stage.tone-blue, .template-detail-category.tone-blue { --template-tint: #9aadc2; } .template-document-stage.tone-sand, .template-detail-category.tone-sand { --template-tint: #d7c5a2; } .template-document-stage.tone-lavender, .template-detail-category.tone-lavender { --template-tint: #b2a8c3; }
.template-document-paper { min-height: 720px; padding: 44px 40px 56px; border-radius: 6px 6px 0 0; background: var(--paper); box-shadow: 0 1px 2px rgb(0 0 0 / 4%), 0 12px 32px -16px rgb(0 0 0 / 16%); overflow: hidden; overflow-wrap: anywhere; }
.template-document-paper :deep(.tano-editor) { min-height: 0; }
/* Cover runs full-bleed across the paper; the icon overlaps its lower edge like a page. */
.template-paper-appearance { margin: -44px -40px 18px; }
.template-paper-appearance:not(.has-cover) { margin: -8px 0 10px; }
.template-paper-cover { height: 168px; }
.template-library .template-paper-title { margin: 6px 0 18px; font-size: 28px; line-height: 1.3; font-weight: 700; letter-spacing: -.4px; }
.is-preview .template-library .template-paper-title, .is-preview .template-paper-title { font-size: 34px; }
.template-paper-appearance.has-cover .template-paper-icon { display: block; margin: -30px 0 0 40px; position: relative; line-height: 1; }
.is-preview .template-paper-appearance { margin: -52px -60px 22px; }
.is-preview .template-paper-appearance.has-cover .template-paper-icon { margin-left: 60px; }
.is-preview .template-paper-cover { height: 220px; }
.template-document-paper :deep(.ProseMirror) { min-height: 0; font-size: 13px; line-height: 1.8; padding: 0; }
.template-document-paper :deep(.ProseMirror h1) { font-size: 25px; margin: 0 0 22px; }
.template-document-paper :deep(.ProseMirror h2) { font-size: 17px; margin: 26px 0 12px; }
.template-document-paper :deep(.ProseMirror h3) { font-size: 15px; }
.template-document-paper :deep(.ProseMirror table) { font-size: 12px; }
.template-structure { margin: -6px 0 24px; }
.template-structure h2 { display: flex; align-items: baseline; justify-content: space-between; font-size: 12px; margin-bottom: 8px; }
.template-structure h2 span { color: var(--muted); font-size: 11px; font-weight: 400; }
.template-structure ul { margin: 0; padding: 6px; list-style: none; border-radius: 10px; background: var(--surface); }
.template-structure li { padding-left: calc(var(--depth) * 16px); }
.template-structure button, .template-structure-folder { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 28px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--text-secondary); font-size: 12.5px; text-align: left; }
.template-structure span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.template-structure svg { flex-shrink: 0; color: var(--muted); }
.template-structure button:hover { background: var(--hover); color: var(--text); }
.template-structure button.selected { background: var(--paper); color: var(--text); font-weight: 500; box-shadow: 0 1px 2px rgb(0 0 0 / 6%); }
.template-structure-folder { color: var(--muted); }
.template-preview-files { display: flex; flex-wrap: wrap; gap: 6px; margin: -16px 0 16px; }
.template-preview-files button { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px; border: 0; border-radius: 999px; background: color-mix(in srgb, var(--paper) 55%, transparent); color: var(--text-secondary); font-size: 12px; }
.template-preview-files button:hover { background: var(--paper); color: var(--text); }
.template-preview-files button[aria-pressed='true'] { background: var(--paper); color: var(--text); font-weight: 500; box-shadow: 0 1px 2px rgb(0 0 0 / 6%); }
.template-table-preview h2 { display: flex; align-items: center; gap: 9px; font-size: 22px; line-height: 1.4; margin-bottom: 14px; }
.template-table-preview h2 svg { color: var(--muted); }
.template-table-views { display: flex; gap: 4px; margin-bottom: 12px; border-bottom: 1px solid var(--line); }
.template-table-views span { padding: 6px 10px; color: var(--muted); font-size: 12px; }
.template-table-views span:first-child { color: var(--text); font-weight: 500; box-shadow: inset 0 -2px 0 var(--text); }
.template-table-scroll { overflow-x: auto; }
.template-table-preview table { width: 100%; border-collapse: collapse; font-size: 12px; }
.template-table-preview th, .template-table-preview td { height: 32px; padding: 0 10px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
.template-table-preview th { color: var(--muted); font-weight: 500; }
.template-table-chip { display: inline-block; margin-right: 4px; padding: 0 7px; border-radius: 4px; font-size: 11.5px; line-height: 20px; }
.template-table-preview > p { margin-top: 16px; color: var(--muted); font-size: 12px; }
.template-detail-sidebar { position: sticky; top: 16px; min-width: 0; padding-top: 4px; }
.template-detail-sidebar .template-detail-heading { margin: 0 0 16px; }
.template-detail-category { --template-tint: #9db7a8; display: inline-flex; align-items: center; height: 22px; padding: 0 9px; margin-bottom: 14px; border-radius: 999px; background: color-mix(in srgb, var(--template-tint) 22%, var(--paper)); color: var(--text-secondary); font-size: 11.5px; font-weight: 500; }
.template-detail-sidebar h1 { font-size: 26px; letter-spacing: -.5px; line-height: 1.3; }
.template-detail-sidebar .template-detail-heading p { margin-top: 8px; color: var(--text-secondary); }
.template-author { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; margin: 0 0 24px; }
.template-wide { width: 100%; min-height: 40px; border-radius: 10px; font-size: 13px; margin-bottom: 8px; }
.template-fields { display: grid; gap: 14px; padding-top: 22px; margin-top: 22px; border-top: 1px solid var(--line); }
.template-fields h2 { font-size: 12px; margin-bottom: 2px; }
.template-library label { display: grid; gap: 7px; min-width: 0; font-size: 12px; line-height: 18px; color: var(--text-secondary); }
.template-library input, .template-library textarea { color: var(--text); font-family: inherit; }
.template-fields input, .template-edit-form input, .template-edit-form textarea { width: 100%; min-width: 0; padding: 8px 11px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); font-size: 13px; line-height: 20px; transition: border-color var(--motion-quick) var(--ease-standard), box-shadow var(--motion-base) var(--ease-standard); }
.template-fields input:hover:not(:disabled), .template-edit-form input:hover:not(:disabled), .template-edit-form textarea:hover:not(:disabled) { border-color: var(--control-border); }
.template-fields input:focus-visible, .template-edit-form input:focus-visible, .template-edit-form textarea:focus-visible { outline: none; border-color: var(--control-border); box-shadow: 0 0 0 3px color-mix(in srgb, var(--text) 6%, transparent); }
.template-library button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; }
.template-search input:focus-visible { outline: none; }
.template-hint { margin-top: 12px !important; font-size: 11px; color: var(--muted); }
.template-target { display: flex; gap: 7px; margin-top: 3px !important; font-size: 11px; color: var(--muted); }
.template-target svg { flex-shrink: 0; margin-top: 3px; color: var(--green); }
.template-about { margin-top: 26px; padding-top: 22px; border-top: 1px solid var(--line); }
.template-about h2 { display: flex; align-items: center; gap: 7px; font-size: 13px; }
.template-about p { display: flex; align-items: center; gap: 8px; margin-top: 10px; color: var(--muted); font-size: 12px; }
.template-about p svg { flex-shrink: 0; }
.template-customize { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; margin-top: 22px; padding: 12px 12px; border: 0; border-radius: 10px; color: var(--text-secondary); background: var(--surface); font-size: 12.5px; }
.template-customize svg { transition: transform var(--motion-base) var(--ease-standard); }
.template-customize:hover:not(:disabled) { background: var(--hover); color: var(--text); }
.template-customize:hover:not(:disabled) svg { transform: translateX(2px); }
.template-detail-layout.is-preview { display: block; }
.template-preview-content { max-width: 950px; }
.is-preview .template-document-paper { padding: 52px 60px 64px; }
.template-library-content.template-preview-content { max-width: 950px; }
/* Templates that declare `width: full` are previewed at the width they were laid out for. */
.template-library-content.template-preview-content.is-wide { max-width: 1320px; }
.is-preview .template-document-paper :deep(.ProseMirror) { font-size: 15px; }
.template-edit-form { display: grid; gap: 20px; max-width: 760px; }
.template-edit-form textarea { resize: vertical; min-height: 280px; font-family: var(--font-mono); font-size: 12px; line-height: 1.8; }
.template-edit-form .template-hint { margin-top: -10px !important; }
.template-edit-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.template-error { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--danger); font-size: 12px; padding: 12px 0; }
@container (max-width: 760px) {
  .template-library-content { padding: 28px; }
  .template-library-hero { align-items: flex-start; flex-direction: column; gap: 22px; padding-bottom: 18px; }
  .template-search { flex: none; width: 100%; max-width: 420px; }
  .template-collection { padding: 20px; min-height: 134px; }
  .template-collection strong { font-size: 17px; max-width: 190px; }
  .template-collection-pages { left: 70%; }
  .template-detail-layout { grid-template-columns: minmax(0, 1fr) 235px; gap: 22px; }
  .template-document-stage { padding: 20px 20px 0; }
  .template-document-paper { padding: 24px 20px 36px; }
  .template-paper-appearance { margin: -24px -20px 16px; }
  .template-paper-appearance.has-cover .template-paper-icon { margin-left: 20px; }
  .template-paper-cover { height: 120px; }
  .template-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 600px) {
  .template-library-nav { padding: 0 16px; gap: 8px; }
  .template-breadcrumb :deep(.breadcrumb-workspace) { display: inline-flex; }
  .template-breadcrumb :deep(.breadcrumb-workspace-label) { display: none; }
  .template-library-content { padding: 24px 18px; }
  .template-library h1 { font-size: 25px; }
  .template-library-hero { padding: 8px 0 20px; }
  .template-categories { gap: 24px; max-width: 100%; overflow-x: auto; }
  .template-categories button { padding: 12px 0; }
  .template-collections { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .template-collection { min-height: 124px; }
  .template-collection strong { font-size: 20px; max-width: 230px; }
  .template-collection-pages { left: 64%; }
  .template-detail-layout { display: flex; flex-direction: column; gap: 24px; }
  .template-detail-sidebar { order: -1; width: 100%; }
  .template-about, .template-customize { margin-top: 18px; }
  .template-document-stage { width: 100%; padding: 14px 14px 0; }
  .template-detail-sidebar { position: static; }
  .template-document-paper, .is-preview .template-document-paper { padding: 24px 20px 36px; }
  .is-preview .template-paper-appearance { margin: -24px -20px 16px; }
  .is-preview .template-paper-appearance.has-cover .template-paper-icon { margin-left: 20px; }
  .template-custom-empty { flex-wrap: wrap; padding: 22px; }
  .template-custom-empty > div { min-width: 160px; }
  .template-button { min-height: 38px; }
}
@container (max-width: 420px) {
  .template-grid { grid-template-columns: minmax(0, 1fr); }
  .template-custom-empty > svg { display: none; }
}
@media (prefers-reduced-motion: reduce) { .template-card :deep(.template-thumbnail), .template-collection-pages { transition: none; } }
</style>
