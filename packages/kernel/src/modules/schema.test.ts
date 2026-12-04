// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import Ajv from 'ajv';
import { expect, it } from 'vitest';
import { parseSandboxPackage } from './package';

const schema = (name: string) => JSON.parse(readFileSync(new URL(`../../schema/${name}.json`, import.meta.url), 'utf8'));
const validate = new Ajv({ strict: false }).addSchema(schema('manifest')).compile(schema('sandbox-package'));
const manifest = { id: 'sample', version: '1', abi: 1, domain: 'sandboxed', origin: 'user' };
const ui = { html: '', css: '', source: '' };
for (const [label, expected, pkg] of [
  ['headless', true, { manifest, worker: '' }],
  ['root view', true, { manifest: { ...manifest, surfaces: ['root'] }, worker: '', ui }],
  ['bound view', true, { manifest: { ...manifest, requires: [{ name: 'buttons', config: {} }] }, worker: '', ui }],
  ['unbound view', false, { manifest, worker: '', ui }],
  ['missing view', false, { manifest: { ...manifest, surfaces: ['root'] }, worker: '' }],
  ['wrong ABI', false, { manifest: { ...manifest, abi: 2 }, worker: '' }],
  ['missing worker', false, { manifest }],
  ['oversized id', false, { manifest: { ...manifest, id: 'x'.repeat(121) }, worker: '' }],
  ['duplicate declarations', false, { manifest: { ...manifest, provides: ['a', 'a'] }, worker: '' }],
] as const) {
  it(`validates ${label} consistently`, () => {
    expect(validate(pkg)).toBe(expected);
    if (expected) expect(parseSandboxPackage(pkg)).toBeDefined();
    else expect(() => parseSandboxPackage(pkg)).toThrow();
  });
}
it('ships the checked-in sandbox sources exactly', () => {
  execFileSync(process.execPath, ['scripts/core/generate-kernel-glue.mjs', '--check']);
});

it('matches the published entry points and declaration signatures', () => {
  execFileSync(process.execPath, ['scripts/core/kernel/build.mjs']);
}, 30_000);
