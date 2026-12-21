import { computed, inject } from 'vue';
import type { Ref } from 'vue';
import { defaultShortcutBindings, shortcutKeys } from '@tano.page/workbench/shell/navigation/shortcuts';
import type { ShortcutBindings, ShortcutId } from '@tano.page/workbench/shell/navigation/shortcuts';

export function useFormattingShortcuts() {
  const bindings = inject<Ref<ShortcutBindings> | null>('tano-shortcut-bindings', null);
  return computed(() => Object.fromEntries(['bold', 'italic', 'code', 'strikethrough'].map(id =>
    [id, shortcutKeys((bindings?.value ?? defaultShortcutBindings)[id as ShortcutId]).join(',')])));
}
