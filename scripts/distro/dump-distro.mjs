// SPDX-License-Identifier: Apache-2.0
/**
 * Offline distribution manifest & provenance dump CLI (ADR 0003 D11 / W35-14).
 *
 * Usage:
 *   npm run distro:dump
 *   npm run distro:dump -- --distro minimal
 *   npm run distro:dump -- --distro base
 */
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
};
const distroName = readArg('--distro') ?? 'workbench';
const devPreset = readArg('--dev-distro');
const devEnable = readArg('--dev-enable');
const devDisable = readArg('--dev-disable');

if (!['workbench', 'minimal', 'base'].includes(distroName)) {
  console.error(`Unknown --distro "${distroName}". Expected: workbench | minimal | base`);
  process.exit(1);
}

// Load the real TypeScript/Vue entry in-process, without a listening server or a workspace.
const server = await createServer({
  configFile: false,
  plugins: [vue()],
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  ssr: { noExternal: [/^@tano\.page\//] },
});
try {
  const factory = await server.ssrLoadModule('/packages/distro-docs/src/kernel-host/factory/distro-manifest.ts');
  const { composeDevDistro } = await server.ssrLoadModule('/packages/workbench/src/kernel-host/factory/distro-overlay.ts');
  const { describeWorkbenchDistro } = await server.ssrLoadModule('/packages/workbench/src/kernel-host/factory/distro-describe.ts');
  let selected = {
    base: factory.tanoBaseDistroComposed,
    minimal: factory.tanoMinimalDistroComposed,
    workbench: factory.tanoWorkbenchDistroComposed,
  }[distroName];
  if (devPreset || devEnable || devDisable) {
    selected = composeDevDistro(
      selected.manifest,
      { distro: devPreset, enable: devEnable, disable: devDisable },
      { registeredLoaderIds: Object.keys(factory.tanoFactoryModuleLoaders) },
    );
  }
  process.stdout.write(JSON.stringify(describeWorkbenchDistro(selected), null, 2) + '\n');
} finally {
  await server.close();
}
