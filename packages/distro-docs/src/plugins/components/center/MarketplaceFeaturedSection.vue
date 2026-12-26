<script setup lang="ts">
import { computed } from 'vue';
import { ArrowRight, LayoutTemplate, Puzzle, Search } from 'lucide-vue-next';
import type { PluginManifest } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n';
import type { InstalledObjectPlugin } from '@tano.page/workbench/plugins/workspace-plugins';
import type { WorkbenchTemplatesService } from '@tano.page/workbench/protocol-registry';
import PluginListItem from './PluginListItem.vue';
import PluginIcon from '../PluginIcon.vue';

interface FeaturedTemplateItem {
  id: string;
  name: string;
}

const props = withDefaults(
  defineProps<{
    query: string;
    plugins: readonly PluginManifest[];
    installedById: ReadonlyMap<string, InstalledObjectPlugin>;
    busy: boolean;
    canManagePlugins?: boolean;
    factoryIds?: ReadonlySet<string>;
    pending: string;
    templatesService?: WorkbenchTemplatesService;
  }>(),
  {
    canManagePlugins: true,
    factoryIds: undefined,
  },
);

const emit = defineEmits<{
  'browse-plugins': [];
  'browse-templates': [];
  'open-template': [id: string];
  details: [plugin: PluginManifest];
  install: [plugin: PluginManifest];
  'clear-filters': [];
}>();

const templatesAvailable = computed(() => Boolean(props.templatesService));
const orderedTemplates = computed<readonly FeaturedTemplateItem[]>(
  () => (props.templatesService?.orderedBuiltinTemplates() as readonly FeaturedTemplateItem[] | undefined) ?? [],
);
const bannerTemplates = computed<FeaturedTemplateItem[]>(() => {
  if (!props.templatesService) return [];
  return ['finance', 'project']
    .map((id) => orderedTemplates.value.find((item) => item.id === id))
    .filter((item): item is FeaturedTemplateItem => Boolean(item));
});

const searching = computed(() => Boolean(props.query.trim()));
const featuredPlugins = computed(() => (searching.value ? props.plugins : props.plugins.slice(0, 6)));
const matchedTemplates = computed<readonly FeaturedTemplateItem[]>(() =>
  props.templatesService
    ? (props.templatesService.filterTemplates(orderedTemplates.value, 'all', props.query) as readonly FeaturedTemplateItem[])
    : [],
);
const featuredTemplates = computed(() =>
  searching.value ? matchedTemplates.value : matchedTemplates.value.slice(0, 3),
);
/** A few real plugin icons decorate the plugin banner, mirroring the template banner's pages. */
const bannerIcons = computed(() => props.plugins.slice(0, 3).map((plugin) => plugin.id));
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
        <div class="banner-icons" aria-hidden="true">
          <PluginIcon v-for="id in bannerIcons" :id="id" :key="id" :size="52" />
        </div>
      </button>
      <button v-if="templatesAvailable && templatesService" type="button" class="marketplace-banner banner-templates" @click="emit('browse-templates')">
        <div>
          <span class="banner-eyebrow"><LayoutTemplate :size="14" aria-hidden="true" />{{ t('内容起点') }}</span>
          <strong>{{ t('下一页，从好用的模板开始。') }}</strong>
          <span class="banner-link">{{ t('浏览全部模板') }}<ArrowRight :size="14" /></span>
        </div>
        <div class="banner-thumbnails" aria-hidden="true">
          <component :is="templatesService.thumbnailComponent" v-for="item in bannerTemplates" :key="item.id" :template="item" />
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
          :busy="busy || (!factoryIds?.has(plugin.id) && !canManagePlugins)"
          :pending="pending === plugin.id"
          @details="emit('details', plugin)"
          @install="emit('install', plugin)"
        />
      </div>
    </section>

    <section v-if="templatesService && featuredTemplates.length" class="featured-section" :aria-label="t('精选模板')">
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
          <component :is="templatesService.thumbnailComponent" :template="item" />
          <div class="featured-template-caption">
            <div>
              <strong>{{ t(item.name) }}</strong>
              <p>{{ templatesService.templateInfo(item).description }}</p>
            </div>
            <span>{{ templatesService.templateStructureLabel(item) }}</span>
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
  gap: 40px;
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
  min-height: 156px;
  padding: 26px 28px;
  border: 0;
  border-radius: 14px;
  text-align: left;
  overflow: hidden;
  color: var(--text);
  isolation: isolate;
  transition: box-shadow var(--motion-base) var(--ease-standard);
}
.marketplace-banner:hover {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 8%, transparent);
}
.banner-plugins {
  background:
    radial-gradient(120% 140% at 100% 0%, color-mix(in srgb, #a6b39a 30%, transparent), transparent 60%),
    color-mix(in srgb, #a6b39a 16%, var(--paper));
}
.banner-templates {
  background:
    radial-gradient(120% 140% at 100% 0%, color-mix(in srgb, #d1bd93 30%, transparent), transparent 60%),
    color-mix(in srgb, #d1bd93 15%, var(--paper));
}
.marketplace-banner > div:first-child {
  position: relative;
  z-index: 1;
}
.banner-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  color: var(--text-secondary);
  font-size: 11.5px;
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
  gap: 6px;
  margin-top: 16px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
}
.banner-link svg {
  transition: transform var(--motion-base) var(--ease-standard);
}
.marketplace-banner:hover .banner-link {
  color: var(--text);
}
.marketplace-banner:hover .banner-link svg {
  transform: translateX(3px);
}
.banner-icons {
  position: absolute;
  top: 50%;
  right: 40px;
  width: 132px;
  height: 120px;
  pointer-events: none;
  transform: translateY(-50%) rotate(-8deg);
  transition: transform var(--motion-base) var(--ease-standard);
}
.banner-icons :deep(.plugin-icon) {
  position: absolute;
  filter: drop-shadow(0 6px 10px rgb(21 35 29 / 14%));
}
.banner-icons :deep(.plugin-icon:nth-child(1)) {
  top: 8px;
  left: 0;
}
.banner-icons :deep(.plugin-icon:nth-child(2)) {
  top: 0;
  left: 70px;
  transform: rotate(10deg);
}
.banner-icons :deep(.plugin-icon:nth-child(3)) {
  top: 64px;
  left: 34px;
  transform: rotate(-4deg);
}
.marketplace-banner:hover .banner-icons {
  transform: translateY(calc(-50% - 3px)) rotate(-6deg);
}
.banner-thumbnails {
  position: absolute;
  pointer-events: none;
  left: 63%;
  top: 24px;
  width: 50%;
  height: 180px;
  transition: transform var(--motion-base) var(--ease-standard);
}
.marketplace-banner:hover .banner-thumbnails {
  transform: translateY(-4px);
}
.banner-thumbnails :deep(.template-thumbnail) {
  position: absolute;
  width: 148px;
  height: 200px;
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: 0 6px 18px -6px rgb(0 0 0 / 14%);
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
  padding: 0 2px;
}
.featured-heading > div {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.featured-heading h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.5;
  letter-spacing: -0.2px;
}
.featured-more {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  margin-right: -8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
}
.featured-more svg {
  transition: transform var(--motion-base) var(--ease-standard);
}
.featured-more:hover {
  color: var(--text);
  background: var(--surface);
}
.featured-more:hover svg {
  transform: translateX(2px);
}
.featured-template-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px 18px;
  align-items: start;
}
.featured-template-card {
  display: block;
  width: 100%;
  padding: 0;
  min-width: 0;
  text-align: left;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--text);
}
.featured-template-card :deep(.template-thumbnail) {
  transition:
    box-shadow var(--motion-base) var(--ease-standard),
    transform var(--motion-base) var(--ease-standard);
}
.featured-template-card:hover :deep(.template-thumbnail) {
  box-shadow: 0 10px 24px -14px rgb(0 0 0 / 28%), 0 0 0 1px var(--line);
  transform: translateY(-2px);
}
.featured-template-caption {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px 2px 0;
}
.featured-template-caption > div {
  flex: 1;
  min-width: 0;
}
.featured-template-caption > span {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--surface);
  color: var(--muted);
  font-size: 10.5px;
  line-height: 18px;
  margin-top: 2px;
}
.featured-template-caption strong {
  display: block;
  font-size: 13.5px;
  font-weight: 500;
  line-height: 22px;
  overflow-wrap: anywhere;
}
.featured-template-caption p {
  margin: 2px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.55;
}
@media (max-width: 1100px) {
  .banner-icons {
    right: 22px;
    opacity: 0.9;
  }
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
  .banner-icons {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .banner-icons,
  .banner-thumbnails,
  .featured-template-card :deep(.template-thumbnail) {
    transition: none;
  }
}
</style>
