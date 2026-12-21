<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { resolveCompositionSession } from '@tano.page/workbench/distro/composition';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';
import { native } from '@tano.page/workspace/adapter';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import type { SeedInstallation, SeedReview } from '@tano.page/workbench/seed';
import { seedStorage } from './seed-profiles';
import CompositionCenter from './CompositionCenter.vue';

const session = resolveCompositionSession()!;
const { open, error } = session;
const contributions = useWorkbenchContributions();
const hasView = computed(() => session.enabled.includes('tano.workspace') ||
  contributions.entries('views').some(view => view.home));
watch([session.restoring, () => session.revision?.hash], () => {
  if (!session.restoring.value && session.selection.home && !hasView.value) session.open.value = true;
}, { immediate: true, flush: 'post' });
const mounted = ref(false);
watch(hasView, value => { if (value) mounted.value = true; }, { immediate: true });
const Workbench = native
  ? defineAsyncComponent(() => import('../WorkspaceShell.vue'))
  : defineAsyncComponent(() => import('@tano.page/distro-docs'));
const goal = ref('');
const seed = ref<HTMLElement>();
const seedOpen = ref(false);
const installations = shallowRef<readonly SeedInstallation[]>([]);
let inspection = 0;
async function refreshInstallations() {
  const request = ++inspection;
  try {
    const store = seedStorage(localStorage, session.revision?.hash ?? 'initial');
    const records = isFeatureEnabled('strongBootstrap') && store.getItem('tano.seed.v1.modules')
      ? await import('@tano.page/workbench/seed').then(api => api.readSeedInstallations(store)) : [];
    if (request !== inspection) return;
    installations.value = records;
    session.setInstallations(records);
  } catch (cause) {
    if (request !== inspection) return;
    installations.value = [];
    session.setInstallations([]);
    error.value = String(cause);
  }
}
function invalidate(event: StorageEvent) {
  if (!event.key || event.key.startsWith('tano.seed.v1.')) void refreshInstallations();
}
window.addEventListener('storage', invalidate);
watch(open, active => { if (active) void refreshInstallations(); });
void refreshInstallations();
let disposeSeed: (() => void) | undefined;
function closeSeed() {
  disposeSeed?.();
  disposeSeed = undefined;
  seedOpen.value = false;
}
watch(() => session.revision?.hash, () => {
  if (seedOpen.value) { closeSeed(); open.value = true; }
  void refreshInstallations();
}, { flush: 'sync' });
function back() {
  closeSeed();
  void refreshInstallations();
}
async function generate(review?: SeedReview) {
  try {
    const api = await import('@tano.page/workbench/seed');
    if (!seed.value) return;
    seedOpen.value = true;
    open.value = false;
    const hash = session.revision?.hash;
    const excluded = Object.entries(session.selection.modules)
      .filter(([id, enabled]) => !enabled && !['agent.suite', 'agent.chat'].includes(id)).map(([id]) => id);
    disposeSeed = api.mountSeed(seed.value, review ? undefined : goal.value.trim(), review, {
      hash: hash ?? 'initial', excluded,
      current: () => !session.busy.value && session.revision?.hash === hash,
      verify: async () => (await session.store.read())?.hash === hash,
    }, seedStorage(localStorage, hash ?? 'initial'));
  } catch (cause) {
    closeSeed();
    error.value = String(cause);
  }
}
onBeforeUnmount(() => {
  inspection++;
  window.removeEventListener('storage', invalidate);
  closeSeed();
});
</script>

<template>
  <!-- Retain the sandbox browsing context while the first view loads or the last one closes. -->
  <div data-sandbox-parking style="position: fixed; inset: 0; pointer-events: none" />
  <div v-if="mounted" v-show="hasView && !seedOpen" style="display: contents"><Workbench /></div>
  <main v-if="!hasView && !seedOpen" class="composition-home" :aria-label="t('空白首页')">
    <section>
      <h1>{{ t('同页') }}</h1>
      <p>{{ t('从一个工具开始，或选择一组常用功能。') }}</p>
      <form v-if="isFeatureEnabled('strongBootstrap')" @submit.prevent="generate()">
        <input v-model="goal" required :placeholder="t('描述你想要的工具')" :aria-label="t('描述你想要的工具')" />
        <button type="submit">{{ t('交给 Agent') }}</button>
      </form>
      <button class="choose" type="button" @click="open = true">{{ t('选择套件与模块') }}</button>
      <small v-if="!native">{{ t('浏览器演示 · 档案与内容仅保存在当前浏览器') }}</small>
    </section>
  </main>
  <div v-if="!open && !seedOpen" class="manage">
    <button v-if="isFeatureEnabled('strongBootstrap')" type="button" data-seed-recovery
      @click="goal = ''; generate()">{{ t('种子工作台与恢复') }}</button>
    <button v-if="hasView" type="button" @click="open = true">{{ t('组合') }}</button>
  </div>
  <section v-show="seedOpen" class="seed-page">
    <button type="button" @click="back">{{ t('返回工作台') }}</button>
    <div ref="seed" />
  </section>
  <p v-if="error && !open" role="alert" class="manage">{{ error }}</p>
  <CompositionCenter v-if="open" :session="session" :installations="installations" @review="generate" />
</template>

<style scoped>
.composition-home,.seed-page { position: absolute; inset: 0; background: var(--surface); color: var(--text); }
.composition-home { display: grid; place-items: center; text-align: center; }
.composition-home section { width: min(90vw,540px); }
.composition-home h1 { margin: 0; letter-spacing: .1em; font-size: 36px; }
.composition-home p,small { opacity: .67; display: block; margin: 14px 0; }
form { display: flex; gap: 8px; border: 1px solid var(--border); border-radius: 14px; margin: 24px 0 12px; padding: 8px; }
input { min-width: 0; flex: 1; background: transparent; border: 0; color: inherit; padding-left: 10px; }
button,p.manage { cursor: pointer; border-radius: 9px; padding: 8px 14px; color: var(--text); background: var(--surface); border: 1px solid var(--border); }
form button,.choose { background: var(--accent); color: var(--accent-contrast,#fff); }
.manage { position: fixed; z-index: 50; right: 12px; bottom: 12px; }
div.manage { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; pointer-events: none; }
div.manage > button { pointer-events: auto; }
p.manage { bottom: 110px; margin: 0; cursor: auto; max-width: min(420px,90vw); overflow-wrap: anywhere; }
.seed-page { z-index: 55; padding: 16px; overflow: auto; }
</style>
