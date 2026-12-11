// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { isIgnoredVaultEntry, isMarkdownOrTextPath, stripNotionPathIds } from './model';

describe('import-source-markdown model', () => {
  it('strips trailing 32-hex Notion IDs from folders and filenames', () => {
    expect(
      stripNotionPathIds(
        'Workspace 0123456789abcdef0123456789abcdef/Weekly Plan fedcba9876543210fedcba9876543210.md',
      ),
    ).toBe('Workspace/Weekly Plan.md');
  });

  it('ignores hidden vault directories such as .obsidian and __MACOSX', () => {
    expect(isIgnoredVaultEntry('Vault/.obsidian/app.json')).toBe(true);
    expect(isIgnoredVaultEntry('__MACOSX/notes/a.md')).toBe(true);
    expect(isIgnoredVaultEntry('Vault/notes/a.md')).toBe(false);
    expect(isMarkdownOrTextPath('notes/a.markdown')).toBe(true);
    expect(isMarkdownOrTextPath('assets/photo.png')).toBe(false);
  });
});
