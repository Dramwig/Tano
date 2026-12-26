<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from 'vue';
import { micromark } from 'micromark';
import { t } from '@tano.page/workbench/i18n';
import { pluginPermissionLabels } from '@tano.page/workbench/plugins/permissions';
import { pluginCatalogHttps, type PluginCatalogRelease, type PluginPublisher } from '@tano.page/protocol/plugin-catalog';
import type { InstalledObjectPlugin } from '@tano.page/workbench/plugins/workspace-plugins';
import PluginChangeSummary from '../components/PluginChangeSummary.vue';
import { sameCatalogRelease } from './marketplace-items';

const props = defineProps<{
  release: PluginCatalogRelease;
  publisher?: PluginPublisher;
  installed?: InstalledObjectPlugin;
  workspace?: string;
}>();
const permissions = computed(() => props.release.manifest.manifestVersion === 2 ? props.release.manifest.permissions : []);
const readme = computed(() => safeMarkdown(props.release.readme ?? ''));
const notes = computed(() => safeMarkdown(props.release.notes));

function safeMarkdown(text: string): string {
  // The parser excludes raw HTML and dangerous protocols. Strip remote media
  // and constrain navigation before putting the content in the workbench.
  const fragment = document.createElement('template');
  fragment.innerHTML = micromark(text, { allowDangerousHtml: false, allowDangerousProtocol: false });
  for (const image of fragment.content.querySelectorAll('img')) image.replaceWith(image.alt);
  for (const link of fragment.content.querySelectorAll('a')) {
    const href = link.getAttribute('href');
    try {
      link.href = pluginCatalogHttps(href);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } catch {
      link.replaceWith(...link.childNodes);
    }
  }
  return fragment.innerHTML;
}
</script>

<template>
  <section class="catalog-release" :aria-label="t('社区插件版本')">
    <p v-if="publisher">{{ t('发布者：') }}<a :href="publisher.homepage" target="_blank" rel="noopener noreferrer">{{ publisher.name }}</a></p>
    <p><a :href="release.source" target="_blank" rel="noopener noreferrer">{{ t('查看此版本源码') }}</a> {{ t('· 许可证：') }}{{ release.license }}</p>
    <p v-if="installed">{{ installed.scope === 'user' ? t('当前版本 {0}', [installed.manifest.version]) : `${t('工作区当前版本：')}${installed.manifest.version}` }}</p>
    <p v-if="release.status === 'withdrawn'" role="status">{{ t('此版本已撤回：') }}{{ release.reason }}</p>
    <PluginChangeSummary v-if="!sameCatalogRelease(installed, release)" :before="installed?.manifest" :after="release.manifest" :workspace="workspace" />
    <p>{{ t('所需权限：') }}{{ permissions.map(permission => pluginPermissionLabels[permission] ?? permission).join('、') || t('无代码权限') }}</p>
    <p v-if="release.manifest.manifestVersion === 2 && release.manifest.networkOrigins.length">
      {{ t('网络来源：') }}{{ release.manifest.networkOrigins.join('、') }}
    </p>
    <p><code>SHA-256 {{ release.integrity }}</code></p>
    <div v-if="readme" class="catalog-markdown" v-html="readme" />
    <div v-if="notes" class="catalog-markdown" v-html="notes" />
    <p v-else>{{ t('此版本未提供更新说明。') }}</p>
  </section>
</template>

<style scoped>
.catalog-release { display: grid; gap: 8px; padding: 16px 0; color: var(--text-secondary); overflow-wrap: anywhere; }
.catalog-release a, .catalog-markdown :deep(a) { color: var(--link, var(--text)); text-decoration: underline; }
.catalog-markdown { padding-top: 8px; border-top: 1px solid var(--line); }
.catalog-markdown :deep(pre) { white-space: pre-wrap; }
</style>
