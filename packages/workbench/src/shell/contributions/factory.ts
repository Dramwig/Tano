// SPDX-License-Identifier: Apache-2.0
import { assistantContribution } from '../../assistant/distro/contribution';
import { dataTablesContribution } from '../../data-tables/contribution';
import { markdownEditorContribution } from '../../documents/editor/contribution';
import { folderHomeContribution } from '../../files/folder-home/contribution';
import { attachmentsContribution } from '../../files/preview/contribution';
import { mailContribution } from '../../mail/distro/contribution';
import { objectsContribution } from '../../objects/distro/contribution';
import { graphContribution } from '../../objects/graph/contribution';
import { plansContribution } from '../../plans/distro/contribution';
import { pluginsContribution } from '../../plugins/distro/contribution';
import { shellContribution } from './shell-contribution';
import type { WorkbenchContributionRegistry } from './registry';
import type { FactoryContributionContext, FactoryContributionDefinition } from './types';

export const factoryContributions: readonly FactoryContributionDefinition[] = [
  shellContribution,
  markdownEditorContribution,
  plansContribution,
  mailContribution,
  graphContribution,
  assistantContribution,
  pluginsContribution,
  dataTablesContribution,
  folderHomeContribution,
  attachmentsContribution,
  objectsContribution,
];

const bootstrapped = new WeakSet<WorkbenchContributionRegistry>();

export function registerFactoryContributions(
  registry: WorkbenchContributionRegistry,
  context: FactoryContributionContext,
) {
  if (bootstrapped.has(registry)) return;
  registry.setGroupOrder(factoryContributions.map(({ id }) => id));
  for (const group of factoryContributions) {
    const contributions = group.create(context);
    if (contributions) registry.register({ id: group.id, contributions });
  }
  bootstrapped.add(registry);
}
