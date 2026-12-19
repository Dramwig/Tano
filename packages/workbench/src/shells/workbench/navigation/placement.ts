// SPDX-License-Identifier: Apache-2.0
/**
 * Factory workbench shell placement rules (ADR 0007 S2).
 *
 * Modules contribute intent only. This file is where the factory shell
 * decides where each intent-based contribution appears in its own layout.
 * Another shell is free to place the same contributions differently.
 */
import type {
  NavigationContribution,
  PaneContentContext,
  StatusContribution,
  ViewSlotContribution,
  WorkbenchContributions,
} from '../../../shell/contributions/types';

interface Registry {
  entries<K extends keyof WorkbenchContributions>(point: K): readonly WorkbenchContributions[K][];
}

const isSecondary = (item: NavigationContribution) => item.hints?.priority === 'secondary';

/** Navigation entries shown in the sidebar module list and workspace view switcher. */
export function sidebarNavigation(registry: Registry): readonly NavigationContribution[] {
  return registry.entries('navigation').filter(item => !isSecondary(item));
}

/** Secondary navigation entries shown in the workspace sidebar header. */
export function sidebarHeaderNavigation(registry: Registry): readonly NavigationContribution[] {
  return registry.entries('navigation').filter(isSecondary);
}

const byOrder = <T extends { order?: number }>(items: readonly T[]): T[] =>
  items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.order ?? 0) - (b.item.order ?? 0) || a.index - b.index)
    .map(({ item }) => item);

/** Order at or above which a view action is placed after the shell-private editor tools. */
export const TRAILING_VIEW_ACTION_ORDER = 100;

export interface PaneTopbarPlacement {
  /** View status controls, shown before the right-hand group. */
  readonly leading: readonly (ViewSlotContribution | StatusContribution)[];
  /** Global status and view actions shown before the editor tools. */
  readonly trailing: readonly (ViewSlotContribution | StatusContribution)[];
  /** View actions with a high `order`, shown after the editor tools. */
  readonly last: readonly ViewSlotContribution[];
}

/**
 * Places global status, view status and view actions in the pane topbar.
 * `document-status` is rendered separately by the topbar and excluded here.
 * Legacy 0.x `topbarItems` keep their recorded section.
 */
export function paneTopbarPlacement(registry: Registry, context: PaneContentContext): PaneTopbarPlacement {
  const visible = <T extends { component?: unknown; matches?(context: PaneContentContext): boolean }>(item: T) =>
    !!item.component && (item.matches?.(context) ?? true);
  const status: StatusContribution[] = registry.entries('status').filter(visible);
  const viewStatus = byOrder<ViewSlotContribution>(
    registry.entries('viewStatusItems').filter((item: ViewSlotContribution) => item.id !== 'document-status' && visible(item)),
  );
  const actions = byOrder<ViewSlotContribution>(registry.entries('viewActionItems').filter(visible));
  return {
    leading: [...viewStatus, ...status.filter(item => item.section === 'leading')],
    trailing: [
      ...status.filter(item => item.section !== 'leading'),
      ...actions.filter(item => (item.order ?? 0) < TRAILING_VIEW_ACTION_ORDER),
    ],
    last: actions.filter(item => (item.order ?? 0) >= TRAILING_VIEW_ACTION_ORDER),
  };
}

/**
 * View status and status entries the user can hide from the pane topbar.
 * Breadcrumb, document status, sync status and export are listed by the topbar
 * itself; label-only view actions are listed as document tools.
 */
export function paneTopbarToggles(registry: Registry, context: PaneContentContext): readonly { id: string; label: string }[] {
  const labelled = <T extends { id: string; label?: string; matches?(context: PaneContentContext): boolean }>(items: readonly T[]) =>
    items
      .filter(item => item.id !== 'breadcrumb' && item.label && (item.matches?.(context) ?? true))
      .map(item => ({ id: item.id, label: item.label! }));
  return [...labelled(registry.entries('viewStatusItems')), ...labelled(registry.entries('status'))];
}
