// SPDX-License-Identifier: Apache-2.0
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(TOOL_ROOT, '../..');

export const AVAILABLE_TEMPLATES = Object.freeze(['minimal', 'board', 'csv-viewer']);

const REPO_TEMPLATE_PATHS = {
  minimal: join(REPO_ROOT, 'examples', 'create-tano-app'),
  board: join(REPO_ROOT, 'examples', 'workbench-distros', 'board'),
  'csv-viewer': join(REPO_ROOT, 'examples', 'workbench-distros', 'csv-viewer'),
};

const SKIP_DIRS = new Set(['node_modules', 'dist', '.vite', '.git']);

export function toPackageName(input) {
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '');
  return normalized || 'my-tano-app';
}

export function parseCliArgs(argv) {
  const result = {
    targetDir: '',
    template: 'minimal',
    name: '',
    coreVersion: '',
    force: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '-v' || arg === '--version') {
      result.version = true;
    } else if (arg === '-f' || arg === '--force') {
      result.force = true;
    } else if (arg === '-t' || arg === '--template') {
      result.template = argv[++i] ?? '';
    } else if (arg.startsWith('--template=')) {
      result.template = arg.slice('--template='.length);
    } else if (arg === '-n' || arg === '--name') {
      result.name = argv[++i] ?? '';
    } else if (arg.startsWith('--name=')) {
      result.name = arg.slice('--name='.length);
    } else if (arg === '--core-version') {
      result.coreVersion = argv[++i] ?? '';
    } else if (arg.startsWith('--core-version=')) {
      result.coreVersion = arg.slice('--core-version='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!result.targetDir) {
      result.targetDir = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return result;
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function resolveTemplateDir(template) {
  if (!AVAILABLE_TEMPLATES.includes(template)) {
    throw new Error(
      `Unknown template "${template}". Available templates: ${AVAILABLE_TEMPLATES.join(', ')}`,
    );
  }
  const bundled = join(TOOL_ROOT, 'templates', template);
  if (await exists(bundled)) return bundled;
  const repoSource = REPO_TEMPLATE_PATHS[template];
  if (await exists(repoSource)) return repoSource;
  throw new Error(`Template source not found for "${template}"`);
}

export async function scaffoldTanoApp({
  targetDir,
  template = 'minimal',
  name = '',
  coreVersion = '',
  force = false,
  cwd = process.cwd(),
}) {
  if (!targetDir) {
    throw new Error('Target directory is required (e.g. create-tano-app my-app)');
  }
  const destination = resolve(cwd, targetDir);
  if (await exists(destination)) {
    const entries = await readdir(destination);
    if (entries.length > 0 && !force) {
      throw new Error(`Target directory is not empty: ${destination} (use --force to overwrite)`);
    }
  }

  const templateDir = await resolveTemplateDir(template);
  await mkdir(destination, { recursive: true });
  await cp(templateDir, destination, {
    recursive: true,
    force: true,
    filter: (source) => !SKIP_DIRS.has(basename(source)),
  });

  const packageName = toPackageName(name || basename(destination));
  const pkgPath = join(destination, 'package.json');
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  pkg.name = packageName;
  if (coreVersion && pkg.dependencies) {
    for (const dep of Object.keys(pkg.dependencies)) {
      if (dep.startsWith('@tano.page/')) {
        pkg.dependencies[dep] = coreVersion;
      }
    }
  }
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

  const htmlPath = join(destination, 'index.html');
  if (await exists(htmlPath)) {
    const html = await readFile(htmlPath, 'utf8');
    const updated = html.replace(/<title>[^<]*<\/title>/, `<title>${packageName}</title>`);
    if (updated !== html) {
      await writeFile(htmlPath, updated, 'utf8');
    }
  }

  return {
    destination,
    packageName,
    template,
    coreVersion:
      coreVersion ||
      pkg.dependencies?.['@tano.page/workbench'] ||
      pkg.dependencies?.['@tano.page/kernel'] ||
      '',
  };
}

export async function resolveLatestPublishedCoreVersion({
  registry = process.env.npm_config_registry || 'https://registry.npmjs.org',
  fetchImpl = globalThis.fetch,
  fallback = '0.21.0',
} = {}) {
  if (typeof fetchImpl !== 'function') return fallback;
  const base = registry.replace(/\/+$/, '');
  try {
    const response = await fetchImpl(`${base}/@tano.page%2fworkbench/latest`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return fallback;
    const payload = await response.json();
    if (typeof payload?.version === 'string' && /^\d+\.\d+\.\d+/.test(payload.version)) {
      return payload.version;
    }
  } catch {
    // Fall back to known published Core version when offline or behind restricted network.
  }
  return fallback;
}

export function formatHelp() {
  return [
    'Usage: create-tano-app <directory> [options]',
    '',
    'Options:',
    `  -t, --template <name>      Template (${AVAILABLE_TEMPLATES.join(' | ')}; default: minimal)`,
    '  -n, --name <pkg-name>      Package name (defaults to directory basename)',
    '  --core-version <version>   Override @tano.page/* dependency version',
    '  -f, --force                Overwrite non-empty target directory',
    '  -v, --version              Show CLI version',
    '  -h, --help                 Show this help message',
  ].join('\n');
}
