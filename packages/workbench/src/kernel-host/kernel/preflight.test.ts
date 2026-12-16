// SPDX-License-Identifier: Apache-2.0
import { KERNEL_ABI_VERSION, SANDBOX_LIMITS, type SandboxedModulePackage } from '@tano.page/kernel';
import { expect, it } from 'vitest';
import { checkSandboxModule } from './preflight';

function pkg(worker: string): SandboxedModulePackage {
  return { manifest: { id: 'local.board', version: '1', abi: KERNEL_ABI_VERSION, origin: 'user', domain: 'sandboxed' }, worker };
}

it.each([
  ['import { board } from "./board.js";', 'module_syntax'],
  ['export const title = "Board";', 'module_syntax'],
  ['const read = () => import("./board.js");', 'dynamic_code'],
  ['eval("42");', 'dynamic_code'],
  ['new Function("return 42")();', 'dynamic_code'],
  ['const sample = "ghp_' + 'x'.repeat(36) + '";', 'secret'],
  ['const path = "C:\\\\test\\\\notes.md";', 'local_path'],
  ['const path = "/home/someone/notes.md";', 'local_path'],
  ['const endpoint = "http://192.168.1.1:9000";', 'private_address'],
  ['const endpoint = "http://[::1]:9000";', 'private_address'],
  ['const sample = "' + '\\x61'.repeat(40) + '";', 'obfuscated_code'],
  ['// ' + 'x'.repeat(SANDBOX_LIMITS.sourceBytes), 'source_size'],
])('flags a %s rule violation', (worker, rule) => {
  expect(checkSandboxModule(pkg(worker)).errors).toContainEqual(expect.objectContaining({ code: rule }));
});

it('validates the domain and leaves comments, ordinary code, relative paths, and public URLs alone', () => {
  const normal = pkg(`// export default example and eval(22)
const quote = 'import("./other.js")';
const url = 'https://example.com/notes';
const path = 'project/notes.md';
const data = {};
data.export = quote;
await kernel.capability('workspace.files').list();`);
  expect(checkSandboxModule(normal)).toEqual({ errors: [], warnings: [] });
  expect(checkSandboxModule({ ...normal, manifest: { ...normal.manifest, domain: 'trusted' } }).errors)
    .toContainEqual(expect.objectContaining({ code: 'invalid_manifest' }));
});
