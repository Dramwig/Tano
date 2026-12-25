<script setup lang="ts">
import { useWindowContext } from '@tano.page/workbench/windows/context';
const { window, document } = useWindowContext();
const IntersectionObserver = (window as Window & typeof globalThis).IntersectionObserver;
import { computed, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
import type { FileEntry } from '@tano.page/protocol';
import WorkspaceIcon from '../../workspace/components/WorkspaceIcon.vue';
import ResourceIcon from '../../files/components/ResourceIcon.vue';
import { FILE_ICON_SIZES } from '@tano.page/workbench/file-icons/registry';
import type { FileIconResource } from '@tano.page/workbench/file-icons/types';

const props = withDefaults(defineProps<{
  file: FileEntry;
  /** Undefined means unopened; an empty string explicitly removes the icon. */
  icon?: string;
  fallback?: Component;
  /** Folder-home documents retain the folder's identity and expansion state. */
  resource?: FileIconResource;
  load?: (file: FileEntry, signal: AbortSignal) => Promise<string>;
  size?: number;
  strokeWidth?: number;
}>(), {
  size: FILE_ICON_SIZES.directory,
  strokeWidth: 1.6,
});
const host = ref<HTMLElement>();
const visible = ref(false);
const savedIcon = ref('');
const currentIcon = computed(() => props.icon ?? savedIcon.value);
let observer: IntersectionObserver | undefined;

watch([
  () => props.file.id, () => props.file.path, () => props.file.modified, () => props.file.size,
  () => props.icon, () => props.load, visible,
], async (_, previous, cleanup) => {
  const controller = new AbortController();
  cleanup(() => controller.abort());
  if (previous && props.file.id !== previous[0]) savedIcon.value = '';
  if (props.icon !== undefined) { savedIcon.value = props.icon; return; }
  if (!visible.value || !props.load) return;
  try {
    const value = await props.load(props.file, controller.signal);
    if (!controller.signal.aborted) savedIcon.value = value;
  } catch {
    // A failed decorative read must not block navigation or surface a save error.
    if (!controller.signal.aborted) savedIcon.value = '';
  }
}, { immediate: true });

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') { visible.value = true; return; }
  observer = new IntersectionObserver(entries => {
    visible.value = entries.some(entry => entry.isIntersecting);
  });
  if (host.value) observer.observe(host.value);
});
onBeforeUnmount(() => observer?.disconnect());

</script>

<template>
  <span ref="host" class="document-file-icon" :style="{ width: `${size}px`, height: `${size}px` }" aria-hidden="true">
    <WorkspaceIcon v-if="currentIcon" :icon="currentIcon" :size="size" :stroke-width="strokeWidth" />
    <component v-else-if="fallback" :is="fallback" :size="size" :stroke-width="strokeWidth" />
    <ResourceIcon v-else :path="resource?.path ?? file.path" :name="resource?.name ?? (resource ? undefined : file.name)"
      :kind="resource?.kind ?? file.kind" :expanded="resource?.expanded" :folder-home="resource?.folderHome" :size="size" />
  </span>
</template>

<style>
.document-file-icon { display: grid; place-items: center; flex-shrink: 0; width: 16px; height: 16px; border-radius: 3px; overflow: hidden; }
</style>
