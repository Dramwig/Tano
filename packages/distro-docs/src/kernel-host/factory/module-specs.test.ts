// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateModuleSpec } from '@tano.page/protocol/module-spec';

const distroSrc = path.resolve(__dirname, '../..');
const workbenchSeedSrc = path.resolve(__dirname, '../../../../workbench/src/seed');

function findSpecFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      findSpecFiles(full, out);
    } else if (entry.name === 'spec.json' && path.basename(path.dirname(full)) === 'spec') {
      out.push(full);
    }
  }
  return out.sort();
}

describe('factory module spec/ bundles (ADR 0008)', () => {
  it('validates every factory spec/spec.json against the ADR 0008 contract', () => {
    const specFiles = [...findSpecFiles(distroSrc), ...findSpecFiles(workbenchSeedSrc)].sort();
    expect(specFiles.length).toBeGreaterThanOrEqual(37);
    for (const file of specFiles) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const result = validateModuleSpec(parsed);
      expect(result.ok, `${path.relative(distroSrc, file)}: ${result.ok ? '' : result.errors.join('; ')}`).toBe(true);
    }
  });
});
