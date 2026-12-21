<script setup lang="ts">
import { useWindowContext } from '../windows/context';
const { window, document } = useWindowContext();

import { isElement, isNode } from '../../../primitives/dom-realm';
import ShortcutHint from '../../../primitives/ShortcutHint.vue';
import { getActivePinia } from 'pinia';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { shortcutLabel } from '../navigation/shortcuts';
import { featureDefinitions } from '@tano.page/protocol/editor-runtime';
import type { DocumentFeature } from '@tano.page/protocol/editor-runtime';
import { isSettingExample, type SettingExampleKey } from '../../../settings/setting-examples';
import { blockTypes } from '@tano.page/protocol/selection-context';
import { useWorkbenchContributions } from '../../../shell/contributions/registry';

const capabilityExampleComponent = computed(() =>
  getActivePinia() ? useWorkbenchContributions().get('regions', 'capability-example')?.component : undefined,
);
const blockExampleComponent = computed(() =>
  getActivePinia() ? useWorkbenchContributions().get('regions', 'block-example')?.component : undefined,
);
const settingExampleComponent = computed(() =>
  getActivePinia() ? useWorkbenchContributions().get('regions', 'setting-example')?.component : undefined,
);

// Mount once per workbench. Delegation also covers menus teleported to body.
// Controls opt in with data-tooltip and optional data-tooltip-shortcut (Mod+I).
// Block previews use data-tooltip-block; data-tooltip-boundary anchors them outside a menu.
// Rendered editor links share this hint without changing their Markdown content.
const editorLinkSelector = '.tano-prose a[href]:not(.tano-live-wiki)';
function tooltipLabel(element: HTMLElement) {
  if (element.dataset.tooltip !== undefined) return element.dataset.tooltip;
  if (!element.matches(editorLinkSelector)) return '';
  const source = element.classList.contains('tano-wiki-link') ? element.dataset.markdownSource : '';
  return `${source ? `${source} · ` : ''}${shortcutLabel('Mod')} + 点击跳转`;
}
const id = useId();
const tooltip = ref<HTMLElement>();
const portal = ref<HTMLElement>(document.body);
const label = ref('');
const shortcut = ref('');
const example = ref<DocumentFeature>();
const blockExample = ref('');
const blockValue = ref('');
const settingExample = ref<SettingExampleKey>();
const ready = ref(false);
let anchor: HTMLElement | null = null;
let pending: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let observer: MutationObserver | undefined;
let keyboardFocus = true;
let pointerAnchor: { x: number; y: number } | undefined;

function cancelTimer() { clearTimeout(timer); timer = undefined; }
function hide() {
  cancelTimer();
  pending = null;
  if (anchor) {
    const descriptions = (anchor.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(value => value && value !== id);
    if (descriptions.length) anchor.setAttribute('aria-describedby', descriptions.join(' '));
    else anchor.removeAttribute('aria-describedby');
  }
  anchor = null;
  pointerAnchor = undefined;
  label.value = '';
  example.value = undefined;
  blockExample.value = '';
  blockValue.value = '';
  settingExample.value = undefined;
  ready.value = false;
}
function isTruncated(element: HTMLElement) {
  const selector = element.dataset.tooltipTruncated;
  if (selector === undefined) return true;
  const targets = selector ? [...element.querySelectorAll<HTMLElement>(selector)] : [element];
  return targets.some(
    target => target.scrollWidth > target.clientWidth + 1 || target.scrollHeight > target.clientHeight + 1,
  );
}
function usable(button: HTMLElement) {
  return button.isConnected && !button.closest('[inert], [hidden], [aria-hidden="true"]') && !!tooltipLabel(button) && isTruncated(button);
}
async function place() {
  const button = anchor;
  await nextTick();
  if (!button || anchor !== button || !tooltip.value) return;
  if (!usable(button) || !button.getClientRects().length) return hide();
  const hint = tooltip.value;
  // The top layer keeps hints visible over native modal dialogs too.
  if (hint.showPopover && !hint.matches(':popover-open')) hint.showPopover();
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft ?? 0) + 8;
  const top = (viewport?.offsetTop ?? 0) + 8;
  const right = left + (viewport?.width ?? window.innerWidth) - 16;
  const bottom = top + (viewport?.height ?? window.innerHeight) - 16;
  hint.style.maxWidth = `${Math.min(320, right - left)}px`;
  hint.style.maxHeight = `${bottom - top}px`;
  const rect = button.getBoundingClientRect();
  // Nested preview triggers share their row's bounds. The preview can cover settings navigation.
  const leftAnchor = button.closest('[data-tooltip-placement="left"]');
  hint.toggleAttribute('data-passive', !!leftAnchor);
  const gap = blockExample.value ? 2 : button.closest('.compact-action-menu') ? 3 : 8;
  if (button.dataset.tooltipPlacement === 'right') {
    const edge = button.closest('[data-tooltip-boundary], [role="listbox"]')?.getBoundingClientRect() ?? rect;
    const besideRight = edge.right + gap;
    const besideLeft = edge.left - hint.offsetWidth - gap;
    const x = besideRight + hint.offsetWidth <= right ? besideRight : besideLeft;
    const beside = x >= left;
    hint.style.left = `${beside ? x : Math.max(left, Math.min(edge.left, right - hint.offsetWidth))}px`;
    // On narrow screens place the preview below the menu instead of covering rows.
    const menu = button.closest('[data-tooltip-boundary], .tano-slash-menu')?.getBoundingClientRect() ?? edge;
    const y = beside ? rect.top + (rect.height - hint.offsetHeight) / 2
      : menu.bottom + gap + hint.offsetHeight <= bottom ? menu.bottom + gap : menu.top - hint.offsetHeight - gap;
    hint.style.top = `${Math.max(top, Math.min(y, bottom - hint.offsetHeight))}px`;
    ready.value = true;
    return;
  }
  if (button.dataset.tooltipAnchor === 'pointer') {
    const point = pointerAnchor ?? { x: rect.right, y: rect.top + rect.height / 2 };
    const x = point.x + gap + hint.offsetWidth <= right ? point.x + gap : point.x - hint.offsetWidth - gap;
    hint.style.left = `${Math.max(left, Math.min(x, right - hint.offsetWidth))}px`;
    hint.style.top = `${Math.max(top, Math.min(point.y - hint.offsetHeight / 2, bottom - hint.offsetHeight))}px`;
    ready.value = true;
    return;
  }
  const bounds = leftAnchor?.getBoundingClientRect() ?? rect;
  const besideLeft = bounds.left - hint.offsetWidth - gap;
  const beside = leftAnchor && besideLeft >= left;
  const above = bounds.top - hint.offsetHeight - gap;
  const y = beside ? bounds.top + (bounds.height - hint.offsetHeight) / 2
    : above >= top ? above : bounds.bottom + gap;
  const x = beside ? besideLeft : leftAnchor ? bounds.left : rect.left + (rect.width - hint.offsetWidth) / 2;
  hint.style.left = `${Math.max(left, Math.min(x, right - hint.offsetWidth))}px`;
  hint.style.top = `${Math.max(top, Math.min(y, bottom - hint.offsetHeight))}px`;
  ready.value = true;
}
watch([tooltip, example, blockExample, settingExample], ([element, capability, block, setting], _, onCleanup) => {
  const { ResizeObserver } = window as Window & typeof globalThis;
  if (!element || !(capability || block || setting) || !ResizeObserver) return;
  const resize = new ResizeObserver(() => { void place(); });
  resize.observe(element);
  onCleanup(() => resize.disconnect());
});
function update() {
  if (!anchor) return;
  if (!usable(anchor)) return hide();
  label.value = tooltipLabel(anchor);
  example.value = featureDefinitions.find(feature => feature.key === anchor?.dataset.tooltipExample)?.key;
  blockExample.value = blockTypes.find(block => block.command === anchor?.dataset.tooltipBlock)?.command ?? '';
  blockValue.value = anchor.dataset.tooltipBlockValue ?? '';
  const setting = anchor.dataset.tooltipSetting ?? '';
  settingExample.value = isSettingExample(setting) ? setting : undefined;
  shortcut.value = anchor.dataset.tooltipShortcut ? shortcutLabel(anchor.dataset.tooltipShortcut.split(',')) : '';
  void place();
}
function show(button: HTMLElement, point?: { x: number; y: number }) {
  hide();
  if (!usable(button)) return;
  anchor = button;
  pointerAnchor = point;
  // A modal makes nodes outside its DOM subtree inert, including popovers.
  portal.value = button.closest<HTMLDialogElement>('dialog[open]') ?? document.body;
  button.setAttribute('aria-describedby', [button.getAttribute('aria-describedby'), id].filter(Boolean).join(' '));
  update();
}
function enter(event: PointerEvent | FocusEvent) {
  if ('pointerType' in event && event.pointerType === 'touch') return;
  if ('buttons' in event && event.buttons !== 0) return;
  const target = event.target;
  if (!(isElement(target))) return;
  const button = target.closest<HTMLElement>(`[data-tooltip], ${editorLinkSelector}`);
  if (!button) return;
  // Menus restore focus after selection, even when the pointer is elsewhere.
  // Only keyboard focus should open a hint without an actual pointer hover.
  if (event.type === 'focusin' && !keyboardFocus) return;
  if (anchor === button) { cancelTimer(); return; }
  if (pending === button) return;
  hide();
  if (event.type === 'focusin') return show(button);
  pending = button;
  const point = 'clientX' in event ? { x: event.clientX, y: event.clientY } : undefined;
  const delay = Number(button.dataset.tooltipDelay);
  timer = setTimeout(() => show(button, point), Number.isFinite(delay) && delay >= 0 ? delay : 250);
}
function leave(event: MouseEvent | FocusEvent) {
  if (!(isNode(event.target)) ||
    (!(anchor ?? pending)?.contains(event.target) && !tooltip.value?.contains(event.target))) return;
  const next = event.relatedTarget;
  if (isNode(next) && ((anchor ?? pending)?.contains(next) || tooltip.value?.contains(next))) return;
  cancelTimer();
  pending = null;
  // Allow moving onto the hint to read a long description.
  timer = setTimeout(hide, 100);
}
function escape(event: KeyboardEvent) {
  keyboardFocus = true;
  if (event.key === 'Escape') {
    if (example.value || settingExample.value) { event.preventDefault(); event.stopPropagation(); }
    hide();
  }
}
function dismiss(event: Event) {
  if (event.type === 'pointerdown') keyboardFocus = false;
  if (isNode(event.target) && tooltip.value?.contains(event.target)) return;
  hide();
}
function scroll(event: Event) {
  if (isNode(event.target) && tooltip.value?.contains(event.target)) return;
  hide();
}
onMounted(() => {
  document.addEventListener('pointerover', enter, true);
  document.addEventListener('pointerout', leave, true);
  document.addEventListener('focusin', enter, true);
  document.addEventListener('focusout', leave, true);
  document.addEventListener('pointerdown', dismiss, true);
  document.addEventListener('dragstart', hide, true);
  document.addEventListener('click', dismiss, true);
  window.addEventListener('keydown', escape, true);
  window.addEventListener('scroll', scroll, true);
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
  window.visualViewport?.addEventListener('resize', hide);
  window.visualViewport?.addEventListener('scroll', hide);
  observer = new MutationObserver(() => { if (anchor) update(); });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-tooltip', 'data-tooltip-truncated', 'data-tooltip-example', 'data-tooltip-block', 'data-tooltip-block-value', 'data-tooltip-setting', 'data-tooltip-anchor', 'data-tooltip-placement', 'data-tooltip-shortcut', 'data-markdown-source', 'href', 'class', 'hidden', 'inert', 'aria-hidden', 'open'] });
});
onBeforeUnmount(() => {
  hide();
  observer?.disconnect();
  document.removeEventListener('pointerover', enter, true);
  document.removeEventListener('pointerout', leave, true);
  document.removeEventListener('focusin', enter, true);
  document.removeEventListener('focusout', leave, true);
  document.removeEventListener('pointerdown', dismiss, true);
  document.removeEventListener('dragstart', hide, true);
  document.removeEventListener('click', dismiss, true);
  window.removeEventListener('keydown', escape, true);
  window.removeEventListener('scroll', scroll, true);
  window.removeEventListener('resize', hide);
  window.removeEventListener('blur', hide);
  window.visualViewport?.removeEventListener('resize', hide);
  window.visualViewport?.removeEventListener('scroll', hide);
});

</script>

<template>
  <Teleport :to="portal">
    <div v-if="label" :id="id" ref="tooltip" class="app-tooltip panel-scrollbar" role="tooltip"
      popover="manual" :data-ready="ready" :data-setting="settingExample" @pointerenter="cancelTimer" @pointerleave="leave"
      @mousedown="(blockExample || settingExample) && $event.preventDefault()">
      <span v-if="!example && !blockExample && !settingExample">{{ label }}</span>
      <span v-if="shortcut" class="app-tooltip-shortcut"><ShortcutHint :label="shortcut" /></span>
      <component
        :is="settingExampleComponent"
        v-if="settingExample && settingExampleComponent"
        :key="settingExample"
        :setting="settingExample"
      />
      <component
        :is="capabilityExampleComponent"
        v-else-if="example && capabilityExampleComponent"
        :feature="example"
      />
      <component
        :is="blockExampleComponent"
        v-else-if="blockExample && blockExampleComponent"
        :command="blockExample"
        :value="blockValue"
        :label="label"
      />
    </div>
  </Teleport>
</template>

<style scoped>
.app-tooltip {
  position: fixed;
  inset: auto;
  margin: 0;
  z-index: 1000;
  display: grid;
  gap: 2px;
  width: max-content;
  overflow: auto;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: #292929;
  color: #fff;
  box-shadow: 0 3px 10px #0003;
  font-size: 12px;
  line-height: 16px;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.app-tooltip[data-ready='false'],
.app-tooltip[data-setting]:has(.example-viewport[data-ready='false']) { visibility: hidden; }
.app-tooltip[data-passive] { pointer-events: none; }
@media (prefers-reduced-motion: no-preference) {
  /* Settings previews already animate their content at its display scale. */
  .app-tooltip[data-ready='true']:not([data-passive]) { animation: tano-tooltip-in var(--motion-spring, 300ms) var(--ease-spring, ease-out) both; }
}
.app-tooltip::backdrop { background: transparent; pointer-events: none; }
.app-tooltip-shortcut { justify-self: center; color: #b8b8b8; }
@media (forced-colors: active) {
  .app-tooltip { border: 1px solid CanvasText; background: Canvas; color: CanvasText; }
  .app-tooltip-shortcut { color: CanvasText; }
}
</style>
