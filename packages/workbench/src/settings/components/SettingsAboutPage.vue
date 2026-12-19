<script setup lang="ts">
import { computed, getCurrentInstance, inject, onBeforeUnmount, ref } from 'vue';
import { getActivePinia, type Pinia } from 'pinia';
import { ArrowUpRight, BookOpen, Check, Copy, Github, Globe, MessageCircle, ScrollText } from 'lucide-vue-next';
import { openExternalUrl } from '../../platform/native-bridge';
import { helpDocumentationUrl } from '../../help/help-content';
import { t, uiLocale } from '../../i18n/i18n';
import { useWorkbenchContributions } from '../../shell/contributions/registry';
import { useWindowContext } from '../../shells/workbench/windows/context';
import { settingsPanelContextKey } from './settings-context';

const activePinia =
  (getCurrentInstance()?.appContext.config.globalProperties.$pinia as Pinia | undefined) ??
  getActivePinia();
const contributions = activePinia ? useWorkbenchContributions(activePinia) : undefined;
const updatePanelComponent = computed(() => contributions?.get('regions', 'settings-update-panel')?.component);

const aboutProps = defineProps<{ hideDeveloperMode?: boolean }>();
const { window } = useWindowContext();
const ctx = inject(settingsPanelContextKey);
if (!ctx) throw new Error('Settings panel context is required');
const { props, showDeveloperMode, developerModeDescription } = ctx;

/** Only the desktop shell ships a native updater; web and mobile show server verdicts only. */
const hasUpdater = computed(() => props.native && !props.mobile);
const showUpdates = computed(() => {
  const advisory = props.updateAdvisory?.current;
  return hasUpdater.value || (!!advisory && (advisory.status !== 'supported' || !!advisory.serverOutdated));
});
const editionLabel = computed(() =>
  props.mode === 'demo' ? t('浏览器演示版')
    : props.mode === 'web' ? t('网页版')
      : props.mobile ? t('移动版')
        : props.native ? t('桌面版') : t('本地版'),
);

const aboutUrls = computed(() => ({
  website: 'https://tano.page/',
  docs: helpDocumentationUrl(props.documentationBaseUrl).replace(/\/?$/, '/'),
  releases: 'https://github.com/Dramwig/Tano/releases',
  issues: 'https://github.com/Dramwig/Tano/issues',
  source: 'https://github.com/Dramwig/Tano',
}));
const aboutLinks = computed(() => [
  { id: 'website', icon: Globe, label: t('官网'), description: 'tano.page', url: aboutUrls.value.website },
  { id: 'docs', icon: BookOpen, label: t('使用文档'), description: t('上手指南与功能说明'), url: aboutUrls.value.docs },
  { id: 'releases', icon: ScrollText, label: t('发行说明'), description: t('查看每个版本的变化'), url: aboutUrls.value.releases },
  { id: 'issues', icon: MessageCircle, label: t('反馈问题'), description: t('报告问题或提出建议'), url: aboutUrls.value.issues },
  { id: 'github', icon: Github, label: t('GitHub 仓库'), description: 'github.com/Dramwig/Tano', url: aboutUrls.value.source },
]);

const aboutLinkError = ref('');
function openAboutLink(event: MouseEvent, url: string) {
  aboutLinkError.value = '';
  // Desktop webviews cannot open target="_blank" links; hand them to the system browser.
  if (!props.native) return;
  event.preventDefault();
  openExternalUrl(url).catch((error) => {
    aboutLinkError.value = String(error);
  });
}

const versionCopied = ref(false);
let versionCopiedTimer: ReturnType<typeof setTimeout> | undefined;
async function copyVersionInfo() {
  const platform = window.navigator.platform || 'unknown';
  const text = `Tano ${props.version} · ${props.mode}${props.native ? ' · desktop' : ''} · ${platform} · ${uiLocale.value}`;
  try {
    await window.navigator.clipboard.writeText(text);
    versionCopied.value = true;
    clearTimeout(versionCopiedTimer);
    versionCopiedTimer = setTimeout(() => {
      versionCopied.value = false;
    }, 1600);
  } catch (error) {
    aboutLinkError.value = String(error);
  }
}
onBeforeUnmount(() => clearTimeout(versionCopiedTimer));
</script>

<template>
  <div class="settings-content settings-about">
    <h2 id="settings-title">{{ t('关于同页') }}</h2>
    <p class="settings-lead">{{ t('了解同页与版本信息。') }}</p>

    <header class="settings-about-brand" :data-settings-key="showUpdates ? undefined : 'about-updates'">
      <img src="../../assets/tano-logo.svg" alt="" />
      <div class="settings-about-identity">
        <!-- i18n-ignore: The Chinese brand suffix is shown only in the Chinese UI. -->
        <h3>Tano <span v-if="uiLocale === 'zh-CN'">/ 同页</span></h3>
        <p class="settings-about-slogan">{{ t('人与 Agent，在同一页工作。') }}</p>
        <p class="settings-about-meta">
          <span>{{ t('版本') }} <span class="settings-version-pill">{{ props.version }}</span></span>
          <span aria-hidden="true">·</span>
          <span>{{ editionLabel }}</span>
          <button
            type="button"
            class="settings-about-copy"
            :class="{ copied: versionCopied }"
            :aria-label="t('复制版本信息')"
            :data-tooltip="versionCopied ? t('已复制版本信息') : t('复制版本信息，反馈问题时附上')"
            @click="copyVersionInfo"
          >
            <Check v-if="versionCopied" :size="12" />
            <Copy v-else :size="12" />
          </button>
        </p>
      </div>
    </header>
    <span class="settings-visually-hidden" role="status" aria-live="polite">{{ versionCopied ? t('已复制版本信息') : '' }}</span>

    <section
      v-if="showUpdates"
      class="settings-section settings-about-updates"
      aria-labelledby="settings-about-updates"
      data-settings-key="about-updates"
    >
      <h3 id="settings-about-updates">{{ t('版本与更新') }}</h3>
      <div class="settings-about-update">
        <slot name="update-panel">
          <component
            :is="updatePanelComponent"
            v-if="updatePanelComponent"
            :version="props.version"
            :updater="hasUpdater"
            :advisory="props.updateAdvisory"
          />
        </slot>
      </div>
    </section>

    <slot name="about-extra" />

    <section class="settings-section" aria-labelledby="settings-about-resources" data-settings-key="about-links">
      <h3 id="settings-about-resources">{{ t('资源与支持') }}</h3>
      <div class="settings-about-links">
        <a
          v-for="link in aboutLinks"
          :key="link.id"
          class="settings-about-link"
          :href="link.url"
          target="_blank"
          rel="noopener noreferrer"
          :data-about-link="link.id"
          @click="openAboutLink($event, link.url)"
        >
          <span class="settings-about-link-icon" aria-hidden="true"><component :is="link.icon" :size="16" /></span>
          <span class="settings-about-link-copy">
            <strong>{{ link.label }}</strong>
            <span>{{ link.description }}</span>
          </span>
          <ArrowUpRight class="settings-about-link-arrow" :size="14" aria-hidden="true" />
        </a>
      </div>
      <p v-if="aboutLinkError" class="settings-about-error" role="alert">{{ aboutLinkError }}</p>
    </section>

    <section class="settings-section" aria-labelledby="settings-work-mode">
      <h3 id="settings-work-mode">{{ t('工作方式') }}</h3>
      <div class="settings-about-feature">
        <strong>{{
          props.mode === 'demo'
            ? t('你正在体验浏览器演示版')
            : props.mode === 'web'
              ? t('这是你的在线 Markdown 工作台')
              : t('这是你的本地 Markdown 工作台')
        }}</strong>
        <p>{{
          props.mode === 'demo'
            ? t('演示修改保存在当前浏览器，不会写入电脑上的工作文件夹。启动桌面版，即可打开真实文件夹并监听外部修改。')
            : props.mode === 'web'
              ? t('文档由当前存储适配器保存。可用能力由产品入口提供。')
              : t('文档保存为工作文件夹中的普通 .md 文件。Agent 和其他编辑器的修改会自动载入；冲突时保留双方内容。')
        }}</p>
      </div>
    </section>

    <section
      v-if="showDeveloperMode && !aboutProps.hideDeveloperMode"
      class="settings-section"
      aria-labelledby="settings-about-developer"
    >
      <h3 id="settings-about-developer">{{ t('开发者') }}</h3>
      <div class="settings-row" data-settings-key="about-developer-mode">
        <div>
          <strong>{{ t('开发者模式') }}</strong>
          <p>{{ t(developerModeDescription) }}</p>
        </div>
        <button
          type="button"
          class="settings-switch"
          :class="{ on: props.developerMode }"
          role="switch"
          :aria-label="t('开发者模式')"
          :aria-checked="props.developerMode === true"
          @click="ctx.emitUpdateDeveloperMode(!props.developerMode)"
        >
          <span />
        </button>
      </div>
    </section>

    <footer class="settings-about-footer">
      <!-- i18n-ignore: registered copyright holder -->
      <span>© 2026 九野通衢 · {{ t('Apache-2.0 许可证') }}</span>
      <a
        :href="aboutUrls.source"
        target="_blank"
        rel="noopener noreferrer"
        @click="openAboutLink($event, aboutUrls.source)"
      >
        {{ t('查看源代码') }}<ArrowUpRight :size="11" aria-hidden="true" />
      </a>
    </footer>
  </div>
</template>
