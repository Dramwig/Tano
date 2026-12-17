#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatHelp,
  parseCliArgs,
  resolveLatestPublishedCoreVersion,
  scaffoldTanoApp,
} from '../src/scaffold.mjs';

const pkgPath = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'package.json');

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(formatHelp());
    return;
  }
  if (args.version) {
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
    console.log(`${pkg.name} ${pkg.version}`);
    return;
  }
  const coreVersion = args.coreVersion || (await resolveLatestPublishedCoreVersion());
  const result = await scaffoldTanoApp({ ...args, coreVersion });
  const rel = relative(process.cwd(), result.destination) || '.';
  console.log(`Created ${result.packageName} (${result.template}) in ${result.destination}`);
  console.log(`\nNext steps:\n  cd ${rel}\n  npm install\n  npm run dev`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  console.error('\nRun with --help for usage.');
  process.exitCode = 1;
});
