import { nativeInvoke as invoke } from '@tano.page/workbench/platform/native-bridge';
import {
  extractExplicitSkillMentions,
  parseSkillMarkdown,
  type AssistantPreloadedSkill,
  type AssistantSkillReadResult,
  type AssistantSkillRegistry,
  type AssistantSkillSummary,
  type PluginAssistantSkillDefinition,
} from '@tano.page/protocol';
import type { InstalledObjectPlugin } from '@tano.page/workbench/plugins/workspace-plugins';

export interface SkillTrigger {
  start: number;
  end: number;
  query: string;
}

export function detectSkillTrigger(text: string, caret: number): SkillTrigger | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const match = before.match(/(?:^|[\s([{"'，。！？；：])\$([a-z0-9-]{0,64})$/i);
  if (!match) return null;
  const query = match[1] ?? '';
  const dollarPos = safeCaret - query.length - 1;
  if (dollarPos < 0 || text[dollarPos] !== '$') return null;
  return { start: dollarPos, end: safeCaret, query };
}

export function filterSkills(
  skills: readonly AssistantSkillSummary[],
  query: string,
): AssistantSkillSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return skills.slice(0, 24);
  return skills
    .filter(
      item =>
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.sourceLabel?.toLowerCase().includes(q) ?? false),
    )
    .slice(0, 24);
}

export function applySkillSelection(
  text: string,
  trigger: SkillTrigger,
  skillName: string,
): { text: string; caret: number } {
  const token = `$${skillName} `;
  const nextText = text.slice(0, trigger.start) + token + text.slice(trigger.end);
  return { text: nextText, caret: trigger.start + token.length };
}

interface PluginSkillEntry {
  pluginId: string;
  pluginName: string;
  skill: PluginAssistantSkillDefinition;
}

function collectPluginSkills(installedPlugins: readonly InstalledObjectPlugin[]): Map<string, PluginSkillEntry> {
  const map = new Map<string, PluginSkillEntry>();
  for (const installation of installedPlugins) {
    if (!installation.enabled || !installation.authorized) continue;
    if (installation.manifest.manifestVersion !== 2) continue;
    if (installation.scope === 'user' && installation.personalCodePolicy === 'block') continue;
    for (const skill of installation.manifest.assistantSkills ?? []) {
      const key = skill.name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          pluginId: installation.manifest.id,
          pluginName: installation.manifest.name,
          skill,
        });
      }
    }
  }
  return map;
}

export async function listAvailableSkills(options: {
  workspaceId: string;
  nativeDesktop: boolean;
  installedPlugins: readonly InstalledObjectPlugin[];
  invokeNative?: (command: string, args: Record<string, unknown>) => Promise<unknown>;
  readWorkspaceSkillFiles?: () => Promise<{ name: string; path: string; raw: string }[]>;
}): Promise<AssistantSkillSummary[]> {
  const byName = new Map<string, AssistantSkillSummary>();

  if (options.nativeDesktop) {
    try {
      const callNative =
        options.invokeNative ?? ((cmd: string, args: Record<string, unknown>) => invoke<unknown>(cmd, args));
      const nativeSkills = (await callNative('assistant_skills_list', {
        workspaceId: options.workspaceId,
      })) as AssistantSkillSummary[] | undefined;
      for (const item of nativeSkills ?? []) {
        const key = item.name.toLowerCase();
        if (!byName.has(key)) {
          byName.set(key, {
            name: key,
            description: item.description,
            source: item.source === 'workspace' ? 'workspace' : 'global',
            sourceLabel: item.sourceLabel,
            baseDir: item.baseDir,
            ...(item.requiresTools?.length ? { requiresTools: item.requiresTools } : {}),
            ...(item.resources?.length ? { resources: item.resources } : {}),
          });
        }
      }
    } catch {
      /* Fall back cleanly if native scan fails */
    }
  } else if (options.readWorkspaceSkillFiles) {
    try {
      const files = await options.readWorkspaceSkillFiles();
      for (const file of files) {
        const parsed = parseSkillMarkdown(file.raw, file.name);
        if (!parsed || byName.has(parsed.name)) continue;
        byName.set(parsed.name, {
          name: parsed.name,
          description: parsed.description,
          source: 'workspace',
          sourceLabel: '工作区',
          baseDir: file.path.replace(/\/SKILL\.md$/i, ''),
          ...(parsed.requiresTools?.length ? { requiresTools: parsed.requiresTools } : {}),
        });
      }
    } catch {
      /* Ignore fallback errors */
    }
  }

  // Lowest precedence: plugin-bundled skills
  const pluginSkills = collectPluginSkills(options.installedPlugins);
  for (const [key, entry] of pluginSkills.entries()) {
    if (byName.has(key)) continue;
    const resources = entry.skill.references ? Object.keys(entry.skill.references) : [];
    byName.set(key, {
      name: key,
      description: entry.skill.description,
      source: 'plugin',
      sourceLabel: entry.pluginName,
      ...(entry.skill.requiresTools?.length ? { requiresTools: entry.skill.requiresTools } : {}),
      ...(resources.length ? { resources } : {}),
    });
  }

  return [...byName.values()];
}

export async function buildAssistantSkillRegistry(options: {
  workspaceId: string;
  prompt: string;
  nativeDesktop: boolean;
  installedPlugins: readonly InstalledObjectPlugin[];
  cachedList?: readonly AssistantSkillSummary[];
  invokeNative?: (command: string, args: Record<string, unknown>) => Promise<unknown>;
  readWorkspaceSkillFiles?: () => Promise<{ name: string; path: string; raw: string }[]>;
}): Promise<AssistantSkillRegistry | undefined> {
  const list =
    options.cachedList?.length
      ? [...options.cachedList]
      : await listAvailableSkills({
          workspaceId: options.workspaceId,
          nativeDesktop: options.nativeDesktop,
          installedPlugins: options.installedPlugins,
          invokeNative: options.invokeNative,
          readWorkspaceSkillFiles: options.readWorkspaceSkillFiles,
        });

  if (!list.length) return undefined;

  const pluginSkills = collectPluginSkills(options.installedPlugins);
  const summaryByName = new Map(list.map(item => [item.name.toLowerCase(), item]));
  const callNative =
    options.invokeNative ?? ((cmd: string, args: Record<string, unknown>) => invoke<unknown>(cmd, args));

  const read = async (rawName: string, resource?: string): Promise<AssistantSkillReadResult> => {
    const key = rawName.trim().toLowerCase();
    const summary = summaryByName.get(key);
    if (!summary) throw new Error(`未找到名为 ${rawName} 的可用技能`);

    if (summary.source === 'plugin') {
      const entry = pluginSkills.get(key);
      if (!entry) throw new Error(`插件技能 ${rawName} 当前不可用`);
      if (resource) {
        const refContent = entry.skill.references?.[resource];
        if (refContent === undefined) throw new Error(`技能 ${rawName} 不包含资源 ${resource}`);
        return {
          name: key,
          resource,
          source: 'plugin',
          content: refContent,
          ...(entry.skill.requiresTools?.length ? { requiresTools: entry.skill.requiresTools } : {}),
          ...(summary.resources?.length ? { resources: summary.resources } : {}),
        };
      }
      return {
        name: key,
        source: 'plugin',
        content: entry.skill.content,
        ...(entry.skill.requiresTools?.length ? { requiresTools: entry.skill.requiresTools } : {}),
        ...(summary.resources?.length ? { resources: summary.resources } : {}),
      };
    }

    if (options.nativeDesktop) {
      const res = (await callNative('assistant_skill_read', {
        workspaceId: options.workspaceId,
        name: key,
        ...(resource ? { resource } : {}),
      })) as AssistantSkillReadResult;
      return {
        name: res.name,
        ...(res.resource ? { resource: res.resource } : {}),
        source: res.source === 'workspace' ? 'workspace' : 'global',
        baseDir: res.baseDir,
        content: res.content,
        ...(res.requiresTools?.length ? { requiresTools: res.requiresTools } : {}),
        ...(res.resources?.length ? { resources: res.resources } : {}),
      };
    }

    if (options.readWorkspaceSkillFiles && !resource) {
      const files = await options.readWorkspaceSkillFiles();
      for (const file of files) {
        const parsed = parseSkillMarkdown(file.raw, file.name);
        if (parsed?.name === key) {
          return {
            name: key,
            source: 'workspace',
            baseDir: summary.baseDir,
            content: parsed.body,
            ...(parsed.requiresTools?.length ? { requiresTools: parsed.requiresTools } : {}),
          };
        }
      }
    }

    throw new Error(`当前环境无法读取技能 ${rawName}`);
  };

  const explicitNames = extractExplicitSkillMentions(
    options.prompt,
    list.map(item => item.name),
  );
  const preloaded: AssistantPreloadedSkill[] = [];
  for (const name of explicitNames) {
    try {
      const loaded = await read(name);
      preloaded.push({
        name: loaded.name,
        source: loaded.source,
        ...(loaded.baseDir ? { baseDir: loaded.baseDir } : {}),
        content: loaded.content,
        ...(loaded.requiresTools?.length ? { requiresTools: loaded.requiresTools } : {}),
        ...(loaded.resources?.length ? { resources: loaded.resources } : {}),
      });
    } catch {
      /* Skip unreadable explicit skill without failing the whole run */
    }
  }

  return {
    list,
    read,
    ...(preloaded.length ? { preloaded } : {}),
  };
}
