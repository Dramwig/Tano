<script setup lang="ts">
import { t } from '../../../../i18n/i18n';
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { canAnimate, MOTION_DURATION, spring } from '../../../../primitives/motion';
import { vUiNode } from '../../../../ui-tree/vue';

const props = defineProps<{
  open: boolean;
  compact: boolean;
  resizing?: boolean;
  contentElement?: HTMLElement;
}>();
const emit = defineEmits<{ dismiss: [] }>();
const drawer = ref<HTMLElement>();
let returnFocus: HTMLElement | null = null;
function focusable() {
  return [...(drawer.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]') ?? [])]
    .filter(element => element.getClientRects().length && !element.closest('[inert], [aria-hidden="true"]'));
}
function drawerKeydown(event: KeyboardEvent) {
  if (!props.compact) return;
  if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as HTMLElement)?.closest('[role="menu"]')) {
    event.preventDefault();
    event.stopPropagation();
    emit('dismiss');
  }
  if (event.key !== 'Tab') return;
  const elements = focusable();
  const first = elements[0], last = elements.at(-1);
  if (!first || (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}
watch(() => props.open && props.compact, async (modal, previous, cleanup) => {
  let cancelled = false;
  cleanup(() => { cancelled = true; });
  if (modal) returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  await nextTick();
  if (cancelled) return;
  if (modal) (focusable()[0] ?? drawer.value)?.focus({ preventScroll: true });
  else if (previous) {
    // The opener is conditionally rendered, so reopening content may create a new node.
    const target = returnFocus?.isConnected ? returnFocus
      : props.contentElement?.querySelector<HTMLElement>(`[aria-label="${t('展开侧栏')}"]`);
    target?.focus({ preventScroll: true });
  }
}, { immediate: true });
let slide: { animation: Animation; distance: number } | undefined;

function cancelMotion() {
  slide?.animation.cancel();
  slide = undefined;
}

function slideDrawer(element: Element, done: () => void) {
  if (!canAnimate(element)) {
    cancelMotion();
    return done();
  }
  // Move the drawer in the flex row so the page shares its edge throughout
  // the slide. Only the drawer's margin animates, never its live drag width.
  const gap = parseFloat(getComputedStyle(element.parentElement!).columnGap) || 0;
  const distance = element.getBoundingClientRect().width + gap;
  let from = props.open ? -distance : 0;
  if (slide) {
    // Reopening may also restore a wider saved width. Preserve the visible
    // part of the interrupted drawer, not its offset at the old width.
    const margin = parseFloat(getComputedStyle(element).marginLeft) || 0;
    from = props.open ? margin + slide.distance - distance : margin;
    cancelMotion();
  }
  const to = props.open ? 0 : -distance;
  if (Math.abs(from - to) < 1) return done();
  const animation = element.animate(
    [{ marginLeft: `${from}px` }, { marginLeft: `${to}px` }],
    { duration: MOTION_DURATION.smooth, easing: spring('smooth') },
  );
  slide = { animation, distance };
  animation.onfinish = animation.oncancel = () => {
    if (slide?.animation === animation) slide = undefined;
    done();
  };
}

watch(() => props.compact, cancelMotion);
// Only a new grab takes over the animation. A reversal within the same
// gesture starts a slide from the current edge, even if released immediately.
watch(() => props.resizing, dragging => { if (dragging) cancelMotion(); });
onBeforeUnmount(cancelMotion);
</script>

<template>
  <Transition
    name="sidebar"
    :css="compact"
    :on-enter="compact ? undefined : slideDrawer"
    :on-leave="compact ? undefined : slideDrawer"
  >
    <aside
      ref="drawer"
      v-show="open"
      v-ui-node="open ? { id: 'sidebar', kind: 'sidebar', defaultAction: false } : false"
      class="sidebar"
      :aria-label="t('工作区侧栏')"
      tabindex="-1"
      :role="compact ? 'dialog' : undefined" :aria-modal="compact && open || undefined" @keydown="drawerKeydown"
      :inert="!open || undefined" :aria-hidden="!open">
      <!-- The sidebar's own front panel, used by layouts where the sidebar is a card (see .sidebar-surface). -->
      <div class="sidebar-surface" aria-hidden="true" />
      <slot />
    </aside>
  </Transition>
</template>
