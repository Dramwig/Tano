import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { buildPlugin, buildPluginZip, verifyPlugin } from './plugin-build.mjs';
import { startPluginWatch } from './plugin-watch.mjs';
import { preparePluginRelease, buildPluginCatalog, initPluginCatalog } from './plugin-catalog.mjs';
import { createPlugin } from './plugin-create.mjs';

const [command, input, ...args] = process.argv.slice(2);
const help = 'Usage: npm run plugin -- create <directory> [--template vanilla|vue|react] | pack <directory> [output] [--format json|zip] | verify <package.json|archive.zip> | watch <directory> --origin <app-origin> [--port <port>] | release <package.json> <new-directory> --publisher <id> --source <https-url> --license <license> [--notes <file>] [--category <id>] [--tags <a,b>] [--readme <file>] | catalog-init <reviewed-package-directory> <new-directory> --name <name> --publisher <id> --source <https-url> --license <license> | catalog <reviewed-index.json> <new-directory> --packages <directory> (--previous <published-index.json> | --initial)';
if (!input || !['create', 'pack', 'verify', 'watch', 'release', 'catalog', 'catalog-init'].includes(command)) throw new Error(help);
const target = resolve(input);
if (command === 'create') {
  if (args.length && (args.length !== 2 || args[0] !== '--template')) throw new Error(help);
  await createPlugin(target, args[1] ?? 'vanilla');
  console.log(`Created ${target}. Edit manifest.json and main.ts, then run npm run plugin -- pack "${target}".`);
} else if (command === 'release' || command === 'catalog' || command === 'catalog-init') {
  if (!args[0]) throw new Error(help);
  const options = {};
  const releaseOptions = ['publisher', 'source', 'license', 'notes', 'category', 'tags', 'readme'];
  const allowed = command === 'catalog' ? ['packages', 'previous', 'initial']
    : command === 'catalog-init' ? [...releaseOptions, 'name', 'homepage'] : releaseOptions;
  for (let i = 1; i < args.length; i++) {
    const key = args[i].slice(2);
    if (!args[i].startsWith('--') || !allowed.includes(key) || Object.hasOwn(options, key)) throw new Error(help);
    options[key] = key === 'initial' ? true : args[++i];
    if (!options[key]) throw new Error(help);
  }
  if (command === 'release') {
    const release = await preparePluginRelease(target, resolve(args[0]), options);
    console.log(`Prepared submission ${release.manifest.id}@${release.manifest.version}\nSHA-256 ${release.integrity}\nThis is not published. Submit release.json and packages/ for catalog maintainer review.`);
  } else if (command === 'catalog-init') {
    const catalog = await initPluginCatalog(target, resolve(args[0]), options);
    console.log('Built ' + catalog.name + ' with ' + catalog.releases.length + ' releases.');
  } else {
    if (!options.packages) throw new Error(help);
    const catalog = await buildPluginCatalog(target, resolve(args[0]), options);
    console.log(`Built ${catalog.name}: ${catalog.releases.length} releases. Review and deploy the output to your configured HTTPS catalog host.`);
  }
} else if (command === 'watch') {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--origin', '--port'].includes(args[i]) || !args[i + 1]) throw new Error(help);
    options[args[i].slice(2)] = args[i + 1];
  }
  const watcher = await startPluginWatch(target, { origin: options.origin, port: Number(options.port ?? 0), log: console.log });
  console.log(`Development package URL: ${watcher.url}`);
  console.log('Paste this URL into the installed plugin development mode. Press Ctrl+C to stop.');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void watcher.close(); });
} else if (command === 'pack') {
  let outputArg;
  let format;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--format') {
      format = args[++i];
      if (format !== 'json' && format !== 'zip') throw new Error(help);
    } else if (!args[i].startsWith('--') && !outputArg) {
      outputArg = args[i];
    } else {
      throw new Error(help);
    }
  }
  const resolvedFormat = format ?? (outputArg && outputArg.toLowerCase().endsWith('.zip') ? 'zip' : 'json');
  if (resolvedFormat === 'zip') {
    const { pkg, integrity, archiveBytes, archiveDigest, binaryAssets } = await buildPluginZip(target);
    const destination = resolve(outputArg ?? join(target, `${pkg.manifest.id}-${pkg.manifest.version}.tano-plugin.zip`));
    await writeFile(destination, archiveBytes);
    const assetCount = Object.keys(binaryAssets ?? {}).length;
    console.log(`Packed ${destination} (v2 ZIP, ${archiveBytes.byteLength} bytes, ${assetCount} binary assets)`);
    console.log(`${pkg.manifest.id}@${pkg.manifest.version}\nSHA-256 ${integrity}\nZIP-SHA-256 ${archiveDigest}`);
  } else {
    const { pkg, canonical, integrity } = await buildPlugin(target);
    const destination = resolve(outputArg ?? join(target, `${pkg.manifest.id}-${pkg.manifest.version}.tano-plugin.json`));
    await writeFile(destination, canonical + '\n');
    console.log(`Packed ${destination}`);
    console.log(`${pkg.manifest.id}@${pkg.manifest.version}\nSHA-256 ${integrity}`);
  }
} else {
  const bytes = new Uint8Array(await readFile(target));
  const result = await verifyPlugin(bytes);
  console.log(`${result.pkg.manifest.id}@${result.pkg.manifest.version}\nSHA-256 ${result.integrity}${result.archiveDigest ? `\nZIP-SHA-256 ${result.archiveDigest}` : ''}`);
}
