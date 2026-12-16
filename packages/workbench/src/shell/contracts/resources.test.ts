// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  formatResourceUri,
  isValidResourceUri,
  parseResourceUri,
  resolveResourceUri,
  type ResourceSchemeContribution,
} from './resources';

describe('workbench.resources contract', () => {
  it('parses valid resource URIs and rejects malformed or unsafe ones', () => {
    expect(parseResourceUri('view:custom-board')).toEqual({
      raw: 'view:custom-board',
      scheme: 'view',
      body: 'custom-board',
    });
    expect(parseResourceUri('file:abc123')).toEqual({
      raw: 'file:abc123',
      scheme: 'file',
      body: 'abc123',
    });
    expect(formatResourceUri('board', 'sprint-1')).toBe('board:sprint-1');

    for (const invalid of [
      '',
      'no-colon',
      ':missing-scheme',
      'view:',
      'View:upper',
      'bad_scheme:1',
      'view:../escape',
      'view:a\\b',
      'view:has space',
      `view:${'a'.repeat(260)}`,
    ]) {
      expect(isValidResourceUri(invalid), invalid).toBe(false);
    }
  });

  it('resolves registered schemes and honors custom validators', () => {
    const schemes: ResourceSchemeContribution[] = [
      { id: 'view', scheme: 'view', label: 'Views' },
      {
        id: 'table',
        scheme: 'table',
        validate: (body) => /^[0-9a-f]{6}$/.test(body),
      },
    ];

    expect(resolveResourceUri(schemes, 'view:graph')?.contribution.id).toBe('view');
    expect(resolveResourceUri(schemes, 'table:abcdef')?.parsed.body).toBe('abcdef');
    expect(resolveResourceUri(schemes, 'table:not-hex')).toBeUndefined();
    expect(resolveResourceUri(schemes, 'unknown:123')).toBeUndefined();
  });
});
