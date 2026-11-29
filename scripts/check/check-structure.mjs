import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const reportMode = process.argv.includes('--report');

const DEFAULT_MAX_FILES = 15;
const LARGE_FILE_LINES = 800;

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'target',
  'gen',
  'vendor',
  'artifacts',
  '.wrangler',
  '.vite',
  '.turbo',
  'coverage',
  'build',
  'assets',
  'assets-src',
  'public',
  'brand',
  'icons',
  'illustrations',
  'language-icons',
  'migrations',
  'locales',
]);

const WHITELIST_PREFIXES = [
  'docs/i18n/',
  'tests/markdown-test-workspace/',
];

// Existing oversized directories locked at their current non-test file counts.
// Ratchet rule: counts may only decrease; tighten or remove entries as modules are split.
const RATCHET_LIMITS = {
  'crates/tano-native/src/ssh': 18,
  'packages/editor/src/core': 28,
  'packages/editor/src/markdown': 28,
  'packages/editor/src/plugins': 35,
  'packages/editor/src/views': 18,
  'packages/protocol/src': 40,
  'packages/protocol/src/domain': 16,
  'packages/workbench/src/assistant': 43,
  'packages/workbench/src/assistant/components': 24,
  'packages/workbench/src/composables': 18,
  'packages/workbench/src/documents': 21,
  'packages/workbench/src/documents/components': 36,
  'packages/workbench/src/plans/components': 25,
  'packages/workbench/src/plugins': 35,
  'packages/workbench/src/plugins/components': 29,
  'packages/workbench/src/settings/components': 17,
  'packages/workbench/src/shell': 35,
  'packages/workbench/src/shell/components': 30,
  'packages/workbench/src/styles': 20,
  'packages/workbench/src/workspace': 23,
};

const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', '.npmignore']);

function isTestFile(name) {
  return /\.(?:test|spec)(?:\.[^.]+)?\.(?:ts|tsx|js|jsx|mjs|cjs|vue)$/.test(name);
}

function isWhitelisted(relDir) {
  return WHITELIST_PREFIXES.some((prefix) => relDir === prefix.slice(0, -1) || relDir.startsWith(prefix));
}

const failures = [];
const tips = [];
const largeFiles = [];
const seenDirs = new Set();

// 1. docs/ root may only contain README.md (all guides belong in domain subdirs or docs/i18n/).
const docsDir = path.join(root, 'docs');
if (fs.existsSync(docsDir)) {
  for (const ent of fs.readdirSync(docsDir, { withFileTypes: true })) {
    if (ent.isFile() && !IGNORED_FILES.has(ent.name) && ent.name !== 'README.md') {
      failures.push(`docs/${ent.name}: do not add loose files to docs/ root; place under a domain directory or docs/i18n/`);
    }
  }
}

// 2. Enforce per-directory non-test file count ceiling + ratchet.
function walk(dir) {
  if (!fs.existsSync(dir)) return;
  const relDir = path.relative(root, dir).replaceAll('\\', '/') || '.';
  if (isWhitelisted(relDir)) return;
  seenDirs.add(relDir);

  let nonTest = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (IGNORED_DIRS.has(ent.name)) continue;
      if (ent.name === 'src-tauri' && relDir === 'apps/client') {
        walk(path.join(dir, ent.name, 'src'));
        continue;
      }
      walk(path.join(dir, ent.name));
    } else if (ent.isFile()) {
      if (IGNORED_FILES.has(ent.name)) continue;
      if (!isTestFile(ent.name)) {
        nonTest++;
        if (reportMode && /\.(?:ts|tsx|vue|rs|mjs|js)$/.test(ent.name)) {
          const full = path.join(dir, ent.name);
          const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).length;
          if (lines > LARGE_FILE_LINES) {
            largeFiles.push([lines, `${relDir}/${ent.name}`]);
          }
        }
      }
    }
  }

  const limit = RATCHET_LIMITS[relDir] ?? DEFAULT_MAX_FILES;
  if (nonTest > limit) {
    failures.push(
      `${relDir}: ${nonTest} non-test files exceeds limit ${limit} (create a vertical-slice subdirectory instead of flattening)`,
    );
  } else if (relDir in RATCHET_LIMITS && nonTest < limit) {
    const target = nonTest <= DEFAULT_MAX_FILES ? 'remove from RATCHET_LIMITS' : `tighten ratchet ${limit} -> ${nonTest}`;
    tips.push(`${relDir}: now ${nonTest} non-test files (${target})`);
  }
}

for (const top of ['apps', 'packages', 'crates', 'scripts', 'docs', 'tests']) {
  walk(path.join(root, top));
}

for (const ratchetedDir of Object.keys(RATCHET_LIMITS)) {
  if (!seenDirs.has(ratchetedDir)) {
    tips.push(`${ratchetedDir}: directory no longer exists (remove from RATCHET_LIMITS)`);
  }
}

if (failures.length) {
  console.error(`Structure violations (${failures.length}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `Directory structure verified: ${seenDirs.size} directories checked (default max ${DEFAULT_MAX_FILES} non-test files, ${Object.keys(RATCHET_LIMITS).length} ratcheted).`,
);
if (tips.length) {
  console.log('Ratchet tightening opportunities:');
  for (const t of tips) console.log(`  - ${t}`);
}
if (reportMode && largeFiles.length) {
  largeFiles.sort((a, b) => b[0] - a[0]);
  console.log(`\nLarge source files (> ${LARGE_FILE_LINES} lines, advisory):`);
  for (const [lines, file] of largeFiles.slice(0, 25)) {
    console.log(`  ${String(lines).padStart(5)} lines  ${file}`);
  }
}
