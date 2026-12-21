<script setup lang="ts">
import { computed } from 'vue';
import { ChevronRight } from 'lucide-vue-next';
import type { UiTreeNode } from '@tano.page/protocol/ui-tree';
import { t } from '@tano.page/workbench/i18n/i18n';

/** One flat row of the semantic tree (the list itself is flattened by the inspector). */
const props = defineProps<{
  node: UiTreeNode;
  depth: number;
  expandable: boolean;
  expanded: boolean;
  selected: boolean;
  hovered: boolean;
  focused: boolean;
  dimmed: boolean;
}>();

const emit = defineEmits<{
  select: [];
  toggle: [];
  drill: [];
}>();

const shortId = computed(() => {
  const id = props.node.id;
  if (id.length <= 28) return id;
  return `${id.slice(0, 16)}…${id.slice(-8)}`;
});

const isActive = computed(() => props.node.state?.active === true || props.node.state?.focused === true);
const isDirty = computed(() => props.node.state?.dirty === true);
const countHint = computed(() => {
  const s = props.node.state;
  if (!s) return '';
  if (typeof s.available === 'number') return `${s.available} 项`;
  if (typeof s.count === 'number') return `${s.count}`;
  if (typeof s.tabCount === 'number') return `${s.tabCount} 标签`;
  if (typeof s.rows === 'number') return `${s.rows} 行`;
  return '';
});
</script>

<template>
  <div
    class="autp-row"
    role="treeitem"
    :aria-level="depth + 1"
    :aria-expanded="expandable ? expanded : undefined"
    :aria-selected="selected"
    :data-node-id="node.id"
    :class="{ selected, hovered, dimmed }"
    :style="{ '--depth': depth }"
    @click="emit('select')"
    @dblclick="expandable && emit('toggle')"
  >
    <span
      class="autp-twisty"
      :class="{ open: expanded, hidden: !expandable }"
      aria-hidden="true"
      @click.stop="expandable && emit('toggle')"
    >
      <ChevronRight :size="12" :stroke-width="2.25" />
    </span>
    <span class="autp-kind">{{ node.kind }}</span>
    <span v-if="node.label" class="autp-label">{{ node.label }}</span>
    <span class="autp-id">#{{ shortId }}</span>
    <span v-if="selected && node.ref" class="autp-eq">== {{ node.ref }}</span>

    <span class="autp-chips">
      <span v-if="focused" class="autp-chip chip-focus">focus</span>
      <span v-else-if="isActive" class="autp-chip chip-active">active</span>
      <span v-if="isDirty" class="autp-chip chip-dirty">dirty</span>
      <span v-if="countHint" class="autp-chip">{{ countHint }}</span>
      <span v-if="node.actions?.length" class="autp-chip">{{ node.actions.length }} act</span>
      <span v-if="node.untrustedSource" class="autp-chip chip-plugin">plugin</span>
      <button
        v-if="node.hasMore"
        type="button"
        class="autp-chip autp-chip-button"
        :data-tooltip="t('按需下钻，以此节点为根重新加载')"
        @click.stop="emit('drill')"
      >
        {{ t('⋯ 下钻') }}
      </button>
    </span>
  </div>
</template>

<style scoped>
.autp-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px 0 calc(var(--depth) * 14px + 4px);
  cursor: default;
  white-space: nowrap;
  user-select: none;
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 12px;
  color: var(--text, #37352f);
}
.autp-row.hovered {
  background: var(--autp-hover);
}
.autp-row.selected {
  background: var(--autp-selected);
}
.autp-row.dimmed {
  opacity: 0.38;
}
.autp-twisty {
  width: 14px;
  height: 14px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: -2px;
  color: var(--muted, #6e6d6a);
  transition: transform 120ms ease;
}
.autp-twisty.open {
  transform: rotate(90deg);
}
.autp-twisty.hidden {
  visibility: hidden;
}
.autp-kind {
  flex: none;
  color: var(--syntax-purple, #8653a8);
}
.autp-label {
  min-width: 0;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: var(--font-ui-system, system-ui, sans-serif);
  color: var(--text, #37352f);
}
.autp-id {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--syntax-blue, #1766ba);
  opacity: 0.85;
}
.autp-eq {
  flex: none;
  color: var(--muted, #6e6d6a);
}
.autp-chips {
  margin-left: auto;
  padding-left: 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.autp-chip {
  display: inline-flex;
  align-items: center;
  height: 15px;
  padding: 0 4px;
  border: 1px solid var(--autp-line);
  border-radius: 3px;
  background: var(--paper, #fff);
  color: var(--muted, #6e6d6a);
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 10px;
  line-height: 1;
}
.chip-focus {
  color: var(--syntax-teal, #087c69);
  border-color: color-mix(in srgb, var(--syntax-teal, #087c69) 45%, transparent);
}
.chip-active {
  color: var(--syntax-blue, #1766ba);
  border-color: color-mix(in srgb, var(--syntax-blue, #1766ba) 40%, transparent);
}
.chip-dirty {
  color: var(--warning, #805c20);
  border-color: color-mix(in srgb, var(--warning, #805c20) 40%, transparent);
}
.chip-plugin {
  color: var(--syntax-purple, #8653a8);
}
.autp-chip-button {
  cursor: pointer;
  font-family: var(--font-ui-system, system-ui, sans-serif);
}
.autp-chip-button:hover {
  color: var(--text, #37352f);
  border-color: var(--control-border, #d3d2ce);
}
</style>
