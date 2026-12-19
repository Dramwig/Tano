// SPDX-License-Identifier: Apache-2.0
import { defineComponent } from 'vue';
import { describe, expect, it } from 'vitest';
import { createWorkbenchContributionRegistry } from '../../../shell/contributions/registry';
import {
  paneTopbarPlacement,
  paneTopbarToggles,
  sidebarHeaderNavigation,
  sidebarNavigation,
} from './placement';

const component = defineComponent({ render: () => null });
const ids = (items: readonly { id: string }[]) => items.map(item => item.id);

describe('factory shell placement (ADR 0007 P1)', () => {
  it('places navigation by importance, not by a recorded position', () => {
    const registry = createWorkbenchContributionRegistry();
    registry.register({
      id: 'intent',
      contributions: {
        navigation: [
          { id: 'plan', label: '计划' },
          { id: 'search', label: '查找', hints: { priority: 'secondary' } },
        ],
      },
    });
    registry.register({
      id: 'legacy',
      contributions: {
        sidebarItems: [{ id: 'legacy-side', label: '旧侧栏' }],
        headerItems: [{ id: 'legacy-head', label: '旧顶栏' }],
      },
    });

    expect(ids(sidebarNavigation(registry))).toEqual(['plan', 'legacy-side']);
    expect(ids(sidebarHeaderNavigation(registry))).toEqual(['search', 'legacy-head']);
  });

  it('splits global status, view status and view actions across the pane topbar', () => {
    const registry = createWorkbenchContributionRegistry();
    registry.register({
      id: 'intent',
      contributions: {
        status: [{ id: 'git-status', component }],
        viewStatusItems: [
          { id: 'document-status', component },
          { id: 'calendar-period', component, matches: ({ tabId }) => tabId === 'view:calendar' },
        ],
        viewActionItems: [
          { id: 'document-actions', component, order: 100 },
          { id: 'suggestion-mode', component },
          { id: 'source-mode', label: '源码模式' },
        ],
      },
    });
    registry.register({
      id: 'legacy',
      contributions: { topbarItems: [{ id: 'legacy-leading', section: 'leading', component }] },
    });

    const calendar = paneTopbarPlacement(registry, { tabId: 'view:calendar' });
    expect(ids(calendar.leading)).toEqual(['calendar-period', 'legacy-leading']);
    expect(ids(calendar.trailing)).toEqual(['git-status', 'suggestion-mode']);
    expect(ids(calendar.last)).toEqual(['document-actions']);

    const other = paneTopbarPlacement(registry, { tabId: 'file:a' });
    expect(ids(other.leading)).toEqual(['legacy-leading']);
  });

  it('lists labelled view status as user toggles and label-only actions as document tools', () => {
    const registry = createWorkbenchContributionRegistry();
    registry.register({
      id: 'intent',
      contributions: {
        viewStatusItems: [
          { id: 'breadcrumb', label: '面包屑' },
          { id: 'calendar-mode', label: '日历视图' },
        ],
        viewActionItems: [{ id: 'source-mode', label: '源码模式' }],
      },
    });

    expect(paneTopbarToggles(registry, { tabId: 'view:calendar' })).toEqual([{ id: 'calendar-mode', label: '日历视图' }]);
    expect(ids(registry.viewToolbarItems())).toEqual(['source-mode']);
  });
});
