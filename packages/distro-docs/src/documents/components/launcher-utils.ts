import { basename, type FileEntry } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n';
import {
  resolveBrowserInput,
  type BrowserSearchEngineId,
} from '../../browser/types';

export type LauncherInputIntent =
  | { kind: 'url'; url: string; display: string }
  | { kind: 'shell'; command: string; explicit: boolean }
  | { kind: 'general' };

const STANDALONE_SHELL_COMMANDS = new Set([
  'ls',
  'll',
  'la',
  'pwd',
  'dir',
  'cls',
  'clear',
  'whoami',
  'hostname',
  'date',
  'uptime',
  'top',
  'htop',
  'ipconfig',
  'ifconfig',
  'env',
  'ps',
  'df',
  'free',
  'uname',
]);

const PREFIX_SHELL_COMMANDS = new Set([
  ...STANDALONE_SHELL_COMMANDS,
  'git',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'node',
  'deno',
  'python',
  'python3',
  'py',
  'pip',
  'pip3',
  'uv',
  'cargo',
  'rustc',
  'rustup',
  'go',
  'docker',
  'docker-compose',
  'kubectl',
  'helm',
  'curl',
  'wget',
  'ssh',
  'scp',
  'rsync',
  'cd',
  'mkdir',
  'rmdir',
  'rm',
  'cp',
  'mv',
  'cat',
  'echo',
  'printf',
  'grep',
  'rg',
  'fd',
  'find',
  'sed',
  'awk',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'chmod',
  'chown',
  'kill',
  'tasklist',
  'taskkill',
  'ping',
  'tracert',
  'traceroute',
  'nslookup',
  'dig',
  'netstat',
  'code',
  'vim',
  'nvim',
  'make',
  'cmake',
  'brew',
  'winget',
  'choco',
  'scoop',
  'apt',
  'apt-get',
  'pacman',
  'gh',
  'tauri',
  'vitest',
  'jest',
  'pytest',
  'eslint',
  'prettier',
  'tsc',
  'sqlite3',
  'psql',
  'mysql',
  'redis-cli',
  'ffmpeg',
  'tar',
  'zip',
  'unzip',
  'pwsh',
  'powershell',
  'cmd',
  'bash',
  'sh',
  'zsh',
]);

/**
 * Classifies launcher search input so URLs, shell commands, and general queries
 * adaptively surface the most relevant primary action.
 */
export function detectLauncherInputIntent(
  rawQuery: string,
  searchEngineId?: BrowserSearchEngineId,
): LauncherInputIntent {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { kind: 'general' };

  // Explicit shell prefix: `$ cmd` or `> cmd`
  const explicitShell = /^(?:\$|>)\s+(.+)$/.exec(trimmed);
  if (explicitShell) {
    const command = explicitShell[1]!.trim();
    if (command) return { kind: 'shell', command, explicit: true };
  }

  // URL / domain / localhost / IP
  const resolved = resolveBrowserInput(trimmed, searchEngineId);
  if (resolved.ok && resolved.kind === 'url') {
    return { kind: 'url', url: resolved.url, display: trimmed };
  }

  // Executable script path (`./script`, `.\script`)
  if (/^\.[\\/]\S+/.test(trimmed)) {
    return { kind: 'shell', command: trimmed, explicit: false };
  }

  // Shell operators / chaining (`&&`, `||`, pipe ` | `)
  if (/\s(&&|\|\||\|)\s/.test(trimmed)) {
    return { kind: 'shell', command: trimmed, explicit: false };
  }

  // Known CLI command + arguments, or standalone unambiguous command
  const firstToken = trimmed.split(/\s+/, 1)[0]!.toLowerCase();
  const hasArgs = /\s/.test(trimmed);
  if (hasArgs && PREFIX_SHELL_COMMANDS.has(firstToken)) {
    return { kind: 'shell', command: trimmed, explicit: false };
  }
  if (!hasArgs && STANDALONE_SHELL_COMMANDS.has(firstToken)) {
    return { kind: 'shell', command: trimmed, explicit: false };
  }

  return { kind: 'general' };
}

export interface MountDescriptor {
  prefix: string;
  path: string;
}

function slashPath(raw: string): string {
  return raw.replaceAll('\\', '/').replace(/\/+$/, '');
}

/** Windows drive paths live on a case-insensitive filesystem. */
function isCaseInsensitivePath(slashed: string): boolean {
  return /^[a-zA-Z]:\//.test(slashed);
}

/**
 * Deduplicates files from overlapping unified-space mounts (for example, when both
 * `Desktop` and `Desktop/obsidian-notes` are mounted) by canonical real path,
 * keeping the entry belonging to the deeper mount.
 */
export function deduplicateWorkspaceFiles(
  files: readonly FileEntry[],
  mounts: readonly MountDescriptor[],
): FileEntry[] {
  if (mounts.length <= 1) return [...files];

  const normalizedMounts = mounts
    .filter((mount) => mount.prefix && mount.path)
    .map((mount) => {
      const realPath = slashPath(mount.path);
      return {
        prefix: mount.prefix,
        prefixSlash: `${mount.prefix}/`,
        realPath,
        caseInsensitive: isCaseInsensitivePath(realPath),
      };
    });

  if (normalizedMounts.length <= 1) return [...files];

  const bestByRealPath = new Map<string, { file: FileEntry; depth: number; index: number }>();
  const unmounted: Array<{ file: FileEntry; index: number }> = [];

  for (let index = 0; index < files.length; index++) {
    const file = files[index]!;
    const mount = normalizedMounts.find((item) => file.path.startsWith(item.prefixSlash));
    if (!mount) {
      unmounted.push({ file, index });
      continue;
    }
    const rel = slashPath(file.path.slice(mount.prefixSlash.length));
    // Fold case across the WHOLE path on Windows: `Desktop/Tano-测试/a.md` and
    // mount `c:/…/desktop/tano-测试` + `a.md` must collapse to one entry.
    const joined = `${mount.realPath}/${rel}`;
    const canonical = mount.caseInsensitive ? joined.toLocaleLowerCase() : joined;
    const depth = mount.realPath.length;
    const existing = bestByRealPath.get(canonical);
    if (!existing || depth > existing.depth) {
      bestByRealPath.set(canonical, { file, depth, index: existing?.index ?? index });
    }
  }

  return [
    ...unmounted,
    ...[...bestByRealPath.values()].map(({ file, index }) => ({ file, index })),
  ]
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.file);
}

export function fileTitleOf(path: string): string {
  return basename(path).replace(/(\.table\.json|\.(md|markdown))$/i, '');
}

/**
 * Compacts a file's parent directory into `挂载名 › 末级目录` (or the single
 * directory name when only one level deep) so rows stay calm and scannable.
 */
export function compactDisplayDir(path: string): string {
  const slash = path.lastIndexOf('/');
  if (slash <= 0) return '';
  const segments = path.slice(0, slash).split('/').filter(Boolean);
  if (!segments.length) return '';
  if (segments.length === 1) return segments[0]!;
  return `${segments[0]} › ${segments[segments.length - 1]}`;
}

/**
 * Scores a file against search terms, prioritizing filename matches over
 * directory/path-only matches.
 * 3 = filename exact or starts with query; 2 = filename contains all terms;
 * 1 = full path contains all terms; 0 = no match.
 */
export function scoreFileSearchMatch(file: Pick<FileEntry, 'path'>, rawQuery: string): number {
  const normalizedQuery = rawQuery.trim().toLocaleLowerCase();
  if (!normalizedQuery) return 0;
  const terms = normalizedQuery.split(/\s+/).filter(Boolean);
  const titleLower = fileTitleOf(file.path).toLocaleLowerCase();
  if (titleLower === normalizedQuery || titleLower.startsWith(normalizedQuery)) return 3;
  if (terms.every((term) => titleLower.includes(term))) return 2;
  const pathLower = file.path.toLocaleLowerCase();
  if (terms.every((term) => pathLower.includes(term))) return 1;
  return 0;
}

export function formatLauncherTime(timestamp: number, now = Date.now()): string {
  if (!timestamp) return '';
  const diffMs = Math.max(0, now - timestamp);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return t('刚刚');
  if (minutes < 60) return t('{0} 分钟前', [minutes]);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const today = new Date(now);
    const target = new Date(timestamp);
    if (
      today.getFullYear() === target.getFullYear() &&
      today.getMonth() === target.getMonth() &&
      today.getDate() === target.getDate()
    ) {
      return t('{0} 小时前', [hours]);
    }
    return t('昨天');
  }
  const days = Math.floor(hours / 24);
  if (days === 1) return t('昨天');
  if (days < 7) return t('{0} 天前', [days]);
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}
