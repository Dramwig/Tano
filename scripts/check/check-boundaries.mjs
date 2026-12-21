import { collectModuleSpecifiers } from './module-specifiers.mjs';
import { collectL2Edges, checkL2Ratchet } from './l2-domains.mjs';
import { measureSubstrateBaseline } from './substrate-baseline.mjs';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const forbidden = new Set([
  '@tano/server',
  '@tano/sync',
  '@tano/cloud-contracts',
  '@tano/cloud-runtime',
  '@tano/cloud-ui',
  '@tano/collaboration',
  '@hocuspocus/provider',
  '@hocuspocus/server',
  '@milkdown/plugin-collab',
  'yjs',
  'y-prosemirror',
  'y-protocols',
]);

const workspaceDag = new Map([
  ['packages/kernel', new Set()],
  ['packages/protocol', new Set()],
  ['packages/execution', new Set(['@tano.page/kernel', '@tano.page/protocol'])],
  ['packages/markdown', new Set(['@tano.page/protocol'])],
  ['packages/editor', new Set(['@tano.page/protocol', '@tano.page/markdown'])],
  ['packages/workbench', new Set(['@tano.page/kernel', '@tano.page/protocol', '@tano.page/editor'])],
  ['packages/workspace', new Set(['@tano.page/kernel', '@tano.page/protocol', '@tano.page/markdown', '@tano.page/editor', '@tano.page/workbench'])],
  ['packages/distro-docs', new Set(['@tano.page/kernel', '@tano.page/protocol', '@tano.page/execution', '@tano.page/markdown', '@tano.page/editor', '@tano.page/workbench', '@tano.page/workspace'])],
  ['apps/client', new Set(['@tano.page/kernel', '@tano.page/protocol', '@tano.page/execution', '@tano.page/markdown', '@tano.page/editor', '@tano.page/workbench', '@tano.page/workspace', '@tano.page/distro-docs'])],
  ['apps/mcp', new Set(['@tano.page/protocol'])],
]);

const ignoredDirs = new Set(['node_modules', 'target', 'dist', 'gen', '.git', 'assets-src']);
const walk = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? ignoredDirs.has(entry.name)
            ? []
            : walk(path.join(dir, entry.name))
          : [path.join(dir, entry.name)],
      )
    : [];

function packageName(specifier) {
  if (specifier.startsWith('@')) return specifier.split('/').slice(0, 2).join('/');
  return specifier.split('/')[0];
}

function isBareSpecifier(specifier) {
  return (
    !!specifier &&
    !specifier.startsWith('.') &&
    !specifier.startsWith('/') &&
    !specifier.startsWith('node:') &&
    !specifier.startsWith('http:') &&
    !specifier.startsWith('https:') &&
    !specifier.startsWith('data:') &&
    !specifier.startsWith('virtual:')
  );
}

const failures = [];
const l2Edges = new Map();

// 1. Public-vs-private cloud boundary across apps, packages, crates.
for (const folder of ['apps', 'packages', 'crates']) {
  for (const f of walk(path.join(root, folder))) {
    const relative = path.relative(root, f).replaceAll('\\', '/');
    if (path.basename(f) === 'package.json') {
      const p = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const dep of Object.keys({ ...p.dependencies, ...p.devDependencies, ...p.peerDependencies })) {
        if (forbidden.has(dep)) failures.push(`${relative}: private dependency ${dep}`);
      }
    }
    if (/\.(ts|vue|mjs)$/.test(f)) {
      const text = fs.readFileSync(f, 'utf8');
      const source = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
      const inspect = (n) => {
        if (ts.isStringLiteralLike(n)) {
          for (const dep of forbidden) {
            if (n.text === dep || n.text.startsWith(dep + '/')) failures.push(`${relative}: private module ${n.text}`);
          }
        }
        ts.forEachChild(n, inspect);
      };
      inspect(source);
      for (const match of text.matchAll(/(?:from\s*|import\s*\(|require\s*\()(['"])([^'"]+)\1/g)) {
        for (const dep of forbidden) {
          if (match[2] === dep || match[2].startsWith(dep + '/')) failures.push(`${relative}: private import ${match[2]}`);
        }
      }
    }
    if (path.basename(f) === 'Cargo.toml' && /tano-cloud|sync_storage/.test(fs.readFileSync(f, 'utf8'))) {
      failures.push(`${relative}: private native dependency`);
    }
  }
}

for (const p of [
  'apps/server',
  'packages/sync',
  'deploy',
  'compose.yaml',
  'compose.https.yaml',
  'packages/workbench/src/chat.ts',
  'packages/workbench/src/stores/chat.ts',
  'packages/workbench/src/components/ChatView.vue',
  'packages/workbench/src/components/SidebarChat.vue',
  'packages/workbench/src/components/ChatCreateDialog.vue',
]) {
  if (fs.existsSync(path.join(root, p))) failures.push(`Private product path: ${p}`);
}

// 2. Internal package DAG, phantom runtime dependencies, and protocol barrel cycle guard.
for (const [pkgRel, allowedInternal] of workspaceDag) {
  const pkgDir = path.join(root, pkgRel);
  const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const kernelSource = pkgRel === 'packages/kernel';
  if (kernelSource) {
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies']) {
      if (Object.hasOwn(manifest, field)) {
        failures.push(`${pkgRel}/package.json: zero-dependency kernel must not declare ${field}`);
      }
    }
  }
  const declaredRuntime = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);

  for (const dep of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
    if ((dep.startsWith('@tano.page/') || dep.startsWith('@tano/')) && !allowedInternal.has(dep)) {
      failures.push(`${pkgRel}/package.json: disallowed internal dependency ${dep}`);
    }
  }

  if (pkgRel.startsWith('packages/') && manifest.exports && typeof manifest.exports === 'object') {
    for (const [exportKey, exportTarget] of Object.entries(manifest.exports)) {
      if (exportKey.includes('*')) {
        failures.push(`${pkgRel}/package.json: wildcard export "${exportKey}" is forbidden; declare explicit subpaths`);
      }
      if (typeof exportTarget === 'string' && !exportTarget.includes('*')) {
        const resolved = path.resolve(pkgDir, exportTarget);
        if (!fs.existsSync(resolved)) {
          failures.push(`${pkgRel}/package.json: export "${exportKey}" target does not exist (${exportTarget})`);
        }
      }
    }
  }

  const distroSource = pkgRel === 'packages/distro-docs';
  for (const f of walk(path.join(pkgDir, 'src'))) {
    if (/\.(test|spec)(\.[^/\\]+)?\.(ts|tsx|m?js|cjs|jsx|mts|cts)$/.test(f)) continue;
    const sourcePattern = kernelSource || distroSource ? /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|css)$/ : /\.(ts|vue|mjs|css)$/;
    if (!sourcePattern.test(f)) continue;
    const relative = path.relative(root, f).replaceAll('\\', '/');
    const text = fs.readFileSync(f, 'utf8');
    const imports = collectModuleSpecifiers(f, text, kernelSource || distroSource);
    if (distroSource) collectL2Edges(l2Edges, relative.slice(`${pkgRel}/src/`.length), imports);
    for (const { specifier, typeOnly } of imports) {
      if (kernelSource && !/^\.\.?\//.test(specifier)) {
        failures.push(`${relative}: kernel source must use a relative import (${specifier})`);
        continue;
      }
      if (pkgRel === 'packages/protocol' && path.basename(f) !== 'index.ts' && (specifier === './index' || specifier === './index.ts')) {
        failures.push(`${relative}: internal protocol module must not import barrel ./index`);
      }
      if (specifier.startsWith('.')) {
        const resolvedRel = path.relative(root, path.resolve(path.dirname(f), specifier)).replaceAll('\\', '/');
        const targetWs = resolvedRel.split('/').slice(0, 2).join('/');
        if ((kernelSource || targetWs.startsWith('apps/') || targetWs.startsWith('packages/')) && targetWs !== pkgRel) {
          failures.push(`${relative}: cross-workspace relative import ${specifier} must use package export instead`);
        }
        continue;
      }
      if (!isBareSpecifier(specifier)) continue;
      const dep = packageName(specifier);
      if ((dep.startsWith('@tano.page/') || dep.startsWith('@tano/')) && /^@tano(?:\.page)?\/[^/]+\/src(?:\/|$)/.test(specifier)) {
        failures.push(`${relative}: deep internal import ${specifier} is forbidden; use declared package exports`);
      }
      if ((dep.startsWith('@tano.page/') || dep.startsWith('@tano/')) && !allowedInternal.has(dep)) {
        failures.push(`${relative}: disallowed internal import ${specifier}`);
      }
      if (!typeOnly && !declaredRuntime.has(dep)) {
        failures.push(`${relative}: undeclared runtime dependency ${dep} (from ${specifier})`);
      }
      if (pkgRel === 'packages/workbench' && (specifier === '@tano.page/editor/document-model' || specifier === '@tano.page/editor/block-icons')) {
        failures.push(`${relative}: L1 workbench must not import Markdown editor internals (${specifier})`);
      }
      if (pkgRel === 'packages/workbench' && dep.startsWith('@tauri-apps/') && relative !== 'packages/workbench/src/platform/native-bridge.ts') {
        failures.push(`${relative}: direct Tauri import ${specifier} must go through platform/native-bridge.ts`);
      }
      if (pkgRel === 'apps/client' && specifier.startsWith('@tano.page/workbench/components/')) {
        failures.push(`${relative}: use explicit @tano.page/workbench export instead of internal path ${specifier}`);
      }
    }
  }
}

// Independent example: its only library is the kernel, including in test code.
const hello = path.join(root, 'examples/kernel-distros/hello');
for (const file of walk(hello)) {
  const code = fs.readFileSync(file, 'utf8');
  const imports = file.endsWith('package.json')
    ? Object.keys(JSON.parse(code).dependencies ?? {})
    : /\.[cm]?[jt]s$/.test(file) ? collectModuleSpecifiers(file, code, true).map(item => item.specifier) : [];
  for (const spec of imports) {
    if (/^@tano\.page\/kernel(?:\/|$)/.test(spec) || spec.startsWith('node:')) continue;
    if (spec.startsWith('.') && path.resolve(path.dirname(file), spec).startsWith(hello + path.sep)) continue;
    failures.push(`${path.relative(root, file)}: independent example import ${spec}`);
  }
}

// 3. Workbench stores static import cycle guard (both runtime and type-only imports).
const storesDir = path.join(root, 'packages/workbench/src/stores');
if (fs.existsSync(storesDir)) {
  // Shell ports live in stores/ports/; they are part of the same acyclic store graph.
  const storeFiles = [storesDir, path.join(storesDir, 'ports')]
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(entry.name))
        .map((entry) => path.join(dir, entry.name)),
    );
  const storeFileSet = new Set(storeFiles);
  const storeGraph = new Map();
  for (const f of storeFiles) {
    const deps = new Set();
    const text = fs.readFileSync(f, 'utf8');
    for (const { specifier } of collectModuleSpecifiers(f, text)) {
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
      const base = path.resolve(path.dirname(f), specifier);
      const candidates = [base, `${base}.ts`, path.join(base, 'index.ts')];
      const hit = candidates.find((candidate) => storeFileSet.has(candidate));
      if (hit) deps.add(hit);
    }
    storeGraph.set(f, [...deps].sort());
  }

  const state = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = visited
  const stack = [];
  const visitStore = (node) => {
    state.set(node, 1);
    stack.push(node);
    for (const next of storeGraph.get(node) ?? []) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const start = stack.indexOf(next);
        const chain = [...stack.slice(start), next]
          .map((item) => path.relative(storesDir, item).replaceAll('\\', '/'))
          .join(' -> ');
        failures.push(`packages/workbench/src/stores: cyclic import detected (${chain})`);
      } else if (nextState === 0) {
        visitStore(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const f of storeFiles.sort()) {
    if ((state.get(f) ?? 0) === 0) visitStore(f);
  }
}

// 4. Workbench shell-to-business isolation guard (ADR 0002 / M3 + M4).
// Shell-owned files (App.vue, shell/**, composables/**, and stores/workspace*.ts with zero exemptions)
// must not directly import any business domain directory or business store.
// All 10 business domains (assistant, data-tables, mail, objects, plan-sync, plans, plugins, ssh, suggestions, updates)
// have zero entries here and must never re-enter.
const workbenchSrcDir = path.join(root, 'packages/workbench/src');
const shellForbiddenBusinessDirs = new Set([
  'assistant',
  'data-tables',
  'git',
  'import',
  'mail',
  'objects',
  'plan-sync',
  'plans',
  'plugins',
  'ssh',
  'suggestions',
  'templates',
  'updates',
]);
const shellForbiddenBusinessStores = new Set([
  'stores/mail',
  'stores/plans',
  'stores/plan-sync',
  'stores/suggestions',
  'stores/updates',
]);
const shellBusinessImportRatchet = new Map();

if (fs.existsSync(workbenchSrcDir)) {
  const shellFiles = [
    path.join(workbenchSrcDir, 'App.vue'),
    ...walk(path.join(workbenchSrcDir, 'shell')),
    ...walk(path.join(workbenchSrcDir, 'shells')),
    ...walk(path.join(workbenchSrcDir, 'composables')),
    ...[storesDir, path.join(storesDir, 'ports')]
      .filter((dir) => fs.existsSync(dir))
      .flatMap((dir) =>
        fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isFile() && entry.name.startsWith('workspace') && entry.name.endsWith('.ts'))
          .map((entry) => path.join(dir, entry.name)),
      ),
  ].filter(
    (f) => fs.existsSync(f) && /\.(ts|vue|mjs)$/.test(f) && !/\.(test|spec)(\.[^/\\]+)?\.(ts|vue|mjs)$/.test(f),
  );

  const seenRatchetEdges = new Set();
  for (const f of shellFiles) {
    const sourceRel = path.relative(workbenchSrcDir, f).replaceAll('\\', '/');
    const allowedTargets = new Set(shellBusinessImportRatchet.get(sourceRel) ?? []);
    const text = fs.readFileSync(f, 'utf8');
    for (const { specifier } of collectModuleSpecifiers(f, text)) {
      if (!specifier.startsWith('.')) continue;
      const targetRel = path
        .relative(workbenchSrcDir, path.resolve(path.dirname(f), specifier))
        .replaceAll('\\', '/')
        .replace(/\.(ts|vue|mjs)$/, '');
      const topDir = targetRel.split('/')[0];
      if (!shellForbiddenBusinessDirs.has(topDir) && !shellForbiddenBusinessStores.has(targetRel)) continue;
      if (allowedTargets.has(targetRel)) {
        seenRatchetEdges.add(`${sourceRel} -> ${targetRel}`);
      } else {
        failures.push(
          `packages/workbench/src/${sourceRel}: disallowed shell-to-business import ${targetRel} (route through workbench contributions or kernel capability)`,
        );
      }
    }
  }

  // `tano.ui-tree-inspector` (ADR 0002 D2): only the module itself and the distro loader may
  // reach the inspector window; the shell, windows and tabs read its contributed region instead.
  const inspectorTargets = ['ui-tree/inspector', 'ui-tree/components/UiTreeInspectorWindow'];
  const inspectorImporters = new Set(['kernel-host/factory/distro-manifest.ts']);
  for (const f of walk(workbenchSrcDir)) {
    if (!/\.(ts|vue|mjs)$/.test(f) || /\.(test|spec)(\.[^/\\]+)?\.(ts|vue|mjs)$/.test(f)) continue;
    const sourceRel = path.relative(workbenchSrcDir, f).replaceAll('\\', '/');
    if (sourceRel.startsWith('ui-tree/inspector/') || inspectorImporters.has(sourceRel)) continue;
    const text = fs.readFileSync(f, 'utf8');
    for (const { specifier } of collectModuleSpecifiers(f, text)) {
      if (!specifier.startsWith('.')) continue;
      const targetRel = path
        .relative(workbenchSrcDir, path.resolve(path.dirname(f), specifier))
        .replaceAll('\\', '/')
        .replace(/\.(ts|vue|mjs)$/, '');
      if (inspectorTargets.some((target) => targetRel === target || targetRel.startsWith(`${target}/`))) {
        failures.push(
          `packages/workbench/src/${sourceRel}: disallowed import ${targetRel} (the AUTP inspector belongs to tano.ui-tree-inspector; read its contributed region)`,
        );
      }
    }
  }

  for (const [sourceRel, targets] of shellBusinessImportRatchet) {
    for (const targetRel of targets) {
      if (!seenRatchetEdges.has(`${sourceRel} -> ${targetRel}`)) {
        failures.push(
          `scripts/check/check-boundaries.mjs: stale shellBusinessImportRatchet entry (${sourceRel} -> ${targetRel}); remove it to tighten M3 isolation`,
        );
      }
    }
  }
}

// 5. Plugin sandbox unification guard (ADR 0002 / M6b Phase 2 — zero whitelist).
// `packages/workbench/src/plugins/**` must never build its own Worker/SharedWorker/iframe
// or directly import low-level `workerFrame` / `viewFrame` primitives; all execution and
// view hosting must flow through `@tano/kernel` + `kernel-host`.
const pluginsSrcDir = path.join(root, 'packages/workbench/src/plugins');
if (fs.existsSync(pluginsSrcDir)) {
  for (const f of walk(pluginsSrcDir)) {
    if (/\.(test|spec)(\.[^/\\]+)?\.(ts|tsx|m?js|cjs|jsx|mts|cts|vue)$/.test(f)) continue;
    if (!/\.(ts|vue|mjs|js)$/.test(f)) continue;
    const relative = path.relative(root, f).replaceAll('\\', '/');
    const text = fs.readFileSync(f, 'utf8');
    if (/\bnew\s+(?:Shared)?Worker\s*\(/.test(text)) {
      failures.push(`${relative}: self-built Worker is forbidden under plugins/ (use @tano/kernel SandboxExecutor)`);
    }
    if (/createElement\s*\(\s*['"]iframe['"]|<iframe\b/i.test(text)) {
      failures.push(`${relative}: self-built iframe is forbidden under plugins/ (use kernel-host/kernel/view-host.ts)`);
    }
    if (/\b(?:workerFrame|viewFrame)\b/.test(text)) {
      failures.push(`${relative}: direct workerFrame/viewFrame usage is forbidden under plugins/ (route through @tano/kernel and kernel-host)`);
    }
  }
}

// 6. Workbench L1-to-L2/L3 isolation guard (ADR 0003 / W1 — only-shrink ratchet).
// L1 workbench base files must not add new imports into L2/L3 directories or workspace/business stores.
// Existing couplings are tracked in scripts/check/l1-layer-ratchet.json and must shrink to zero by W3.
const l1RatchetPath = path.join(root, 'scripts/check/l1-layer-ratchet.json');
if (fs.existsSync(workbenchSrcDir) && fs.existsSync(l1RatchetPath)) {
  const l1Dirs = new Set([
    'appearance',
    'composables',
    'fonts',
    'help',
    'i18n',
    'kernel-host',
    'platform',
    'settings',
    'shell',
    'shells',
    'styles',
    'tabs',
    'ui-tree',
    'windows',
  ]);
  const l1RootFiles = new Set(['App.vue', 'runtime.ts', 'features.ts']);
  const l1ForbiddenTopDirs = new Set([
    'workspace',
    'assistant',
    'objects',
    'data-tables',
    'git',
    'import',
    'mail',
    'office-preview',
    'plan-sync',
    'plans',
    'ssh',
    'suggestions',
    'templates',
    'updates',
  ]);
  const l1AllowedHostTargets = new Set([
    'kernel/tool-definitions',
    'plugins/runtime/kernel-plugin-bridge',
    'plugins/kernel/capability-map',
    'plugins/kernel/tano-worker-shim',
  ]);
  const isL1ForbiddenTarget = (targetRel) => {
    if (l1AllowedHostTargets.has(targetRel)) return false;
    const top = targetRel.split('/')[0];
    if (l1ForbiddenTopDirs.has(top)) return true;
    if (top === 'documents' || top === 'files') return true;
    if (/^stores\/workspace/.test(targetRel)) return true;
    if (shellForbiddenBusinessStores.has(targetRel)) return true;
    if (targetRel === 'kernel/assistant-tools') return true;
    return false;
  };

  const l1RatchetJson = JSON.parse(fs.readFileSync(l1RatchetPath, 'utf8'));
  const l1RatchetEntries = new Map(Object.entries(l1RatchetJson.entries ?? {}));
  const seenL1RatchetEdges = new Set();

  for (const f of walk(workbenchSrcDir)) {
    if (!/\.(ts|vue|mjs)$/.test(f) || /\.(test|spec)(\.[^/\\]+)?\.(ts|vue|mjs)$/.test(f)) continue;
    const sourceRel = path.relative(workbenchSrcDir, f).replaceAll('\\', '/');
    const top = sourceRel.split('/')[0];
    const isL1 =
      l1RootFiles.has(sourceRel) ||
      l1Dirs.has(top) ||
      sourceRel.startsWith('stores/ports/') ||
      sourceRel === 'kernel/bridge.ts' ||
      sourceRel === 'kernel/AgentSuiteNotices.vue';
    if (!isL1) continue;
    if (sourceRel.startsWith('kernel-host/factory/distro-manifest') || sourceRel.startsWith('ui-tree/inspector/')) {
      continue;
    }

    const allowedTargets = new Set(l1RatchetEntries.get(sourceRel) ?? []);
    const text = fs.readFileSync(f, 'utf8');
    for (const { specifier } of collectModuleSpecifiers(f, text)) {
      if (!specifier.startsWith('.')) continue;
      const targetRel = path
        .relative(workbenchSrcDir, path.resolve(path.dirname(f), specifier))
        .replaceAll('\\', '/')
        .replace(/\.(ts|vue|mjs)$/, '');
      if (!isL1ForbiddenTarget(targetRel)) continue;
      if (allowedTargets.has(targetRel)) {
        seenL1RatchetEdges.add(`${sourceRel} -> ${targetRel}`);
      } else {
        failures.push(
          `packages/workbench/src/${sourceRel}: disallowed L1-to-L2/L3 import ${targetRel} (ADR 0003 W1; route through workbench capabilities or contributions)`,
        );
      }
    }
  }

  for (const [sourceRel, targets] of l1RatchetEntries) {
    if (!Array.isArray(targets) || targets.length === 0) {
      failures.push(`scripts/check/l1-layer-ratchet.json: empty ratchet entry for ${sourceRel}; remove it`);
      continue;
    }
    for (const targetRel of targets) {
      if (!seenL1RatchetEdges.has(`${sourceRel} -> ${targetRel}`)) {
        failures.push(
          `scripts/check/l1-layer-ratchet.json: stale entry (${sourceRel} -> ${targetRel}); remove it to tighten ADR 0003 W1 isolation`,
        );
      }
    }
  }
}

// ADR 0005 D4. Only the original source file -> target domain edges may remain.
const l2Baseline = JSON.parse(fs.readFileSync(path.join(root, 'scripts/check/l2-domain-ratchet.json'), 'utf8'));
failures.push(...checkL2Ratchet(l2Edges, l2Baseline.entries));

// 7. ADR 0006 T1: Zero business-domain terminology in trusted host source code.
const substrate = measureSubstrateBaseline();
for (const hit of substrate.t1.hits) {
  failures.push(`${hit.file}:${hit.line}: ADR 0006 T1 business-term violation in trusted host [${hit.term} <- ${hit.identifier}]`);
}

// 8. ADR 0007 S1: Trusted host & neutral protocol layers must not import factory shell paradigms.
if (fs.existsSync(workbenchSrcDir)) {
  const noShellPrefixes = [
    'trusted-host/',
    'kernel-host/trust-surface/',
    'kernel-host/kernel/',
    'kernel-host/factory/',
    'seed/',
    'shell/contributions/',
  ];
  const noShellFiles = new Set([
    'kernel-host/shell-manager.ts',
    'kernel-host/shell-bootstrap.ts',
    'composition/approval.ts',
    'composition/install-lock.ts',
  ]);
  const zeroFrameworkPrefixes = [
    'trusted-host/',
    'kernel-host/trust-surface/',
    'seed/',
  ];
  const zeroFrameworkFiles = new Set([
    'kernel-host/shell-manager.ts',
    'kernel-host/shell-bootstrap.ts',
    'composition/approval.ts',
    'composition/install-lock.ts',
  ]);
  for (const f of walk(workbenchSrcDir)) {
    if (!/\.(ts|vue|mjs)$/.test(f) || /\.(test|spec)(\.[^/\\]+)?\.(ts|vue|mjs)$/.test(f)) continue;
    const sourceRel = path.relative(workbenchSrcDir, f).replaceAll('\\', '/');
    const checkNoShell = noShellFiles.has(sourceRel) || noShellPrefixes.some((p) => sourceRel.startsWith(p));
    const checkZeroFw = zeroFrameworkFiles.has(sourceRel) || zeroFrameworkPrefixes.some((p) => sourceRel.startsWith(p));
    if (!checkNoShell && !checkZeroFw) continue;
    const text = fs.readFileSync(f, 'utf8');
    for (const { specifier } of collectModuleSpecifiers(f, text)) {
      if (checkZeroFw && (specifier === 'vue' || specifier === 'pinia')) {
        failures.push(`packages/workbench/src/${sourceRel}: ADR 0007 S1 trusted-host layer must not import ${specifier}`);
      }
      if (checkNoShell && specifier.startsWith('.')) {
        const targetRel = path
          .relative(workbenchSrcDir, path.resolve(path.dirname(f), specifier))
          .replaceAll('\\', '/')
          .replace(/\.(ts|vue|mjs)$/, '');
        if (targetRel === 'shells' || targetRel.startsWith('shells/')) {
          failures.push(`packages/workbench/src/${sourceRel}: ADR 0007 S1 disallowed import of shell paradigm ${targetRel}`);
        }
      }
    }
  }
}

// 9. Rust tano-native trusted primitives must not import business domain modules (Wave 4 / ADR 0006).
const nativeSrcDir = path.join(root, 'crates/tano-native/src');
if (fs.existsSync(nativeSrcDir)) {
  const nativePrimitivePaths = [
    'storage',
    'execution',
    'terminal',
    'browser',
    'readonly',
    'profiles',
    'plugins',
    'models',
    'activation.rs',
    'process_tree.rs',
    'temporary.rs',
    'error.rs',
    'workspace/identity.rs',
    'workspace/identity_manifest.rs',
    'workspace/lock.rs',
  ];
  const nativeDomainRe = /\bcrate::(mail|plans|ssh|assistant|import|model_gateway|live_bridge|readonly_imap)\b/g;
  // Only-shrink allowlist for the two remaining SSH storage/plugin bridge hooks.
  const nativePrimitiveDomainRatchet = new Map([
    ['storage/session.rs', new Set(['ssh'])],
    ['plugins/native.rs', new Set(['ssh'])],
  ]);
  const seenNativeRatchet = new Set();

  for (const rel of nativePrimitivePaths) {
    const full = path.join(nativeSrcDir, rel);
    if (!fs.existsSync(full)) continue;
    const files = fs.statSync(full).isDirectory() ? walk(full) : [full];
    for (const f of files) {
      if (!f.endsWith('.rs') || f.endsWith('_tests.rs') || path.basename(f) === 'tests.rs' || f.replaceAll('\\', '/').includes('/tests/')) {
        continue;
      }
      const sourceRel = path.relative(nativeSrcDir, f).replaceAll('\\', '/');
      const raw = fs.readFileSync(f, 'utf8');
      const testIdx = raw.indexOf('#[cfg(test)]');
      const nonTest = testIdx === -1 ? raw : raw.slice(0, testIdx);
      const allowed = nativePrimitiveDomainRatchet.get(sourceRel) ?? new Set();
      for (const match of nonTest.matchAll(nativeDomainRe)) {
        const domain = match[1];
        if (allowed.has(domain)) {
          seenNativeRatchet.add(`${sourceRel} -> ${domain}`);
        } else {
          failures.push(
            `crates/tano-native/src/${sourceRel}: trusted primitive must not import business domain crate::${domain}`,
          );
        }
      }
    }
  }
  for (const [sourceRel, domains] of nativePrimitiveDomainRatchet) {
    for (const domain of domains) {
      if (!seenNativeRatchet.has(`${sourceRel} -> ${domain}`)) {
        failures.push(
          `scripts/check/check-boundaries.mjs: stale nativePrimitiveDomainRatchet entry (${sourceRel} -> ${domain}); remove it`,
        );
      }
    }
  }
}

if (failures.length) throw new Error([...new Set(failures)].join('\n'));
const pairs = [...l2Edges].flatMap(([file, targets]) => [...targets].map(target => `${file.split('/')[0]} -> ${target}`));
console.log(`L2 domain ratchet: ${l2Edges.size} files, ${pairs.length} edges, ${new Set(pairs).size} directed domain pairs.`);
console.log(`ADR 0006 T1 trusted host: ${substrate.t1.hits.length} business-term hits (${substrate.t1.fileCount} files / ${substrate.t1.totalLoc} LOC).`);
console.log('Public, DAG, zero-dependency kernel, explicit-exports, phantom-dependency, store-acyclic, shell-isolation, plugin-sandbox-unification, l1-layer-isolation, l2-domain-isolation, trusted-host-t1, replaceable-shell-s1, native-primitive-isolation, and protocol-barrel boundaries verified.');
