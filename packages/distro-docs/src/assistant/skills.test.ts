import { describe, expect, it, vi } from 'vitest';
import {
  extractExplicitSkillMentions,
  parsePluginManifest,
  parseSkillMarkdown,
  type AssistantRequest,
  type AssistantTransport,
} from '@tano.page/protocol';
import { runAssistant } from './engine';
import {
  applySkillSelection,
  buildAssistantSkillRegistry,
  detectSkillTrigger,
  filterSkills,
} from './skills';

const encodeFrames = (frames: unknown[]) =>
  new TextEncoder().encode(`${frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')}data: [DONE]\n\n`);

describe('SKILL.md parser and $ autocomplete', () => {
  it('parses frontmatter name, description, inline/list requiresTools, and strips fence', () => {
    const parsed = parseSkillMarkdown(
      `---
name: release-check
description: 发版前检查清单
requiresTools:
  - visual
  - plugin:github/issues
---

# Steps
1. Run check
`,
    );
    expect(parsed).toEqual({
      name: 'release-check',
      description: '发版前检查清单',
      requiresTools: ['visual', 'plugin:github/issues'],
      body: '# Steps\n1. Run check',
    });
  });

  it('extracts $skill-name mentions outside code blocks and handles composer autocomplete', () => {
    const mentions = extractExplicitSkillMentions(
      '请用 $release-check 检查，忽略 ```$other-skill```，再跑 $code-review。',
      ['release-check', 'other-skill', 'code-review'],
    );
    expect(mentions).toEqual(['release-check', 'code-review']);

    const trigger = detectSkillTrigger('帮我用 $rel', 8);
    expect(trigger).toEqual({ start: 4, end: 8, query: 'rel' });

    const filtered = filterSkills(
      [
        { name: 'release-check', description: '发版检查', source: 'workspace' },
        { name: 'code-review', description: '代码审阅', source: 'global' },
      ],
      'rel',
    );
    expect(filtered.map(s => s.name)).toEqual(['release-check']);

    const applied = applySkillSelection('帮我用 $rel', trigger!, 'release-check');
    expect(applied).toEqual({ text: '帮我用 $release-check ', caret: 19 });
  });

  it('parses plugin assistantSkills in v2 manifest', () => {
    const manifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'ops',
      name: 'Ops',
      version: '1.0.0',
      description: 'Ops plugin',
      permissions: [],
      assistantSkills: [
        {
          name: 'ops-audit',
          description: '运行运维审计',
          content: '# Ops Audit\n1. Inspect logs',
          requiresTools: ['plugin:ops'],
          references: { 'references/rules.md': 'rule 1' },
        },
      ],
    });
    expect(manifest.manifestVersion).toBe(2);
    if (manifest.manifestVersion === 2) {
      expect(manifest.assistantSkills).toHaveLength(1);
      expect(manifest.assistantSkills?.[0]?.name).toBe('ops-audit');
    }
  });
});

describe('runAssistant read_skill and requiresTools auto-expansion', () => {
  it('activates skill via read_skill and auto-expands requiresTools for next round', async () => {
    const requests: AssistantRequest[] = [];
    const transport: AssistantTransport = {
      connections: async () => [],
      saveConnection: async () => {},
      removeConnection: async () => {},
      models: async () => ['m1'],
      loadSessions: async () => [],
      saveSession: async () => 1,
      deleteSession: async () => {},
      request: async (_connId, req, _signal, chunk) => {
        requests.push(structuredClone(req));
        if (requests.length === 1) {
          chunk(
            encodeFrames([
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_skill',
                          type: 'function',
                          function: { name: 'read_skill', arguments: JSON.stringify({ name: 'ui-audit' }) },
                        },
                      ],
                    },
                  },
                ],
              },
            ]),
          );
          return;
        }
        chunk(encodeFrames([{ choices: [{ index: 0, delta: { content: '已完成视觉巡检。' } }] }]));
      },
    };

    const visualTool = {
      type: 'function' as const,
      function: {
        name: 'capture_workbench_snapshot',
        description: 'capture',
        parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      },
    };

    const invokeNative = vi.fn(async (cmd: string) => {
      if (cmd === 'assistant_skills_list') {
        return [
          {
            name: 'ui-audit',
            description: '工作台视觉巡检',
            source: 'workspace',
            sourceLabel: '工作区',
            baseDir: '.tano/skills/ui-audit',
            requiresTools: ['visual'],
          },
        ];
      }
      if (cmd === 'assistant_skill_read') {
        return {
          name: 'ui-audit',
          source: 'workspace',
          baseDir: '.tano/skills/ui-audit',
          content: '# UI Audit\nCapture screenshot and check layout.',
          requiresTools: ['visual'],
        };
      }
      return null;
    });

    const skills = await buildAssistantSkillRegistry({
      workspaceId: 'ws-1',
      prompt: '帮我做一次界面巡检',
      nativeDesktop: true,
      installedPlugins: [],
      invokeNative,
    });

    await runAssistant({
      transport,
      connectionId: 'c1',
      model: 'm1',
      tools: true,
      workspaceId: 'ws-1',
      runId: 'r1',
      unifiedFiles: true,
      deferredToolGroups: [{ id: 'visual', summary: '视觉截屏', tools: [visualTool] }],
      skills,
      sources: [],
      history: [],
      prompt: '帮我做一次界面巡检',
      signal: new AbortController().signal,
      delta: () => {},
      proposal: () => {},
      progress: () => {},
    });

    expect(requests).toHaveLength(2);
    const round1Tools = (requests[0]!.tools ?? []).map(t => t.function.name);
    const round2Tools = (requests[1]!.tools ?? []).map(t => t.function.name);
    expect(round1Tools).toContain('read_skill');
    expect(round1Tools).not.toContain('capture_workbench_snapshot');
    // read_skill("ui-audit") automatically expanded requiresTools: ["visual"] for round 2!
    expect(round2Tools).toContain('capture_workbench_snapshot');
  });
});
