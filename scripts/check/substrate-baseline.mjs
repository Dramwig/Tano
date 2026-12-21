// SPDX-License-Identifier: Apache-2.0
/**
 * ADR 0006 E4 baseline & progress measurement script.
 * Measures:
 * - T1: Zero business-domain terminology in trusted host source code
 * - Metric 1: Factory trusted module count
 * - Metric 2: Trusted host non-test source LOC
 * - Metric 3: Factory modules carrying spec/ ratio
 *
 * Usage:
 *   node scripts/check/substrate-baseline.mjs
 *   node scripts/check/substrate-baseline.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

/**
 * Fixed T1 business-domain terminology list (ADR 0006 E4).
 * Intentionally excludes data formats such as `markdown` (source-of-truth invariant).
 */
export const T1_BUSINESS_TERMS = Object.freeze([
  'mail',
  'calendar',
  'kanban',
  'plans',
  'zotero',
  'excalidraw',
  'mindmap',
  'mind-map',
  'typeset',
  'periodic-notes',
  'daily-report',
  'data-table',
  'data_table',
  'spreadsheet',
  'imap',
  'smtp',
  'caldav',
]);

/**
 * Explicit non-business identifier exemptions (e.g. standard URL scheme names).
 */
export const T1_EXEMPT_IDENTIFIERS = Object.freeze([
  'mailto',
]);

/**
 * Native primitive implementations in `crates/tano-native/src` (ADR 0006 Appendix A.1).
 * Counted as part of the trusted host and audited by T1.
 */
export const NATIVE_PRIMITIVE_PATHS = Object.freeze([
  'crates/tano-native/src/storage',
  'crates/tano-native/src/execution',
  'crates/tano-native/src/terminal',
  'crates/tano-native/src/browser',
  'crates/tano-native/src/readonly',
  'crates/tano-native/src/profiles',
  'crates/tano-native/src/plugins',
  'crates/tano-native/src/models',
  'crates/tano-native/src/workspace/identity.rs',
  'crates/tano-native/src/workspace/identity_manifest.rs',
  'crates/tano-native/src/workspace/lock.rs',
  'crates/tano-native/src/activation.rs',
  'crates/tano-native/src/process_tree.rs',
  'crates/tano-native/src/temporary.rs',
  'crates/tano-native/src/error.rs',
]);

/**
 * Pending native business modules and mixed wiring in `crates/tano-native/src`
 * (ADR 0006 Appendix A.1). Tracked separately as "pending native business" and
 * excluded from T1 until migrated onto generic primitives + sandboxed modules.
 */
export const NATIVE_BUSINESS_PATHS = Object.freeze([
  'crates/tano-native/src/mail',
  'crates/tano-native/src/plans',
  'crates/tano-native/src/ssh',
  'crates/tano-native/src/assistant',
  'crates/tano-native/src/import',
  'crates/tano-native/src/model_gateway',
  'crates/tano-native/src/workspace/git.rs',
  'crates/tano-native/src/workspace/sync.rs',
  'crates/tano-native/src/live_bridge.rs',
  'crates/tano-native/src/ipc',
  'crates/tano-native/src/lib.rs',
]);

/**
 * Trusted host code roots audited by T1 and LOC metrics.
 */
export const TRUSTED_HOST_PATHS = Object.freeze([
  'packages/kernel/src',
  'crates/tano-host/src',
  'packages/workbench/src/kernel-host/kernel',
  'packages/workbench/src/kernel-host/trust-surface',
  'packages/workbench/src/composition/approval.ts',
  ...NATIVE_PRIMITIVE_PATHS,
]);

const SOURCE_EXTS = new Set(['.ts', '.js', '.mjs', '.rs', '.vue']);
const TEST_FILE_RE = /(\.test\.|\.spec\.|__tests__|[\\/]tests?[\\/]|(?:^|[\\/])tests\.rs$|_tests?\.rs$)/i;
const IDENTIFIER_RE = /[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*/g;
const COMPOUND_PAIR_MIN_LEN = 6;

function walkSourceFiles(relTarget) {
  const fullTarget = path.join(repoRoot, relTarget);
  if (!fs.existsSync(fullTarget)) return [];
  const stat = fs.statSync(fullTarget);
  if (stat.isFile()) {
    return SOURCE_EXTS.has(path.extname(fullTarget)) && !TEST_FILE_RE.test(relTarget)
      ? [relTarget.replace(/\\/g, '/')]
      : [];
  }
  const results = [];
  for (const entry of fs.readdirSync(fullTarget, { withFileTypes: true })) {
    const childRel = path.join(relTarget, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'target') continue;
      results.push(...walkSourceFiles(childRel));
    } else if (entry.isFile()) {
      if (SOURCE_EXTS.has(path.extname(entry.name)) && !TEST_FILE_RE.test(childRel)) {
        results.push(childRel.replace(/\\/g, '/'));
      }
    }
  }
  return results;
}

/**
 * Splits a camelCase, PascalCase, snake_case, or kebab-case identifier into
 * lowercase word tokens.
 */
export function tokenizeIdentifier(identifier) {
  if (!identifier) return [];
  return identifier
    .split(/[-_]+/)
    .flatMap((segment) =>
      segment
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .split(/\s+/),
    )
    .map((token) => token.toLowerCase())
    .filter(Boolean);
}

function normalizeTermPatterns(terms) {
  const patterns = [];
  const seen = new Set();
  const multiTokenJoined = new Set();
  for (const term of terms) {
    const tokens = tokenizeIdentifier(term);
    if (tokens.length === 0) continue;
    const key = tokens.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    if (tokens.length > 1) {
      multiTokenJoined.add(tokens.join(''));
    }
    patterns.push({ term: term.toLowerCase(), tokens });
  }
  return patterns.map((pattern) => ({
    ...pattern,
    allowPairConcat:
      pattern.tokens.length === 1 &&
      pattern.tokens[0].length >= COMPOUND_PAIR_MIN_LEN &&
      !multiTokenJoined.has(pattern.tokens[0]),
  }));
}

const DEFAULT_TERM_PATTERNS = normalizeTermPatterns(T1_BUSINESS_TERMS);
const DEFAULT_EXEMPT_SET = new Set(T1_EXEMPT_IDENTIFIERS.map((item) => item.toLowerCase()));

export function isExemptIdentifier(identifier, exemptSet = DEFAULT_EXEMPT_SET) {
  if (!identifier) return false;
  return exemptSet.has(identifier.toLowerCase());
}

/**
 * Finds T1 business-domain term hits in a single source line by tokenizing
 * identifiers and comparing word tokens against the fixed business term list.
 */
export function findBusinessTermHitsInLine(
  line,
  {
    terms = T1_BUSINESS_TERMS,
    exemptIdentifiers = T1_EXEMPT_IDENTIFIERS,
  } = {},
) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
    return [];
  }

  const patterns = terms === T1_BUSINESS_TERMS
    ? DEFAULT_TERM_PATTERNS
    : normalizeTermPatterns(terms);
  const exemptSet = exemptIdentifiers === T1_EXEMPT_IDENTIFIERS
    ? DEFAULT_EXEMPT_SET
    : new Set(exemptIdentifiers.map((item) => item.toLowerCase()));

  const matches = [];
  for (const match of line.matchAll(IDENTIFIER_RE)) {
    const raw = match[0];
    if (isExemptIdentifier(raw, exemptSet)) continue;
    const tokens = tokenizeIdentifier(raw);
    if (tokens.length === 0) continue;

    for (const pattern of patterns) {
      let matched = false;
      const len = pattern.tokens.length;
      for (let i = 0; i <= tokens.length - len; i += 1) {
        let allEqual = true;
        for (let j = 0; j < len; j += 1) {
          if (tokens[i + j] !== pattern.tokens[j]) {
            allEqual = false;
            break;
          }
        }
        if (allEqual) {
          matched = true;
          break;
        }
      }
      if (!matched && pattern.allowPairConcat) {
        const target = pattern.tokens[0];
        for (let i = 0; i < tokens.length - 1; i += 1) {
          if (tokens[i] + tokens[i + 1] === target) {
            matched = true;
            break;
          }
        }
      }
      if (matched) {
        matches.push({ term: pattern.term, identifier: raw });
      }
    }
  }
  return matches;
}

const RUST_CFG_TEST_RE = /^\s*#\[cfg\((?:test|all\(\s*test\b[^)]*\))\)\]/;

/**
 * Replaces inline Rust `#[cfg(test)]` / `#[cfg(all(test, ...))]` items with
 * blank lines so non-test LOC and T1 scans exclude inline unit tests while
 * preserving original 1-based line numbers.
 */
export function maskRustCfgTestLines(lines) {
  const out = [...lines];
  let i = 0;
  while (i < out.length) {
    if (!RUST_CFG_TEST_RE.test(out[i])) {
      i += 1;
      continue;
    }
    out[i] = '';
    i += 1;
    let depth = 0;
    let sawOpenBrace = false;
    while (i < out.length) {
      const line = out[i];
      out[i] = '';
      i += 1;
      // Strip simple quoted strings and line comments before counting braces
      const stripped = line
        .replace(/\/\/.*$/, '')
        .replace(/"(?:\\.|[^"\\])*"/g, '""');
      for (const ch of stripped) {
        if (ch === '{') {
          depth += 1;
          sawOpenBrace = true;
        } else if (ch === '}') {
          depth -= 1;
        }
      }
      if (sawOpenBrace && depth <= 0) break;
      if (!sawOpenBrace && stripped.includes(';')) break;
    }
  }
  return out;
}

function measurePaths(roots, { scanHits = false } = {}) {
  const files = [...new Set(roots.flatMap(walkSourceFiles))].sort();
  const hits = [];
  let totalLoc = 0;
  const locByRoot = {};
  const filesByRoot = {};

  for (const root of roots) {
    locByRoot[root] = 0;
    filesByRoot[root] = 0;
  }

  for (const rel of files) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    const rawLines = content.split(/\r?\n/);
    const lines = rel.endsWith('.rs') ? maskRustCfgTestLines(rawLines) : rawLines;
    const nonEmpty = lines.filter((line) => line.trim().length > 0).length;
    totalLoc += nonEmpty;
    const rootKey = roots.find((p) => rel === p || rel.startsWith(`${p}/`)) ?? rel;
    locByRoot[rootKey] = (locByRoot[rootKey] ?? 0) + nonEmpty;
    filesByRoot[rootKey] = (filesByRoot[rootKey] ?? 0) + 1;

    if (scanHits) {
      lines.forEach((line, idx) => {
        const lineHits = findBusinessTermHitsInLine(line);
        if (lineHits.length === 0) return;
        const snippet = line.trim().slice(0, 120);
        for (const hit of lineHits) {
          hits.push({
            file: rel,
            line: idx + 1,
            term: hit.term,
            identifier: hit.identifier,
            snippet,
          });
        }
      });
    }
  }

  return { fileCount: files.length, totalLoc, filesByRoot, locByRoot, hits };
}

function scanTrustedHost() {
  return measurePaths(TRUSTED_HOST_PATHS, { scanHits: true });
}

function scanPendingNativeBusiness() {
  const { fileCount, totalLoc, filesByRoot, locByRoot } = measurePaths(NATIVE_BUSINESS_PATHS, {
    scanHits: false,
  });
  return {
    roots: NATIVE_BUSINESS_PATHS,
    fileCount,
    totalLoc,
    filesByRoot,
    locByRoot,
  };
}

function scanFactoryModules() {
  const manifestPath = path.join(
    repoRoot,
    'packages/distro-docs/src/kernel-host/factory/distro-manifest.ts',
  );
  const source = fs.readFileSync(manifestPath, 'utf8');

  // Count trusted entries declared in tanoWorkbenchDistroModules
  const trustedMatches = [...source.matchAll(/id:\s*'([^']+)'[\s\S]{0,400}?domain:\s*'trusted'/g)];
  const trustedIds = trustedMatches.map((m) => m[1]);

  // Count sandboxed entries declared in tanoWorkbenchDistroModules + helpers
  const sandboxMatches = [...source.matchAll(/id:\s*'([^']+)'[\s\S]{0,400}?domain:\s*'sandboxed'/g)];
  const appearanceMatches = [...source.matchAll(/appearanceModule\(\s*'([^']+)'/g)];
  const planProviderSection = source.match(/const planProviders = \[([\s\S]*?)\] as const;/)?.[1] ?? '';
  const planProviderCount = [...planProviderSection.matchAll(/\[\s*'([^']+)'/g)].length;

  const sandboxCount = sandboxMatches.length + appearanceMatches.length + planProviderCount;
  const totalFactoryModules = trustedIds.length + sandboxCount;

  // Check factory modules carrying spec/ directories (recursive across distro-docs and workbench seed modules)
  const specRoots = [
    path.join(repoRoot, 'packages/distro-docs/src'),
    path.join(repoRoot, 'packages/workbench/src/seed'),
  ];
  let specCount = 0;
  function countSpecs(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const full = path.join(dir, entry.name);
      if (entry.name === 'spec' && fs.existsSync(path.join(full, 'spec.json'))) {
        specCount += 1;
      } else {
        countSpecs(full);
      }
    }
  }
  for (const dir of specRoots) countSpecs(dir);

  return {
    trustedCount: trustedIds.length,
    trustedIds,
    sandboxCount,
    totalFactoryModules,
    specCount,
    specRatio: totalFactoryModules > 0 ? `${specCount}/${totalFactoryModules}` : '0/0',
  };
}

function readGitStatus() {
  try {
    const sha = execSync('git rev-parse --short HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim();
    const porcelain = execSync('git status --porcelain', { cwd: repoRoot, encoding: 'utf8' }).trim();
    return { sha, dirty: porcelain.length > 0 };
  } catch {
    return { sha: 'unknown', dirty: false };
  }
}

export function measureSubstrateBaseline() {
  const { sha, dirty } = readGitStatus();
  return {
    sha,
    dirty,
    measuredAt: new Date().toISOString().slice(0, 10),
    t1: {
      terms: T1_BUSINESS_TERMS,
      exemptIdentifiers: T1_EXEMPT_IDENTIFIERS,
      roots: TRUSTED_HOST_PATHS,
      ...scanTrustedHost(),
    },
    pendingNativeBusiness: scanPendingNativeBusiness(),
    factoryModules: scanFactoryModules(),
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const report = measureSubstrateBaseline();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const shaLabel = report.dirty ? `${report.sha} (dirty working tree)` : report.sha;
    console.log(`ADR 0006 Substrate Baseline (${report.measuredAt}, SHA ${shaLabel})`);
    console.log(`- T1 trusted host files scanned: ${report.t1.fileCount}`);
    console.log(`- T1 trusted host non-empty LOC: ${report.t1.totalLoc}`);
    for (const [root, loc] of Object.entries(report.t1.locByRoot)) {
      console.log(`    ${root}: ${loc} LOC (${report.t1.filesByRoot[root] ?? 0} files)`);
    }
    console.log(`- T1 business-term hits: ${report.t1.hits.length}`);
    for (const hit of report.t1.hits) {
      console.log(`    ${hit.file}:${hit.line} [${hit.term} <- ${hit.identifier}] ${hit.snippet}`);
    }
    console.log(
      `- Pending native business (excluded from T1): ${report.pendingNativeBusiness.fileCount} files / ${report.pendingNativeBusiness.totalLoc} LOC`,
    );
    for (const [root, loc] of Object.entries(report.pendingNativeBusiness.locByRoot)) {
      console.log(
        `    ${root}: ${loc} LOC (${report.pendingNativeBusiness.filesByRoot[root] ?? 0} files)`,
      );
    }
    console.log(`- Factory trusted modules: ${report.factoryModules.trustedCount}`);
    console.log(`- Factory sandboxed modules: ${report.factoryModules.sandboxCount}`);
    console.log(`- Factory modules with spec/: ${report.factoryModules.specRatio}`);
  }
}
