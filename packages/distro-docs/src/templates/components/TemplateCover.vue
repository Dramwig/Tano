<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { documentCoverPreset } from '@tano.page/workspace/documents/document-cover-gallery';
import { documentCovers } from '@tano.page/workspace/documents/document-appearance';

/** Template covers are gallery presets; offline the preset's gradient shows instead. */
const props = defineProps<{ cover: string }>();
const preset = computed(() => documentCoverPreset(props.cover));
const solid = computed(() => documentCovers.find((item) => item.value === props.cover)?.background);
const failed = ref(false);
watch(() => props.cover, () => (failed.value = false));
const image = computed(() => (failed.value ? undefined : preset.value?.image));
</script>

<template>
  <div class="template-cover" :style="{ background: preset?.background ?? solid ?? 'var(--surface)' }" aria-hidden="true">
    <img v-if="image" :src="image" alt="" loading="lazy" referrerpolicy="no-referrer" :style="{ objectPosition: preset?.objectPosition }" @error="failed = true" />
  </div>
</template>

<style scoped>
.template-cover { position: relative; overflow: hidden; }
.template-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
</style>
