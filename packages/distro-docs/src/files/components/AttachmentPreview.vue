<script setup lang="ts">
import PreviewSkeleton from './PreviewSkeleton.vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import { computed, defineAsyncComponent, ref, shallowRef, watch } from 'vue';
import type { FileEntry } from '@tano.page/protocol';
import { basename, fileHandlers, isEditableCodePath } from '@tano.page/protocol';
import { codePreviewTokens } from '@tano.page/editor/code-preview';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { csvPreview, verifyPreviewBytes } from '@tano.page/workspace/files/file-preview';
import PdfPreview from './PdfPreview.vue';
import ImagePreview from './image/ImagePreview.vue';
import { nativeAttachments } from '@tano.page/workspace/files/attachments';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import type { AttachmentStatusUpdate } from '@tano.page/workspace/files/attachment-status';
const OfficePreview = defineAsyncComponent({ loader: () => import('./OfficePreview.vue'), loadingComponent: PreviewSkeleton, delay: 0 });

const props = defineProps<{ file?: FileEntry; url: string | null; workspaceId?: string; controlsTarget?: string; readOnly?: boolean; statusManaged?: boolean }>();
const emit = defineEmits<{ status: [update: AttachmentStatusUpdate]; editSource: [file: FileEntry] }>();
const canEditCode = computed(() =>
  isFeatureEnabled('codeFileEditing') &&
  !!props.file &&
  props.file.kind === 'file' &&
  isEditableCodePath(props.file.path) &&
  props.file.size <= 2 * 1024 * 1024 &&
  !props.readOnly &&
  !props.file.readOnly,
);
const runtime = useWorkbenchRuntime();
const { adapter } = runtime;
const attachments = runtime.attachments ?? (runtime.native && adapter.mode === 'desktop' ? nativeAttachments : undefined);
const text = ref('');
const loading = ref(false);
const mediaLoading = ref(false);
const error = ref('');
const failed = ref(false);
const handler = computed(() => fileHandlers.resolve(props.file?.path ?? ''));
const type = computed(() => handler.value.preview);
const pdfBytes = ref<Uint8Array>();
const officeBytes = shallowRef<Uint8Array>();
const spreadsheetSave = computed(() => {
  const workspaceId = props.workspaceId, path = props.file?.path;
  if (!workspaceId || !path || props.readOnly || props.file?.readOnly || !attachments?.writeSpreadsheet) return undefined;
  return (bytes: Uint8Array, expected: string) => attachments.writeSpreadsheet!(workspaceId, path, bytes, expected);
});
const spreadsheetRead = computed(() => {
  const workspaceId = props.workspaceId, path = props.file?.path;
  return workspaceId && path && attachments?.readAttachment ? () => attachments.readAttachment!(workspaceId, path) : undefined;
});
const mediaUrl = ref('');
const csv = computed(() => type.value === 'csv' ? csvPreview(text.value, props.file?.path ?? '') : null);
const json = computed(() => {
  if (type.value !== 'json' || !text.value) return { content: text.value, error: '' };
  try { return { content: JSON.stringify(JSON.parse(text.value), null, 2), error: '' }; }
  catch (reason) { return { content: text.value, error: String(reason) }; }
});
const tokens = computed(() => codePreviewTokens(type.value === 'json' ? json.value.content : text.value,
  props.file?.path.split('.').at(-1)?.toLowerCase() ?? ''));
// Writable spreadsheets own their live buffer. Their own saves must not remount the
// editor on every filesystem notification; the save path reads/merges the latest bytes.
const liveSpreadsheet = computed(() => !!spreadsheetSave.value && /\.xlsx?$/i.test(props.file?.path ?? ''));
watch([() => props.workspaceId, () => props.file?.id, () => props.file?.path, liveSpreadsheet,
  () => liveSpreadsheet.value ? undefined : props.file?.modified,
  () => liveSpreadsheet.value ? undefined : props.file?.size,
  () => liveSpreadsheet.value ? undefined : props.file?.contentHash,
  () => liveSpreadsheet.value ? undefined : props.url], async (_next, _old, onCleanup) => {
  let current = true;
  const controller = new AbortController();
  let objectUrl = '';
  onCleanup(() => { current = false; controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); });
  text.value = error.value = '';
  failed.value = false;
  loading.value = false;
  mediaLoading.value = false;
  pdfBytes.value = undefined; officeBytes.value = undefined; mediaUrl.value = '';
  const file = props.file;
  const kind = type.value;
  const mime = handler.value.mimeType;
  if (file && (kind === 'audio' || kind === 'video')) { mediaLoading.value = !!props.url; return; }
  if (!file || !['text', 'csv', 'json', 'code', 'pdf', 'office', 'image'].includes(kind)) return;
  const limit = (kind === 'pdf' || kind === 'image' || kind === 'office' ? 50 : 2) * 1024 * 1024;
  if (file.size > limit) { error.value = t('文件较大，请导出后查看。'); return; }
  loading.value = true;
  try {
    if (kind === 'office' && /\.pptx?$/i.test(file.path)) {
      throw new Error(t('请在插件中启用系统插件「演示文稿预览」，然后重新打开文件。'));
    }
    if (kind === 'office' && /\.docx?$/i.test(file.path)) {
      throw new Error(t('请在插件中启用系统插件「Word 文档预览」，然后重新打开文件。'));
    }
    let bytes: Uint8Array;
    if (attachments?.readAttachment && props.workspaceId) {
      bytes = await attachments.readAttachment(props.workspaceId, file.path);
    } else if (props.url) {
      const response = await fetch(props.url, { signal: controller.signal });
      if (!response.ok) throw new Error(t('无法读取附件'));
      bytes = new Uint8Array(await response.arrayBuffer());
    } else if (kind === 'office') throw new Error(t('无法读取附件'));
    else bytes = new TextEncoder().encode((await adapter.read(file.path)).content);
    if (!current) return;
    if (bytes.byteLength > limit) throw new Error(t('文件较大，请导出后查看。'));
    verifyPreviewBytes(bytes, kind, mime);
    if (kind === 'office') officeBytes.value = bytes;
    else if (kind === 'pdf') pdfBytes.value = bytes;
    else if (kind === 'image') {
      objectUrl = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: mime }));
      mediaUrl.value = objectUrl;
      mediaLoading.value = true;
    } else {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (content.includes('\0')) throw new Error(t('此文件暂不支持预览。'));
      text.value = content;
    }
  } catch (reason) {
    if (current) error.value = reason instanceof Error ? reason.message : t('无法读取附件');
  } finally { if (current) loading.value = false; }
}, { immediate: true });
</script>

<template>
  <main class="attachment-preview" :class="{ 'attachment-reader': type === 'pdf' || type === 'office' || type === 'image' }" :aria-label="t('附件预览')">
    <p v-if="!file" role="status">{{ t('文件已移动或删除。') }}</p>
    <PreviewSkeleton v-else-if="loading" :path="file.path" :controls="!controlsTarget" />
    <p v-else-if="error" role="status">{{ error }}</p>
    <template v-else-if="type === 'csv' && csv">
      <div v-if="canEditCode" class="attachment-code-actions">
        <button type="button" class="attachment-edit-source-btn" @click="emit('editSource', file)">
          {{ t('编辑源码') }}
        </button>
      </div>
      <p v-if="csv.error" role="alert">{{ csv.error }}</p>
      <p v-if="csv.truncated" role="status">{{ t('预览仅显示前 500 行、100 列。') }}</p>
      <table :aria-label="t('CSV 预览')"><tbody><tr v-for="(row, index) in csv.rows" :key="index"><th scope="row">{{ index + 1 }}</th><td v-for="(cell, column) in row" :key="column">{{ cell }}</td></tr></tbody></table>
    </template>
    <template v-else-if="type === 'json' || type === 'code'">
      <div v-if="canEditCode" class="attachment-code-actions">
        <button type="button" class="attachment-edit-source-btn" @click="emit('editSource', file)">
          {{ t('编辑源码') }}
        </button>
      </div>
      <p v-if="json.error" role="alert">{{ json.error }}</p>
      <pre><code><span v-for="(token, index) in tokens" :key="index" :class="token.className">{{ token.text }}</span></code></pre>
    </template>
    <template v-else-if="type === 'text'">
      <div v-if="canEditCode" class="attachment-code-actions">
        <button type="button" class="attachment-edit-source-btn" @click="emit('editSource', file)">
          {{ t('编辑源码') }}
        </button>
      </div>
      <pre>{{ text }}</pre>
    </template>
    <ImagePreview
      v-else-if="type === 'image' && mediaUrl && !failed"
      :src="mediaUrl"
      :alt="basename(file.path)"
      :path="file.path"
      :loading="mediaLoading"
      @load="mediaLoading = false"
      @error="failed = true; mediaLoading = false"
    />
    <div v-else-if="(type === 'video' || type === 'audio') && url && !failed" class="attachment-media" :aria-busy="mediaLoading">
      <PreviewSkeleton v-if="mediaLoading" :path="file.path" />
      <component :is="type" v-show="!mediaLoading" :key="url" :src="url" controls preload="metadata" @loadedmetadata="mediaLoading = false" @error="failed = true; mediaLoading = false" />
    </div>
    <PdfPreview v-else-if="type === 'pdf' && pdfBytes" :bytes="pdfBytes" :controls-target="controlsTarget" />
    <OfficePreview v-else-if="type === 'office' && officeBytes" :bytes="officeBytes" :path="file.path" :controls-target="controlsTarget" :controls="!controlsTarget" :draft-key="`${workspaceId}:${file.id}`" :save="spreadsheetSave" :read-latest="spreadsheetRead" :status-managed="statusManaged" @status="emit('status', $event)" />
    <p v-else role="status">{{ failed ? t('附件暂不可用，可导出后查看。') : t('此文件暂不支持预览。') }}</p>
  </main>
</template>

<style scoped>
.attachment-preview { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 24px; color: var(--text); }
.attachment-preview.attachment-reader { display: flex; flex-direction: column; overflow: hidden; padding: 0; }
.attachment-code-actions { display: flex; justify-content: flex-end; margin-bottom: 12px; }
.attachment-edit-source-btn { border: 1px solid var(--line); background: var(--surface); color: var(--text); border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.attachment-edit-source-btn:hover { background: var(--hover); }
.attachment-reader > p { padding: 16px 24px; }
.attachment-reader > .preview-skeleton:not(.preview-skeleton-excel) { box-sizing: border-box; padding: 24px; overflow: hidden; }
pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 14px/1.7 var(--font-mono); }
table { border-collapse: collapse; font-size: 13px; } th, td { border: 1px solid var(--line); padding: 6px 12px; text-align: left; white-space: pre-wrap; min-width: 50px; max-width: 400px; overflow-wrap: anywhere; } th { color: var(--muted); font-weight: normal; }
.token.comment { color: var(--muted); } .token.keyword, .token.boolean { color: #a35ac9; } .token.string { color: #418450; } .token.number, .token.function { color: #387bb2; }
img, video { display: block; max-width: 100%; max-height: 100%; margin: 0 auto; object-fit: contain; }
audio { display: block; width: min(100%, 480px); }
iframe { display: block; width: 100%; height: 100%; min-height: 200px; border: 0; }
p { color: var(--muted); font-size: 14px; }
@media (max-width: 640px) { .attachment-preview { padding: 16px; } }
</style>
