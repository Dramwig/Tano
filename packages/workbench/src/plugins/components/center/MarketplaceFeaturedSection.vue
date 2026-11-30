<script setup lang="ts">
import { computed } from 'vue';
import { ArrowRight, FileText, LayoutTemplate, Puzzle, Search } from 'lucide-vue-next';
import type { PluginManifest } from '@tano/protocol';
import { t } from '../../../i18n/i18n';
import type { InstalledObjectPlugin } from '../../workspace-plugins';
import { builtinTemplates } from '../../../workspace/demo/workspace-templates';
import { filterTemplates, templateInfo } from '../../../workspace/demo/template-catalog';
import TemplateThumbnail from '../../../workspace/components/TemplateThumbnail.vue';
import PluginListItem from './PluginListItem.vue';

const props = defineProps<{
  query: string;
  plugins: readonly PluginManifest[];
  installedById: ReadonlyMap<string, InstalledObjectPlugin>;
  busy: boolean;
  pending: string;
}>();

const emit = defineEmits<{
  'browse-plugins': [];
  'browse-templates': [];
  'open-template': [id: string];
  details: [plugin: PluginManifest];
  install: [plugin: PluginManifest];
  'clear-filters': [];
}>();

const templateOrder = ['meeting', 'weekly', 'project', 'todo', 'study', 'travel', 'handoff'];
const orderedTemplates = [...builtinTemplates].sort(
  (a, b) => templateOrder.indexOf(a.id) - templateOrder.indexOf(b.id),
);

const searching = computed(() => Boolean(props.query.trim()));
const featuredPlugins = computed(() => (searching.value ? props.plugins : props.plugins.slice(0, 6)));
const matchedTemplates = computed(() => filterTemplates(orderedTemplates, 'all', props.query));
const featuredTemplates = computed(() =>
  searching.value ? matchedTemplates.value : matchedTemplates.value.slice(0, 3),
);
const emptySearch = computed(
  () => searching.value && !featuredPlugins.value.length && !featuredTemplates.value.length,
);
</script>

<template>
  <div class="marketplace-featured">
    <div v-if="!searching" class="marketplace-banners">
      <button type="button" class="marketplace-banner banner-plugins" @click="emit('browse-plugins')">
        <div>
          <span class="banner-eyebrow"><Puzzle :size="14" aria-hidden="true" />{{ t('扩展能力') }}</span>
          <strong>{{ t('为工作台装上趁手的插件。') }}</strong>
          <span class="banner-link">{{ t('浏览全部插件') }}<ArrowRight :size="14" /></span>
        </div>
      </button>
      <button type="button" class="marketplace-banner banner-templates" @click="emit('browse-templates')">
        <div>
          <span class="banner-eyebrow"><LayoutTemplate :size="14" aria-hidden="true" />{{ t('内容起点') }}</span>
          <strong>{{ t('下一页，从好用的模板开始。') }}</strong>
          <span class="banner-link">{{ t('浏览全部模板') }}<ArrowRight :size="14" /></span>
        </div>
        <div class="banner-thumbnails" aria-hidden="true">
          <TemplateThumbnail v-if="orderedTemplates[2]" :template="orderedTemplates[2]" />
          <TemplateThumbnail v-if="orderedTemplates[0]" :template="orderedTemplates[0]" />
        </div>
      </button>
    </div>

    <section v-if="featuredPlugins.length" class="featured-section" :aria-label="t('精选插件')">
      <div class="featured-heading">
        <div>
          <h2>{{ searching ? t('匹配的插件') : t('精选插件') }}</h2>
          <span class="result-count">{{ props.plugins.length }}</span>
        </div>
        <button v-if="!searching" type="button" class="featured-more" @click="emit('browse-plugins')">
          {{ t('查看全部') }}<ArrowRight :size="14" />
        </button>
      </div>
      <div class="plugin-list">
        <PluginListItem
          v-for="plugin in featuredPlugins"
          :key="plugin.id"
          :plugin="plugin"
          :installed="installedById.has(plugin.id)"
          :enabled="installedById.get(plugin.id)?.enabled"
          :scope="installedById.get(plugin.id)?.scope"
          :show-state="false"
          :busy="busy"
          :pending="pending === plugin.id"
          @details="emit('details', plugin)"
          @install="emit('install', plugin)"
        />
      </div>
    </section>

    <section v-if="featuredTemplates.length" class="featured-section" :aria-label="t('精选模板')">
      <div class="featured-heading">
        <div>
          <h2>{{ searching ? t('匹配的模板') : t('精选模板') }}</h2>
          <span class="result-count">{{ matchedTemplates.length }}</span>
        </div>
        <button v-if="!searching" type="button" class="featured-more" @click="emit('browse-templates')">
          {{ t('查看全部') }}<ArrowRight :size="14" />
        </button>
      </div>
      <div class="featured-template-grid">
        <button
          v-for="item in featuredTemplates"
          :key="item.id"
          type="button"
          class="featured-template-card"
          :data-template-id="item.id"
          :aria-label="t('查看{0}模板', [t(item.name)])"
          @click="emit('open-template', item.id)"
        >
          <TemplateThumbnail :template="item" />
          <div class="featured-template-caption">
            <FileText :size="16" />
            <div>
              <strong>{{ t(item.name) }}</strong>
              <p>{{ templateInfo(item).description }}</p>
            </div>
            <span>{{ t('内置') }}</span>
          </div>
        </button>
      </div>
    </section>

    <div v-if="emptySearch" class="pc-empty" role="status">
      <Search :size="28" :stroke-width="1.4" />
      <h3>{{ t('没有找到匹配的插件或模板') }}</h3>
      <p>{{ t('试试其他关键词，或清空搜索查看全部内容。') }}</p>
      <button type="button" class="pc-button pc-secondary" @click="emit('clear-filters')">
        {{ t('重置筛选') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.marketplace-featured {
  display: flex;
  flex-direction: column;
  gap: 32px;
  padding-top: 8px;
}
.marketplace-banners {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.marketplace-banner {
  position: relative;
  display: flex;
  align-items: center;
  min-height: 144px;
  padding: 24px 26px;
  border: 0;
  border-radius: 8px;
  text-align: left;
  overflow: hidden;
  color: var(--text);
  isolation: isolate;
}
.banner-plugins {
  background: color-mix(in srgb, #a6b39a 22%, var(--paper));
}
.banner-templates {
  background: color-mix(in srgb, #d1bd93 21%, var(--paper));
}
.marketplace-banner > div:first-child {
  position: relative;
  z-index: 1;
}
.banner-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-secondary);
  margin-bottom: 8px;
}
.marketplace-banner strong {
  display: block;
  max-width: 240px;
  font-size: 19px;
  line-height: 1.45;
  font-weight: 600;
  letter-spacing: -0.4px;
}
.banner-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
  font-size: 12px;
  color: var(--text-secondary);
}
.marketplace-banner:hover .banner-link {
  color: var(--text);
  text-decoration: underline;
  text-underline-offset: 4px;
}
.banner-thumbnails {
  position: absolute;
  pointer-events: none;
  left: 63%;
  top: 24px;
  width: 50%;
  height: 180px;
}
.banner-thumbnails :deep(.template-thumbnail) {
  position: absolute;
  width: 148px;
  height: 200px;
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: 0 2px 12px #00000008;
  transform: rotate(-12deg);
}
.banner-thumbnails :deep(.template-thumbnail + .template-thumbnail) {
  left: 78px;
  top: 20px;
  transform: rotate(10deg);
}
.banner-thumbnails :deep(.template-mini-page) {
  min-height: 320px;
}
.featured-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.featured-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 4px;
}
.featured-heading > div {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.featured-heading h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.5;
}
.featured-more {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
}
.featured-more:hover {
  color: var(--text);
}
.featured-template-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 22px 18px;
  align-items: start;
}
.featured-template-card {
  display: block;
  width: 100%;
  padding: 0;
  min-width: 0;
  text-align: left;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
}
.featured-template-card :deep(.template-thumbnail) {
  transition: box-shadow 0.15s;
}
.featured-template-card:hover :deep(.template-thumbnail) {
  box-shadow: 0 0 0 1px var(--control-border);
}
.featured-template-caption {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 2px 0;
}
.featured-template-caption > svg {
  flex-shrink: 0;
  margin-top: 2px;
}
.featured-template-caption > div {
  flex: 1;
  min-width: 0;
}
.featured-template-caption > span {
  flex-shrink: 0;
  color: var(--muted);
  font-size: 10px;
  line-height: 22px;
}
.featured-template-caption strong {
  display: block;
  font-size: 13px;
  line-height: 22px;
  overflow-wrap: anywhere;
}
.featured-template-caption p {
  margin: 2px 0 0;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.55;
}
@media (max-width: 760px) {
  .marketplace-banners {
    grid-template-columns: minmax(0, 1fr);
  }
  .featured-template-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 480px) {
  .featured-template-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
