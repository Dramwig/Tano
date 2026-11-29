<script setup lang="ts">
import { animate } from 'motion/mini';
import { springEasing } from '@tano/editor/motion';

/**
 * Shared expand/collapse for sidebar sections: spring height plus a short
 * staggered entrance for the rows inside. `lazy` unmounts closed content.
 */
const props = withDefaults(defineProps<{ open: boolean; id?: string; lazy?: boolean }>(), { lazy: false });
const emit = defineEmits<{ settled: [] }>();
const ITEM_SELECTOR = '.plan-events > li, .plan-source-row, .plan-source-add, .plan-source-group-label, .sidebar-calendar-empty';
const running = new Map<Element, ReturnType<typeof animate>[]>();

function reduced(el: Element) {
  return el.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
function stop(el: Element) {
  for (const animation of running.get(el) ?? []) animation.cancel();
  running.delete(el);
}
function reset(el: HTMLElement) {
  for (const prop of ['height', 'overflow', 'opacity']) el.style.removeProperty(prop);
  for (const item of el.querySelectorAll<HTMLElement>(ITEM_SELECTOR)) {
    item.style.removeProperty('opacity');
    item.style.removeProperty('transform');
  }
  delete el.dataset.planCollapsing;
}
function beforeEnter(element: Element) {
  const el = element as HTMLElement;
  el.dataset.planCollapsing = '';
  el.style.height = '0px';
  el.style.overflow = 'hidden';
}
function enter(element: Element, done: () => void) {
  const el = element as HTMLElement;
  stop(el);
  if (typeof el.animate !== 'function' || reduced(el)) { done(); return; }
  const height = el.scrollHeight;
  const animations = [
    animate(el, { height: ['0px', `${height}px`] }, { duration: 0.42, ease: springEasing('smooth') }),
    animate(el, { opacity: [0, 1] }, { duration: 0.2, ease: 'easeOut' }),
  ];
  [...el.querySelectorAll<HTMLElement>(ITEM_SELECTOR)].slice(0, 14).forEach((item, index) => {
    animations.push(animate(
      item,
      { opacity: [0, 1], transform: ['translateY(-6px)', 'translateY(0px)'] },
      { duration: 0.4, delay: 0.04 + index * 0.028, ease: springEasing('smooth') },
    ));
  });
  running.set(el, animations);
  void Promise.all(animations.map(a => a.finished)).then(() => {
    if (running.get(el) === animations) done();
  }, () => {});
}
function leave(element: Element, done: () => void) {
  const el = element as HTMLElement;
  stop(el);
  el.dataset.planCollapsing = '';
  if (typeof el.animate !== 'function' || reduced(el)) { done(); return; }
  const height = el.offsetHeight;
  el.style.overflow = 'hidden';
  const animations = [
    animate(el, { height: [`${height}px`, '0px'] }, { duration: 0.3, ease: springEasing('smooth') }),
    animate(el, { opacity: [1, 0] }, { duration: 0.18, ease: 'easeIn' }),
  ];
  running.set(el, animations);
  void Promise.all(animations.map(a => a.finished)).then(() => {
    if (running.get(el) === animations) done();
  }, () => {});
}
function settle(element: Element) {
  stop(element);
  reset(element as HTMLElement);
  emit('settled');
}
</script>

<template>
  <Transition
    :css="false"
    @before-enter="beforeEnter"
    @enter="enter"
    @after-enter="settle"
    @enter-cancelled="settle"
    @leave="leave"
    @after-leave="settle"
    @leave-cancelled="settle"
  >
    <div v-if="!props.lazy || props.open" v-show="props.open" :id="id" class="plan-collapse">
      <slot />
    </div>
  </Transition>
</template>
