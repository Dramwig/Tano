// SPDX-License-Identifier: MIT
import { dataTablesContribution } from '../../data-tables/contribution';
import { markdownEditorContribution } from '../../documents/editor/contribution';
import { folderHomeContribution } from '../../files/folder-home/contribution';
import { attachmentsContribution } from '../../files/preview/contribution';
import { graphContribution } from '../../objects/graph/contribution';
import type { WorkbenchContributionRegistry } from './registry';
import type { FactoryContributionContext, FactoryContributionDefinition } from './types';

export const factoryContributions: readonly FactoryContributionDefinition[] = [
  markdownEditorContribution,
  graphContribution,
  dataTablesContribution,
  folderHomeContribution,
  attachmentsContribution,
];

const bootstrapped = new WeakSet<WorkbenchContributionRegistry>();

export function registerFactoryContributions(
  registry: WorkbenchContributionRegistry,
  context: FactoryContributionContext,
) {
  if (bootstrapped.has(registry)) return;
  for (const group of factoryContributions) {
    const contributions = group.create(context);
    if (contributions) registry.register({ id: group.id, contributions });
  }
  bootstrapped.add(registry);
}
