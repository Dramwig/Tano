<script setup lang="ts">
import { computed } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import { Check, ChevronRight, Plus, Square } from 'lucide-vue-next';
import { parseDataTable, resolveWorkspaceReference } from '@tano.page/protocol';
import type { DocumentTemplate } from '../workspace-templates';
import { templateFiles, templateShape } from '../workspace-templates';
import { previewTableContent, templateInfo, templatePreview } from '../template-catalog';
import { templateStarterBody } from '../../documents/document-starters';
import { appearanceText } from '@tano.page/workspace/documents/document-appearance';
import TemplateCover from './TemplateCover.vue';
import WorkspaceIcon from '@tano.page/workspace/workspace/components/WorkspaceIcon.vue';

const props = defineProps<{ template: DocumentTemplate }>();
type Line =
  | { kind: 'heading' | 'callout' | 'toggle' | 'label' | 'text'; text: string }
  | { kind: 'task'; text: string; checked: boolean }
  | { kind: 'table'; cells: string[] }
  | { kind: 'button'; text: string }
  | { kind: 'embed'; text: string; view: 'table' | 'board' | 'cards' | 'chart'; columns: number }
  | { kind: 'columns'; panels: Line[][] };
const inline = (text: string) => text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').trim();

/** Which view an embedded table opens with, so the thumbnail can draw it. */
function embedShape(url: string) {
  const entry = props.template.entry ?? '';
  const path = resolveWorkspaceReference(entry || 'page.md', url);
  const file = templateFiles(props.template).find((item) => item.path === path);
  try {
    const table = file ? parseDataTable(previewTableContent(file.content)) : undefined;
    const name = decodeURIComponent(url.split('#')[1] ?? '');
    const view = table?.views.find((item) => item.id === name || item.name === name) ?? table?.views[0];
    return { view: view?.type ?? 'table', columns: Math.min(4, Math.max(2, table?.fields.length ?? 3)) };
  } catch { return { view: 'table' as const, columns: 3 }; }
}

/** A compact, structural reading of the entry page. */
const lines = computed<Line[]>(() => {
  let source: string;
  try { source = templateStarterBody(templatePreview(props.template)); } catch { return []; }
  const root: Line[] = [];
  let target = root;
  let columns: Extract<Line, { kind: 'columns' }> | undefined;
  let fence = false, math = false, pending: 'embed' | 'button' | '' = '', columnsFence = 0;
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (line === '$$') { math = !math; continue; }
    if (fence || math || !line || /^\|[\s:|-]+\|$/.test(line) || /^<\/?details>$/.test(line) || line.startsWith('←')) continue;
    let match: RegExpExecArray | null;
    if ((match = /^(:{3,})columns/.exec(line))) { columns = { kind: 'columns', panels: [] }; columnsFence = match[1]!.length; root.push(columns); continue; }
    if ((match = /^:{3,}panel\s+"([^"]*)"/.exec(line))) {
      if (columns) { target = []; columns.panels.push(target); continue; }
      target.push({ kind: 'label', text: match[1]! }); continue;
    }
    if ((match = /^:{3,}(embed|button)\s*$/.exec(line))) { pending = match[1] as 'embed' | 'button'; continue; }
    if ((match = /^(:{3,})\s*(tabs)?$/.exec(line))) {
      // The column group ends at its own closing fence.
      if (columns && !match[2] && match[1]!.length === columnsFence) { columns = undefined; target = root; }
      continue;
    }
    if (pending && (match = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(line))) {
      target.push(pending === 'button' ? { kind: 'button', text: match[1]! } : { kind: 'embed', text: match[1]!, ...embedShape(match[2]!) });
      pending = '';
      continue;
    }
    if (/^> \[!/.test(line)) continue;
    if (line.startsWith('>')) target.push({ kind: 'callout', text: inline(line.replace(/^>\s?/, '')) });
    else if ((match = /^<summary>(.*)<\/summary>$/.exec(line))) target.push({ kind: 'toggle', text: inline(match[1]!) });
    else if (/^#{1,6} /.test(line)) target.push({ kind: 'heading', text: inline(line.replace(/^#{1,6} /, '')) });
    else if (/^- \[[ xX]\]/.test(line)) target.push({ kind: 'task', checked: /^- \[[xX]\]/.test(line), text: inline(line.replace(/^- \[[ xX]\] ?/, '')) });
    else if (/^\|.+\|$/.test(line)) target.push({ kind: 'table', cells: line.slice(1, -1).split('|').map(cell => inline(cell)) });
    else target.push({ kind: 'text', text: inline(line.replace(/^[-*] |^\d+\. /, '')) });
    if (root.length >= 12) break;
  }
  return root;
});
const cover = computed(() => appearanceText(props.template.content, 'cover'));
const icon = computed(() => appearanceText(props.template.content, 'icon'));
const stacked = computed(() => templateShape(props.template) !== 'page');
</script>

<template>
  <div class="template-thumbnail" :class="[`tone-${templateInfo(template).tone}`, { 'is-stacked': stacked }]" aria-hidden="true">
    <template v-if="stacked"><span class="template-mini-sheet" /><span class="template-mini-sheet" /></template>
    <div class="template-mini-page" :class="{ 'has-cover': cover }">
      <TemplateCover v-if="cover" class="template-mini-cover" :cover="cover" />
      <span v-if="icon" class="template-mini-icon"><WorkspaceIcon :icon="icon" :size="34" /></span>
      <strong>{{ template.path ? template.name : t(template.name) }}</strong>
      <template v-for="(line, index) in lines" :key="index">
        <div v-if="line.kind === 'columns'" class="template-mini-columns">
          <div v-for="(panel, panelIndex) in line.panels" :key="panelIndex">
            <template v-for="(item, itemIndex) in panel.slice(0, 6)" :key="itemIndex">
              <div class="template-mini-line" :class="`is-${item.kind}`">
                <template v-if="item.kind === 'button'"><Plus :size="11" />{{ item.text }}</template>
                <span v-else-if="item.kind === 'embed'" class="template-mini-embed" :class="`is-${item.view}`"><i v-for="n in 6" :key="n" /></span>
                <template v-else-if="item.kind === 'task'"><Square :size="12" />{{ item.text }}</template>
                <template v-else-if="'text' in item">{{ item.text }}</template>
              </div>
            </template>
          </div>
        </div>
        <div v-else-if="line.kind === 'table'" class="template-mini-table"><span v-for="(cell, cellIndex) in line.cells" :key="cellIndex">{{ cell }}</span></div>
        <div v-else-if="line.kind === 'embed'" class="template-mini-line is-embed-block">
          <span class="template-mini-embed-title">{{ line.text }}</span>
          <span class="template-mini-embed" :class="`is-${line.view}`" :style="{ '--columns': line.columns }"><i v-for="n in 12" :key="n" /></span>
        </div>
        <div v-else class="template-mini-line" :class="`is-${line.kind}`">
          <template v-if="line.kind === 'button'"><Plus :size="11" />{{ line.text }}</template>
          <template v-else-if="line.kind === 'task'"><component :is="line.checked ? Check : Square" :size="12" />{{ line.text }}</template>
          <template v-else-if="line.kind === 'toggle'"><ChevronRight :size="12" />{{ line.text }}</template>
          <template v-else-if="'text' in line">{{ line.text }}</template>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.template-thumbnail { --template-tint: #9db7a8; position: relative; aspect-ratio: 1.6; padding: 19px 23px 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--text) 4%, transparent); border-radius: 10px; background: color-mix(in srgb, var(--template-tint) 15%, var(--paper)); }
.tone-blue { --template-tint: #9aadc2; } .tone-sand { --template-tint: #d7c5a2; } .tone-lavender { --template-tint: #b2a8c3; }
/* Sub-pages peek out behind the entry page, so multi-page templates read as a set at a glance. */
.is-stacked { padding: 27px 35px 0 23px; }
.template-mini-sheet { position: absolute; inset: 19px 23px 0 31px; border-radius: 2px 2px 0 0; background: color-mix(in srgb, var(--paper) 62%, transparent); box-shadow: 0 2px 8px #00000006; }
.template-mini-sheet + .template-mini-sheet { inset: 23px 29px 0 27px; background: color-mix(in srgb, var(--paper) 82%, transparent); }
.template-mini-page { position: relative; width: 160%; min-height: 390px; padding: 29px 30px; transform: scale(.625); transform-origin: top left; background: var(--paper); color: var(--text-secondary); border: 0; border-radius: 2px 2px 0 0; box-shadow: 0 4px 14px #00000004; }
.is-stacked .template-mini-page { box-shadow: 0 2px 10px #0000000a; }
.template-mini-cover { height: 96px; margin: -29px -30px 0; }
.template-mini-icon { display: block; margin: 4px 0 8px; line-height: 1; }
.has-cover .template-mini-icon { position: relative; margin-top: -22px; }
.template-mini-page > strong { display: block; color: var(--text); font-size: 22px; line-height: 30px; margin-bottom: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.template-mini-line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 21px; min-height: 21px; }
.template-mini-line.is-heading { color: var(--text); font-size: 14px; font-weight: 600; margin-top: 14px; margin-bottom: 4px; }
.template-mini-line.is-task, .template-mini-line.is-toggle { display: flex; align-items: center; gap: 5px; }
.template-mini-line.is-callout { margin: 2px 0 8px; padding: 5px 10px; border-radius: 5px; background: color-mix(in srgb, var(--template-tint) 16%, var(--paper)); color: var(--text); }
.template-mini-line.is-label { margin-top: 8px; color: var(--muted); font-size: 11px; font-weight: 600; }
.template-mini-line.is-button { display: flex; align-items: center; gap: 4px; width: fit-content; max-width: 100%; margin: 3px 0; padding: 0 8px; border: 1px solid var(--line); border-radius: 5px; color: var(--text); font-size: 11px; }
.template-mini-line svg { flex-shrink: 0; }
.template-mini-columns { display: flex; gap: 16px; margin: 6px 0 4px; }
.template-mini-columns > div { flex: 1; min-width: 0; }
.template-mini-table { display: flex; border-top: 1px solid var(--line); border-left: 1px solid var(--line); font-size: 10px; }
.template-mini-table span { flex: 1; min-width: 0; padding: 0 5px; border-right: 1px solid var(--line); overflow: hidden; text-overflow: ellipsis; }
/* Embedded data views are drawn, not listed: a grid, board lanes, cards or a donut. */
.is-embed-block { display: grid; gap: 4px; margin: 8px 0 4px; white-space: normal; }
.template-mini-embed-title { color: var(--text); font-size: 12.5px; font-weight: 600; }
.template-mini-embed { --columns: 3; display: grid; grid-template-columns: repeat(var(--columns), 1fr); gap: 0; border-top: 1px solid var(--line); }
.template-mini-embed i { height: 15px; border-bottom: 1px solid var(--line); }
.template-mini-embed i:nth-child(3n + 1) { background: linear-gradient(90deg, color-mix(in srgb, var(--text) 10%, transparent) 0 60%, transparent 60%) no-repeat 4px 50% / 70% 4px; }
.template-mini-embed.is-board, .template-mini-embed.is-cards { grid-template-columns: repeat(3, 1fr); gap: 5px; border: 0; padding-top: 3px; }
.template-mini-embed.is-board i, .template-mini-embed.is-cards i { height: 22px; border: 1px solid var(--line); border-radius: 4px; background: var(--paper); box-shadow: 0 1px 2px #00000008; }
.template-mini-embed.is-board i:nth-child(n + 10), .template-mini-embed.is-cards i:nth-child(n + 7) { display: none; }
.template-mini-embed.is-chart { display: block; width: 74px; height: 74px; margin: 4px 0; border: 0; border-radius: 50%; background: conic-gradient(#548ac2 0 58%, #538c6f 58% 86%, #c87e39 86% 96%, #9a72b4 96%); -webkit-mask: radial-gradient(circle, transparent 54%, #000 55%); mask: radial-gradient(circle, transparent 54%, #000 55%); }
.template-mini-embed.is-chart i { display: none; }
.template-mini-columns .template-mini-embed.is-chart { width: 64px; height: 64px; }
</style>
