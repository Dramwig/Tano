<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import type { SeedInstallation, SeedReview } from '@tano.page/workbench/seed';
import type { CompositionSession, InstalledModuleChoice } from '@tano.page/workbench/distro/composition';
import { computed, shallowRef, watch } from 'vue';

const props = defineProps<{
  records: readonly SeedInstallation[];
  choices: readonly InstalledModuleChoice[];
  session: CompositionSession;
  busy: boolean;
}>();
const emit = defineEmits<{
  review: [review: SeedReview];
  prefer: [id: string, value: string];
}>();
const byId = computed(() => new Map(props.choices.map(choice => [choice.id, choice])));
interface ChoiceRevision { revision: number; value: string }
const revisions = shallowRef(new Map<string, ChoiceRevision[]>());
const historyError = shallowRef('');
const choiceLabel = (value?: boolean) => value === undefined ? t('跟随种子') : value ? t('希望启用') : t('希望停用');
watch([() => props.session.revision, () => props.records], async ([head, records], _, cleanup) => {
  let cancelled = false;
  cleanup(() => { cancelled = true; });
  revisions.value = new Map();
  historyError.value = '';
  if (!head) return;
  const entries = new Map<string, ChoiceRevision[]>();
  try {
    let version: typeof props.session.revision = head;
    for (let remaining = 20; remaining > 0 && version && !cancelled; remaining--) {
      const profile = version.document.profiles.find(item => item.id === head.current.id);
      if (!profile) break;
      for (const record of records) {
        if (!Object.hasOwn(profile.selection.modules, record.id)) continue;
        const list = entries.get(record.id) ?? [];
        list.push({ revision: version.document.revision, value: choiceLabel(profile.selection.modules[record.id]) });
        entries.set(record.id, list);
      }
      if (!version.document.previousHash || remaining === 1) break;
      version = await props.session.store.read(version.document.previousHash);
    }
    if (!cancelled) revisions.value = entries;
  } catch (cause) { if (!cancelled) historyError.value = String(cause); }
}, { immediate: true });
function review({ id, digest }: SeedInstallation, operation: SeedReview['operation']) {
  emit('review', { id, digest, operation });
}
function label(decision: string) {
  return ({ approved: t('批准安装'), rollback: t('回滚'), enable: t('启用'), disable: t('停用') } as Record<string, string>)[decision] ?? decision;
}
</script>

<template>
  <section v-if="records.length" :aria-label="t('Agent 生成的模块')">
    <h2>{{ t('Agent 生成的模块') }}</h2>
    <p>{{ t('档案只保存偏好。安装版本和授权由种子工作台管理，导入档案不会运行代码。') }}</p>
    <p v-if="historyError" role="alert">{{ historyError }}</p>
    <article v-for="item in records" :key="item.id">
      <strong>{{ item.id }} · {{ item.version }}</strong>
      <small>{{ t('种子选择') }} · {{ item.enabled ? t('启用') : t('停用') }} · {{ t('沙箱') }}</small>
      <code>{{ item.digest }}</code>
      <label v-if="byId.has(item.id)">{{ t('档案偏好') }}
        <select :disabled="busy"
          :value="byId.get(item.id)?.preference === undefined ? 'follow' : byId.get(item.id)?.preference ? 'on' : 'off'"
          @change="emit('prefer', item.id, ($event.target as HTMLSelectElement).value)">
          <option value="follow">{{ t('跟随种子') }}</option>
          <option value="on">{{ t('希望启用') }}</option>
          <option value="off">{{ t('希望停用') }}</option>
        </select>
      </label>
      <div class="actions">
        <button :disabled="busy || !item.enabled" @click="review(item, 'open')">{{ t('在种子工作台打开') }}</button>
        <button :disabled="busy" @click="review(item, 'toggle')">{{ item.enabled ? t('申请停用') : t('申请启用') }}</button>
        <button :disabled="busy || !item.enabled || !item.canRollback" @click="review(item, 'rollback')">{{ t('申请回滚') }}</button>
      </div>
      <details>
        <summary>{{ t('审批与启停历史（{0}）', [item.history.length]) }}</summary>
        <ol>
          <li v-for="(event, i) in [...item.history].reverse()" :key="i">
            {{ new Date(event.time).toLocaleString() }} · {{ label(event.decision) }}
            <small>{{ event.committed ? t('已提交') : t('未提交') }} · {{ event.reason }}</small>
            <small v-if="event.permissions?.length">{{ t('申请能力') }} · {{ event.permissions.join('、') }}</small>
            <code>{{ event.digest }}</code>
          </li>
        </ol>
        <template v-if="revisions.has(item.id)">
          <p>{{ t('本档案最近 20 个版本中保存的偏好') }}</p>
          <small v-for="entry in revisions.get(item.id)" :key="entry.revision">{{ t('版本') }} {{ entry.revision }} · {{ entry.value }}</small>
        </template>
      </details>
    </article>
  </section>
</template>

<style scoped>
article { border-block: 1px solid var(--border); padding: 12px 0; overflow-wrap: anywhere; }
h2 { font-size: 16px; }
p,small,code { display: block; font-size: 12px; opacity: .77; margin: 6px 0; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0; }
button,select { cursor: pointer; background: var(--surface); color: inherit; border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; }
button:disabled { opacity: .5; cursor: default; }
summary { cursor: pointer; }
</style>
