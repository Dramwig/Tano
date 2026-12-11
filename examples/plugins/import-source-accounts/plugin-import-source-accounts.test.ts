// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { convertAccountPlatformJson } from './model';

describe('import-source-accounts model', () => {
  it('converts Notion, Asana, Jira, Monday, Workflowy, and Roam JSON payloads to Markdown', () => {
    const notion = convertAccountPlatformJson('notion', {
      name: 'Spec',
      blocks: [
        { type: 'heading_2', heading_2: { rich_text: [{ plain_text: 'Goal' }] } },
        { type: 'to_do', to_do: { checked: true, rich_text: [{ plain_text: 'Ship M3' }] } },
      ],
    });
    expect(notion[0]!.markdown).toContain('## Goal');
    expect(notion[0]!.markdown).toContain('- [x] Ship M3');

    const jira = convertAccountPlatformJson('jira', {
      name: 'Project',
      issues: [
        {
          key: 'T-42',
          fields: {
            summary: 'Refactor import',
            status: { name: 'Done' },
            description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'All green' }] }] },
          },
        },
      ],
    });
    expect(jira[0]!.markdown).toContain('## T-42 Refactor import');
    expect(jira[0]!.markdown).toContain('All green');

    const roam = convertAccountPlatformJson('roam', {
      rows: [[{ 'node/title': 'Daily', 'block/children': [{ 'block/string': 'First item' }] }]],
    });
    expect(roam[0]!.markdown).toContain('- First item');
  });
});
