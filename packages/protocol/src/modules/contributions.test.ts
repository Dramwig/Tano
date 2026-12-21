// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  DEPRECATED_POSITIONAL_CAPABILITY_ALIASES,
  INTENT_CONTRIBUTION_CAPABILITIES,
  SHELL_WORKBENCH_REGIONS_CAPABILITY,
  isPositionalContributionCapability,
  resolveCanonicalContributionCapability,
} from './contributions';
import { FACTORY_SHELL_MODULE_ID, SHELL_HOST_CAPABILITY } from './shell-host';

describe('intent contribution & shell-host protocol contracts (ADR 0007)', () => {
  it('contains no positional capability names in INTENT_CONTRIBUTION_CAPABILITIES', () => {
    for (const name of Object.values(INTENT_CONTRIBUTION_CAPABILITIES)) {
      expect(isPositionalContributionCapability(name)).toBe(false);
      expect(name).not.toMatch(/sidebar|topbar|header|tab-views|toolbar|regions/i);
    }
  });

  it('maps deprecated positional aliases to canonical intent or shell-private capabilities', () => {
    expect(resolveCanonicalContributionCapability('workbench.factory.tab-views')).toBe('workbench.views');
    expect(resolveCanonicalContributionCapability('workbench.factory.sidebar-items')).toBe('workbench.navigation');
    expect(resolveCanonicalContributionCapability('workbench.factory.header-items')).toBe('workbench.navigation');
    expect(resolveCanonicalContributionCapability('workbench.factory.topbar-items')).toBe('workbench.status');
    expect(resolveCanonicalContributionCapability('workbench.view-toolbar')).toBe('workbench.view-actions');
    expect(resolveCanonicalContributionCapability('workbench.factory.document-tools')).toBe('workbench.view-actions');
    expect(resolveCanonicalContributionCapability('workbench.factory.regions')).toBe(
      SHELL_WORKBENCH_REGIONS_CAPABILITY,
    );
    expect(Object.keys(DEPRECATED_POSITIONAL_CAPABILITY_ALIASES).length).toBeGreaterThan(0);
  });

  it('defines stable shell.host capability and factory shell module ID', () => {
    expect(SHELL_HOST_CAPABILITY).toBe('shell.host');
    expect(FACTORY_SHELL_MODULE_ID).toBe('tano.shell.workbench');
  });
});
