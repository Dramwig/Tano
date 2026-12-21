// SPDX-License-Identifier: Apache-2.0
import { nextTick, onBeforeUnmount, watch, type Ref } from 'vue';
import { animate } from 'motion/mini';
import { MOTION_DURATION, canAnimate, springEasing } from '@tano.page/editor/motion';

export interface FloatingPanelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function computePopoverMenuGeometry(
  panelEl: HTMLElement,
  triggerEl: HTMLElement,
): { left: string; bottom: string; maxHeight: number } | null {
  const composer = panelEl.querySelector('.assistant-composer-area');
  const menu = composer?.querySelector('.assistant-popover');
  if (!composer || !menu) return null;
  const composerBounds = composer.getBoundingClientRect();
  const triggerBounds = triggerEl.getBoundingClientRect();
  const menuWidth = menu.getBoundingClientRect().width;
  const desiredLeft = triggerBounds.left - composerBounds.left;
  const topBoundary =
    panelEl.querySelector('.assistant-heading')?.getBoundingClientRect().bottom ??
    panelEl.getBoundingClientRect().top;
  return {
    left: `${Math.max(0, Math.min(desiredLeft, composerBounds.width - menuWidth))}px`,
    bottom: `${composerBounds.bottom - triggerBounds.top + 8}px`,
    maxHeight: Math.max(80, triggerBounds.top - topBoundary - 16),
  };
}

export function clampFloatingPanelRect(
  rect: FloatingPanelRect,
  viewport: { clientWidth: number; clientHeight: number },
): FloatingPanelRect {
  const width = Math.min(rect.width, viewport.clientWidth - 16);
  const height = Math.min(rect.height, viewport.clientHeight - 16);
  return {
    width,
    height,
    left: Math.max(8, Math.min(rect.left, viewport.clientWidth - width - 8)),
    top: Math.max(8, Math.min(rect.top, viewport.clientHeight - height - 8)),
  };
}

export interface PopoverHeightMotionDeps {
  popover: Ref<string | null | undefined>;
  modelMenu: Ref<HTMLElement | undefined>;
  addMenu: Ref<HTMLElement | undefined>;
  modelView: Ref<string>;
  addView: Ref<string>;
  getListedModelCount: () => number;
  getModelsLoading: () => boolean;
  getPanelSkillCount: () => number;
}

export function usePopoverHeightMotion(deps: PopoverHeightMotionDeps) {
  let popoverHeightMotion: ReturnType<typeof animate> | undefined;
  let popoverHeightElement: HTMLElement | undefined;
  let popoverHeightVersion = 0;

  function stopPopoverHeightMotion() {
    popoverHeightMotion?.cancel();
    popoverHeightMotion = undefined;
    popoverHeightElement?.style.removeProperty('height');
    popoverHeightElement = undefined;
  }

  async function animatePopoverHeight(element: HTMLElement | undefined) {
    const version = ++popoverHeightVersion;
    const from = element?.getBoundingClientRect().height ?? 0;
    stopPopoverHeightMotion();
    if (!element || !from) return;
    await nextTick();
    if (version !== popoverHeightVersion || !element.isConnected) return;
    const to = element.getBoundingClientRect().height;
    if (!canAnimate(element) || Math.abs(to - from) < 1) return;
    popoverHeightElement = element;
    const animation = animate(element, { height: [`${from}px`, `${to}px`] }, {
      duration: MOTION_DURATION.smooth / 1000,
      ease: springEasing('smooth'),
    });
    popoverHeightMotion = animation;
    await animation.finished;
    if (version === popoverHeightVersion) stopPopoverHeightMotion();
  }

  watch(deps.popover, () => {
    ++popoverHeightVersion;
    stopPopoverHeightMotion();
  });
  watch([deps.modelView, deps.getListedModelCount, deps.getModelsLoading], () => {
    if (deps.popover.value === 'model') void animatePopoverHeight(deps.modelMenu.value);
  });
  watch([deps.addView, deps.getPanelSkillCount], () => {
    if (deps.popover.value === 'add') void animatePopoverHeight(deps.addMenu.value);
  });
  onBeforeUnmount(() => {
    ++popoverHeightVersion;
    stopPopoverHeightMotion();
  });

  return { stopPopoverHeightMotion, animatePopoverHeight };
}
