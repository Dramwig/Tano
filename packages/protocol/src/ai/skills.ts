export type AssistantSkillSource = 'workspace' | 'global' | 'plugin';

export interface ParsedSkillDocument {
  name: string;
  description: string;
  requiresTools?: string[];
  compatibility?: string;
  body: string;
}

export interface AssistantSkillSummary {
  name: string;
  description: string;
  source: AssistantSkillSource;
  sourceLabel?: string;
  baseDir?: string;
  requiresTools?: readonly string[];
  resources?: readonly string[];
}

export interface AssistantSkillReadResult {
  name: string;
  resource?: string;
  source: AssistantSkillSource;
  baseDir?: string;
  content: string;
  requiresTools?: readonly string[];
  resources?: readonly string[];
}

export interface AssistantPreloadedSkill {
  name: string;
  source: AssistantSkillSource;
  baseDir?: string;
  content: string;
  requiresTools?: readonly string[];
  resources?: readonly string[];
}

export interface AssistantSkillRegistry {
  list: readonly AssistantSkillSummary[];
  read: (name: string, resource?: string) => Promise<AssistantSkillReadResult>;
  preloaded?: readonly AssistantPreloadedSkill[];
}

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TOOL_GROUP_RE = /^[a-z0-9][a-z0-9_:/-]{0,63}$/i;

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map(item => unquoteYamlValue(item))
    .filter(Boolean);
}

/**
 * Parses an agentskills.io-compatible `SKILL.md` file with YAML frontmatter.
 * Supports `name`, `description`, optional `requiresTools` (inline or bullet list),
 * and optional `compatibility`.
 */
export function parseSkillMarkdown(raw: string, fallbackName?: string): ParsedSkillDocument | null {
  const normalized = raw.replace(/\r\n?/g, '\n');
  let frontmatter = '';
  let body = normalized;

  if (normalized.startsWith('---\n')) {
    const endIdx = normalized.indexOf('\n---', 4);
    if (endIdx >= 0) {
      frontmatter = normalized.slice(4, endIdx);
      const afterFence = normalized.slice(endIdx + 4);
      body = afterFence.startsWith('\n') ? afterFence.slice(1) : afterFence;
    }
  }

  let name = '';
  let description = '';
  let compatibility: string | undefined;
  const requiresTools: string[] = [];
  let inRequiresTools = false;

  for (const rawLine of frontmatter.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trimStart().startsWith('#')) continue;

    if (inRequiresTools) {
      const bullet = line.match(/^\s*-\s+(.+)$/);
      if (bullet) {
        const val = unquoteYamlValue(bullet[1]!);
        if (TOOL_GROUP_RE.test(val) && !requiresTools.includes(val) && requiresTools.length < 8) {
          requiresTools.push(val);
        }
        continue;
      }
      if (/^\S/.test(line)) {
        inRequiresTools = false;
      } else {
        continue;
      }
    }

    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const val = kv[2]!.trim();

    if (key === 'name') {
      name = unquoteYamlValue(val).toLowerCase();
    } else if (key === 'description') {
      description = unquoteYamlValue(val);
    } else if (key === 'compatibility') {
      const parsed = unquoteYamlValue(val);
      if (parsed) compatibility = parsed.slice(0, 200);
    } else if (key === 'requirestools' || key === 'requires_tools' || key === 'requires-tools') {
      if (val.startsWith('[') && val.endsWith(']')) {
        for (const item of parseInlineArray(val)) {
          if (TOOL_GROUP_RE.test(item) && !requiresTools.includes(item) && requiresTools.length < 8) {
            requiresTools.push(item);
          }
        }
      } else if (!val) {
        inRequiresTools = true;
      } else {
        const single = unquoteYamlValue(val);
        if (TOOL_GROUP_RE.test(single) && !requiresTools.includes(single)) {
          requiresTools.push(single);
        }
      }
    }
  }

  if (!name && fallbackName) {
    name = fallbackName.trim().toLowerCase();
  }
  if (!SKILL_NAME_RE.test(name)) return null;

  const cleanBody = body.trim();
  if (!description) {
    const firstNonEmpty = cleanBody
      .split('\n')
      .map(l => l.replace(/^#+\s*/, '').trim())
      .find(Boolean);
    description = firstNonEmpty ? firstNonEmpty.slice(0, 200) : name;
  }

  return {
    name,
    description: description.slice(0, 300),
    ...(requiresTools.length ? { requiresTools } : {}),
    ...(compatibility ? { compatibility } : {}),
    body: cleanBody,
  };
}

/**
 * Extracts explicit `$skill-name` invocations from a user prompt (Codex convention),
 * ignoring fenced code blocks and matching only against known available skill names.
 */
export function extractExplicitSkillMentions(
  prompt: string,
  availableNames: readonly string[],
  maxSkills = 4,
): string[] {
  if (!prompt || !availableNames.length) return [];
  const allowed = new Set(availableNames.map(n => n.toLowerCase()));
  const withoutCodeBlocks = prompt.replace(/```[\s\S]*?```/g, ' ');
  const found: string[] = [];
  const re = /(?:^|[\s([{"'，。！？；：])\$([a-z0-9][a-z0-9-]{0,63})(?=$|[\s)\]}"'，。！？；：,.])/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(withoutCodeBlocks)) !== null) {
    const candidate = match[1]!.toLowerCase();
    if (allowed.has(candidate) && !found.includes(candidate)) {
      found.push(candidate);
      if (found.length >= maxSkills) break;
    }
  }
  return found;
}
