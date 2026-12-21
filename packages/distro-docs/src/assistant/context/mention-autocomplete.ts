import type { ActivePluginContextProvider } from '@tano.page/workbench/plugins/agent-tools/contracts';

export interface MentionTrigger {
  start: number;
  end: number;
  query: string;
}

export interface MentionFileEntry {
  id: string;
  name: string;
  path: string;
  isAssistantDoc: boolean;
}

export type MentionCandidate =
  | {
      kind: 'plugin';
      key: string;
      entry: ActivePluginContextProvider;
      token: string;
    }
  | {
      kind: 'file';
      key: string;
      file: MentionFileEntry;
      token: string;
    };

const triggerBoundaryPattern = /^[\s,，。；;（([{"']$/;
const mentionBodyPattern = /^[^\s@"'`<>()（）,，。；;]*$/;

/** Detect an active `@` mention (plugin context or workspace file) right before `caret`, ignoring email-like tokens. */
export function detectMentionTrigger(text: string, caret: number): MentionTrigger | null {
  if (caret < 1 || caret > text.length) return null;
  let index = caret - 1;
  while (index >= 0) {
    const ch = text[index]!;
    if (ch === '@') {
      if (index > 0 && !triggerBoundaryPattern.test(text[index - 1]!)) return null;
      const query = text.slice(index + 1, caret);
      if (!mentionBodyPattern.test(query)) return null;
      return { start: index, end: caret, query };
    }
    if (!mentionBodyPattern.test(ch)) return null;
    index--;
  }
  return null;
}

export function filterPluginContextProviders(
  providers: readonly ActivePluginContextProvider[],
  query: string,
): ActivePluginContextProvider[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...providers];
  return providers.filter(
    entry =>
      entry.provider.id.toLocaleLowerCase().includes(needle) ||
      entry.key.toLocaleLowerCase().includes(needle) ||
      entry.provider.label.toLocaleLowerCase().includes(needle) ||
      entry.provider.description.toLocaleLowerCase().includes(needle) ||
      entry.pluginName.toLocaleLowerCase().includes(needle),
  );
}

export function filterWorkspaceMentionFiles(
  files: readonly MentionFileEntry[],
  query: string,
  activeFileId?: string,
  limit = 12,
): MentionFileEntry[] {
  const needle = query.trim().toLocaleLowerCase();
  const scored: { file: MentionFileEntry; score: number }[] = [];

  for (const file of files) {
    const nameLower = file.name.toLocaleLowerCase();
    const pathLower = file.path.toLocaleLowerCase();
    let score = 0;

    if (!needle) {
      score = file.id === activeFileId ? 100 : file.isAssistantDoc ? 50 : 10;
    } else if (nameLower === needle || pathLower === needle) {
      score = 120;
    } else if (nameLower.startsWith(needle)) {
      score = 90;
    } else if (pathLower.startsWith(needle)) {
      score = 75;
    } else if (nameLower.includes(needle)) {
      score = 60;
    } else if (pathLower.includes(needle)) {
      score = 40;
    } else {
      continue;
    }

    if (file.id === activeFileId) score += 15;
    if (file.isAssistantDoc) score += 5;
    scored.push({ file, score });
  }

  scored.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
  return scored.slice(0, limit).map(item => item.file);
}

export function buildMentionCandidates(
  providers: readonly ActivePluginContextProvider[],
  files: readonly MentionFileEntry[],
  query: string,
  activeFileId?: string,
  fileLimit = 12,
): MentionCandidate[] {
  const matchedProviders = filterPluginContextProviders(providers, query).map<MentionCandidate>(entry => ({
    kind: 'plugin',
    key: `plugin:${entry.key}`,
    entry,
    token: formatPluginMentionToken(entry, providers),
  }));
  const matchedFiles = filterWorkspaceMentionFiles(files, query, activeFileId, fileLimit).map<MentionCandidate>(
    file => ({
      kind: 'file',
      key: `file:${file.id}`,
      file,
      token: `@${file.path}`,
    }),
  );
  return [...matchedProviders, ...matchedFiles];
}

/** Disambiguate duplicate short provider IDs across plugins using `@pluginId:providerId`. */
export function formatPluginMentionToken(
  entry: ActivePluginContextProvider,
  allProviders: readonly ActivePluginContextProvider[],
): string {
  const id = entry.provider.id.toLowerCase();
  const duplicates = allProviders.filter(item => item.provider.id.toLowerCase() === id).length;
  return duplicates > 1 ? `@${entry.key}` : `@${entry.provider.id}`;
}

export function applyMentionSelection(
  text: string,
  trigger: MentionTrigger,
  entry: ActivePluginContextProvider,
  allProviders: readonly ActivePluginContextProvider[],
): { text: string; caret: number; token: string } {
  const token = formatPluginMentionToken(entry, allProviders);
  return replaceTriggerWithToken(text, trigger, token);
}

export function applyFileMentionSelection(
  text: string,
  trigger: MentionTrigger,
  file: MentionFileEntry,
): { text: string; caret: number; token: string } {
  const token = `@${file.path}`;
  return replaceTriggerWithToken(text, trigger, token);
}

function replaceTriggerWithToken(
  text: string,
  trigger: MentionTrigger,
  token: string,
): { text: string; caret: number; token: string } {
  const before = text.slice(0, trigger.start);
  const after = text.slice(trigger.end);
  const suffix = after.startsWith(' ') || after.startsWith('\n') ? '' : ' ';
  const nextText = `${before}${token}${suffix}${after}`;
  const nextCaret = before.length + token.length + suffix.length;
  return { text: nextText, caret: nextCaret, token };
}
