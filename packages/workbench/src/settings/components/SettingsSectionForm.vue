<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { Plus, X } from 'lucide-vue-next';
import { SETTING_STRING_LIST_MAX_ITEMS, type SettingPlatform } from '@tano.page/protocol';
import { t } from '../../i18n/i18n';
import { settingHint } from '../setting-examples';
import type { SettingsPageContext } from '../../runtime';
import type {
  SettingsSectionDefinition,
  SettingsService,
  SettingWriteTarget,
  TrustedSettingDefinition,
} from '../registry';

const props = withDefaults(
  defineProps<{
    section: SettingsSectionDefinition;
    definitions: readonly TrustedSettingDefinition[];
    service: SettingsService;
    context: SettingsPageContext;
    platform: SettingPlatform;
    scopeMode?: 'user' | 'workspaceOverride';
    disabled?: boolean;
    hideHeading?: boolean;
    /** When true, workspace-override indicator and reset button render once in the section header rather than per row. */
    sectionOverride?: boolean;
    sectionOverridden?: boolean;
    sectionNotice?: string;
  }>(),
  {
    scopeMode: 'user',
    disabled: false,
    hideHeading: false,
    sectionOverride: false,
    sectionOverridden: false,
    sectionNotice: undefined,
  },
);

const emit = defineEmits<{
  'reset-section-override': [];
}>();

const revision = ref(0);
const rowErrors = reactive<Record<string, string>>({});
const listDrafts = reactive<Record<string, string>>({});

let unsubscribe: (() => void) | undefined;
watch(
  () => props.service,
  (service) => {
    unsubscribe?.();
    unsubscribe = service.onDidChange(() => {
      revision.value += 1;
    });
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  unsubscribe?.();
});

const visibleDefinitions = computed(() => {
  void revision.value;
  return props.definitions.filter((def) => {
    if (def.deprecated) return false;
    if (def.platforms && !def.platforms.includes(props.platform)) return false;
    if (def.isVisible && !def.isVisible(props.context)) return false;
    return true;
  });
});

function rowHint(def: TrustedSettingDefinition) {
  if (def.capabilityExample) return {
    'data-tooltip': t(def.label),
    'data-tooltip-example': def.capabilityExample,
    'data-tooltip-placement': 'left',
  };
  return def.legacySearchId ? settingHint(def.legacySearchId) : {};
}

function readValue(def: TrustedSettingDefinition): unknown {
  void revision.value;
  try {
    if (def.workspaceOverridable && props.scopeMode === 'user') {
      const inspected = props.service.inspect(def.key);
      return inspected.user !== undefined ? inspected.user : inspected.default;
    }
    return props.service.get(def.key);
  } catch {
    return def.default;
  }
}

function isOverridden(def: TrustedSettingDefinition): boolean {
  void revision.value;
  if (!def.workspaceOverridable || props.sectionOverride) return false;
  try {
    return props.service.inspect(def.key).effectiveFrom === 'workspaceOverride';
  } catch {
    return false;
  }
}

function isRowDisabled(def: TrustedSettingDefinition): boolean {
  void revision.value;
  if (props.disabled) return true;
  if (def.isDisabled?.(props.context)) return true;
  if (def.enabledWhen) {
    try {
      const actual = props.service.get(def.enabledWhen.key);
      if (actual !== def.enabledWhen.equals) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function targetFor(def: TrustedSettingDefinition): SettingWriteTarget {
  if (props.scopeMode === 'workspaceOverride' && def.workspaceOverridable && def.scope === 'user') {
    return 'workspaceOverride';
  }
  return def.scope;
}

function optionsFor(def: TrustedSettingDefinition) {
  void revision.value;
  return def.getOptions ? def.getOptions() : (def.options ?? []);
}

async function writeValue(def: TrustedSettingDefinition, value: unknown) {
  delete rowErrors[def.key];
  try {
    await props.service.set(def.key, value, targetFor(def));
    revision.value += 1;
  } catch (error) {
    rowErrors[def.key] = error instanceof Error ? error.message : String(error);
  }
}

async function resetOverride(def: TrustedSettingDefinition) {
  delete rowErrors[def.key];
  try {
    await props.service.reset(def.key, 'workspaceOverride');
    revision.value += 1;
  } catch (error) {
    rowErrors[def.key] = error instanceof Error ? error.message : String(error);
  }
}

function readStringList(def: TrustedSettingDefinition): string[] {
  const current = readValue(def);
  return Array.isArray(current) ? current.map(String) : [];
}

function addStringListItem(def: TrustedSettingDefinition) {
  const draft = (listDrafts[def.key] ?? '').trim();
  if (!draft) return;
  const current = readStringList(def);
  if (current.length >= SETTING_STRING_LIST_MAX_ITEMS) return;
  listDrafts[def.key] = '';
  void writeValue(def, [...current, draft]);
}

function removeStringListItem(def: TrustedSettingDefinition, index: number) {
  const current = readStringList(def);
  void writeValue(
    def,
    current.filter((_, i) => i !== index),
  );
}
</script>

<template>
  <section
    v-if="visibleDefinitions.length"
    class="settings-section"
    :aria-label="t(section.label)"
  >
    <div v-if="!hideHeading" class="settings-section-header">
      <div class="settings-section-heading">
        <span
          v-if="sectionOverride && sectionOverridden"
          class="settings-override-dot"
          :title="t('已在此工作区覆盖个人设置')"
          aria-hidden="true"
        />
        <h3>{{ t(section.label) }}</h3>
      </div>
      <button
        v-if="sectionOverride && sectionOverridden"
        type="button"
        class="settings-text-button settings-reset-override"
        @click="emit('reset-section-override')"
      >
        {{ t('使用个人设置') }}
      </button>
    </div>
    <p v-if="sectionNotice" class="settings-section-notice" role="note">
      {{ sectionNotice }}
    </p>
    <div class="settings-card" data-surface-role="section">
      <template v-for="def in visibleDefinitions" :key="def.key">
        <template v-if="def.type === 'custom'">
          <slot
            :name="`custom-${def.key}`"
            :definition="def"
            :value="readValue(def)"
            :disabled="isRowDisabled(def)"
            :overridden="scopeMode === 'workspaceOverride' && isOverridden(def)"
            :reset-override="() => resetOverride(def)"
          >
            <div
              v-if="def.component"
              class="settings-custom-block"
              :data-settings-key="def.key"
            >
              <component
                :is="def.component"
                :definition="def"
                :service="service"
                :value="readValue(def)"
                :disabled="isRowDisabled(def)"
              />
            </div>
          </slot>
        </template>

        <div
          v-else
          class="settings-row"
          :class="{ 'settings-row-stacked': def.type === 'text' || def.type === 'string-list' }"
          :data-settings-key="def.key"
          v-bind="rowHint(def)"
        >
          <div class="settings-row-copy">
            <div class="settings-row-label-line">
              <span
                v-if="scopeMode === 'workspaceOverride' && isOverridden(def)"
                class="settings-override-dot"
                :title="t('已在此工作区覆盖个人设置')"
                aria-hidden="true"
              />
              <strong>{{ t(def.label) }}</strong>
              <span
                v-if="def.scope === 'device'"
                class="settings-scope-badge"
                :title="t('仅保存在这台设备，不随账号或工作区同步')"
              >
                {{ t('本设备') }}
              </span>
            </div>
            <p v-if="def.description">{{ t(def.description) }}</p>
            <p v-if="rowErrors[def.key]" class="settings-row-error" role="alert">
              {{ rowErrors[def.key] }}
            </p>
          </div>

          <div class="settings-row-controls">
            <button
              v-if="scopeMode === 'workspaceOverride' && isOverridden(def)"
              type="button"
              class="settings-text-button settings-reset-override"
              @click="resetOverride(def)"
            >
              {{ t('使用个人设置') }}
            </button>

            <button
              v-if="def.type === 'boolean'"
              type="button"
              class="settings-switch"
              :class="{ on: readValue(def) === true }"
              role="switch"
              :aria-checked="readValue(def) === true"
              :aria-label="t(def.label)"
              :disabled="isRowDisabled(def)"
              @click="writeValue(def, readValue(def) !== true)"
            >
              <span />
            </button>

            <select
              v-else-if="def.type === 'select'"
              :value="String(readValue(def) ?? '')"
              :aria-label="t(def.label)"
              :disabled="isRowDisabled(def)"
              @change="writeValue(def, ($event.target as HTMLSelectElement).value)"
            >
              <option
                v-for="option in optionsFor(def)"
                :key="option.value"
                :value="option.value"
              >
                {{ t(option.label) }}
              </option>
            </select>

            <input
              v-else-if="def.type === 'number'"
              type="number"
              class="settings-number-input"
              :value="readValue(def)"
              :min="def.min"
              :max="def.max"
              :step="def.step ?? 1"
              :aria-label="t(def.label)"
              :disabled="isRowDisabled(def)"
              @change="writeValue(def, Number(($event.target as HTMLInputElement).value))"
            />

            <input
              v-else-if="def.type === 'string'"
              type="text"
              :value="String(readValue(def) ?? '')"
              :placeholder="def.placeholder ? t(def.placeholder) : undefined"
              :aria-label="t(def.label)"
              :disabled="isRowDisabled(def)"
              @change="writeValue(def, ($event.target as HTMLInputElement).value)"
            />

            <textarea
              v-else-if="def.type === 'text'"
              rows="3"
              class="settings-textarea"
              :value="String(readValue(def) ?? '')"
              :placeholder="def.placeholder ? t(def.placeholder) : undefined"
              :aria-label="t(def.label)"
              :disabled="isRowDisabled(def)"
              @change="writeValue(def, ($event.target as HTMLTextAreaElement).value)"
            />

            <div v-else-if="def.type === 'color'" class="settings-color-control">
              <input
                type="color"
                :value="String(readValue(def) || '#000000')"
                :aria-label="t(def.label)"
                :disabled="isRowDisabled(def)"
                @change="writeValue(def, ($event.target as HTMLInputElement).value)"
              />
              <input
                type="text"
                class="settings-color-hex"
                :value="String(readValue(def) ?? '')"
                placeholder="#000000"
                maxlength="7"
                :aria-label="t(def.label)"
                :disabled="isRowDisabled(def)"
                @change="writeValue(def, ($event.target as HTMLInputElement).value)"
              />
            </div>

            <div v-else-if="def.type === 'string-list'" class="settings-string-list">
              <div class="settings-string-list-items">
                <span
                  v-for="(item, index) in readStringList(def)"
                  :key="`${index}-${item}`"
                  class="settings-string-list-chip"
                >
                  <span>{{ item }}</span>
                  <button
                    type="button"
                    :disabled="isRowDisabled(def)"
                    :aria-label="t('移除')"
                    @click="removeStringListItem(def, index)"
                  >
                    <X :size="12" />
                  </button>
                </span>
              </div>
              <div class="settings-string-list-add">
                <input
                  v-model="listDrafts[def.key]"
                  type="text"
                  :placeholder="def.placeholder ? t(def.placeholder) : t('输入内容并添加…')"
                  :disabled="isRowDisabled(def) || readStringList(def).length >= SETTING_STRING_LIST_MAX_ITEMS"
                  @keydown.enter.prevent="addStringListItem(def)"
                />
                <button
                  type="button"
                  class="settings-secondary-button"
                  :disabled="isRowDisabled(def) || !(listDrafts[def.key] ?? '').trim() || readStringList(def).length >= SETTING_STRING_LIST_MAX_ITEMS"
                  @click="addStringListItem(def)"
                >
                  <Plus :size="13" />{{ t('添加') }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>
  </section>
</template>
