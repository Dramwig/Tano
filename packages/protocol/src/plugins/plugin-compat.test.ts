import { describe, expect, it } from 'vitest';
import {
  MAX_DOCUMENT_PARENT_DEPTH,
  ancestorPaths,
  canonicalPluginJson,
  checkPluginCompatibility,
  classifyPluginError,
  parsePluginDocumentCreateOptions,
  parsePluginManifest,
  PluginError,
  resolvePluginSettingsWithDefaults,
  validatePluginSettingsAgainstSchema,
  type ExecutablePluginManifest,
} from '..';
import type { TanoAutomationApi, TanoPluginApi } from '../domain/plugin-sdk';

const baseV2 = {
  manifestVersion: 2,
  apiVersion: 1,
  id: 'demo-tool',
  name: '示例工具',
  version: '1.0.0',
  description: '测试清单',
  objectTypes: [],
  relationTypes: [],
  permissions: ['documents.read'],
  networkOrigins: [],
  nativeCommands: [],
  commands: [{ id: 'run', label: '执行' }],
  views: [{ id: 'main', label: '主视图', location: 'tab' }],
};

describe('engines, platforms and compatibility', () => {
  it('parses engines and platforms on both v1 and v2 manifests without changing legacy canonical JSON', () => {
    const legacy = parsePluginManifest(baseV2);
    expect('engines' in legacy).toBe(false);
    expect('platforms' in legacy).toBe(false);
    expect(canonicalPluginJson(legacy)).not.toContain('"engines"');

    const v1 = parsePluginManifest({
      manifestVersion: 1,
      id: 'theme-a',
      name: '主题',
      version: '1.0.0',
      description: '',
      objectTypes: [],
      relationTypes: [],
      engines: { tano: '>=0.14.0' },
      platforms: ['web', 'desktop-local'],
    });
    expect(v1.engines).toEqual({ tano: '>=0.14.0' });
    expect(v1.platforms).toEqual(['web', 'desktop-local']);

    expect(checkPluginCompatibility(v1, { coreVersion: '0.14.0', platform: 'web' })).toEqual({ compatible: true });
    expect(checkPluginCompatibility(v1, { coreVersion: '0.13.9', platform: 'web' })).toMatchObject({
      compatible: false,
      code: 'CORE_VERSION_TOO_OLD',
    });
    expect(checkPluginCompatibility(v1, { coreVersion: '0.15.0', platform: 'mobile' })).toMatchObject({
      compatible: false,
      code: 'PLATFORM_UNSUPPORTED',
    });
  });

  it.each([
    { engines: { tano: '0.14.0' } },
    { engines: { tano: '>=01.0.0' } },
    { engines: { node: '>=20.0.0' } },
    { platforms: [] },
    { platforms: ['web', 'web'] },
    { platforms: ['ios'] },
  ])('rejects invalid engines or platforms: %j', (extra) => {
    expect(() => parsePluginManifest({ ...baseV2, ...extra })).toThrow();
  });
});

describe('settingsSchema and activationEvents', () => {
  it('validates settingsSchema, merges defaults and validates user values', () => {
    const manifest = parsePluginManifest({
      ...baseV2,
      permissions: ['documents.read', 'ui'],
      settingsSchema: [
        { key: 'title', label: '标题', type: 'string', default: '日报', required: true },
        { key: 'minutes', label: '时长', type: 'number', min: 5, max: 120, default: 25 },
        { key: 'notify', label: '提醒', type: 'boolean', default: true },
        {
          key: 'mode',
          label: '模式',
          type: 'select',
          options: [
            { value: 'compact', label: '紧凑' },
            { value: 'full', label: '完整' },
          ],
          default: 'compact',
        },
      ],
      slashCommands: [{ id: 'insert-demo', label: '插入示例', command: 'run' }],
      codeBlockRenderers: [{ languages: ['chart', 'markmap'], view: 'main' }],
      fileHandlers: [{ extensions: ['.canvas.md'], mode: 'editor', view: 'main', command: 'run' }],
      activationEvents: [
        'onCommand:run',
        'onView:main',
        'onFile:.canvas.md',
        'onCodeBlock:chart',
        'onSlashCommand:insert-demo',
      ],
    }) as ExecutablePluginManifest;

    expect(resolvePluginSettingsWithDefaults({ minutes: 45 }, manifest.settingsSchema)).toEqual({
      title: '日报',
      minutes: 45,
      notify: true,
      mode: 'compact',
    });
    expect(validatePluginSettingsAgainstSchema({ title: '周报', minutes: 60, notify: false, mode: 'full' }, manifest.settingsSchema)).toEqual({
      title: '周报',
      minutes: 60,
      notify: false,
      mode: 'full',
    });
    expect(() => validatePluginSettingsAgainstSchema({ minutes: 3 }, manifest.settingsSchema)).toThrow('不能小于 5');
    expect(() => validatePluginSettingsAgainstSchema({ mode: 'other' }, manifest.settingsSchema)).toThrow('允许选项');
  });

  it.each([
    { settingsSchema: [] },
    { settingsSchema: [{ key: 'n', label: '数字', type: 'number', min: 10, max: 5 }] },
    { settingsSchema: [{ key: 'n', label: '数字', type: 'number', min: 10, default: 5 }] },
    { settingsSchema: [{ key: 's', label: '选择', type: 'select', options: [{ value: 'a', label: 'A' }], default: 'b' }] },
    { activationEvents: [] },
    { activationEvents: ['onCommand:missing'] },
    { activationEvents: ['onView:missing'] },
    { activationEvents: ['onFile:.canvas.md'] },
    { activationEvents: ['onCodeBlock:chart'] },
    { activationEvents: ['onCodeBlock:mermaid'] },
    { activationEvents: ['onCodeBlock:'] },
    { activationEvents: ['onSlashCommand:insert-demo'] },
    { activationEvents: ['onSlashCommand:'] },
    {
      permissions: ['documents.read', 'ui'],
      codeBlockRenderers: [{ languages: ['chart'], view: 'main' }],
      activationEvents: ['onCodeBlock:other'],
    },
    {
      slashCommands: [{ id: 'insert-demo', label: '插入示例', command: 'run' }],
      activationEvents: ['onSlashCommand:other'],
    },
    {
      permissions: ['documents.read', 'ui'],
      codeBlockRenderers: [{ languages: ['chart'], view: 'main' }],
      activationEvents: ['onCodeBlock:chart', 'onCodeBlock:chart'],
    },
    { activationEvents: ['onStartup', 'onStartup'] },
  ])('rejects invalid settingsSchema or activationEvents: %j', (extra) => {
    expect(() => parsePluginManifest({ ...baseV2, ...extra })).toThrow();
  });
});

describe('classifyPluginError', () => {
  it('maps host errors and explicit PluginError instances to stable codes', () => {
    expect(classifyPluginError(new PluginError('CONFLICT', 'custom', true))).toEqual({
      code: 'CONFLICT',
      message: 'custom',
      retryable: true,
    });
    expect(classifyPluginError(new Error('插件没有 documents.write 权限')).code).toBe('PERMISSION_DENIED');
    expect(classifyPluginError(new Error('你对这篇文档只有阅读权限')).code).toBe('READ_ONLY');
    expect(classifyPluginError(new Error('查询结果已变化或分页已过期，请从第一页重新查询'))).toMatchObject({
      code: 'CURSOR_EXPIRED',
      retryable: true,
    });
    expect(classifyPluginError(new Error('请先读取目标内容，再使用返回的版本摘要修改')).code).toBe('STALE_BASELINE');
    expect(classifyPluginError(new Error('文档有重叠修改，插件版本已保存在 a.md')).code).toBe('CONFLICT');
    expect(classifyPluginError(new Error('插件本机状态不能超过 256 KiB')).code).toBe('QUOTA_EXCEEDED');
    expect(classifyPluginError(new Error('插件请求超时')).code).toBe('TIMEOUT');
    expect(classifyPluginError(new Error('插件运行实例已失效')).code).toBe('INSTANCE_STOPPED');
    expect(classifyPluginError(new Error('新文档路径不在插件授权目录范围内')).code).toBe('PERMISSION_DENIED');
    expect(classifyPluginError(new Error('为保护工作空间，不跟随符号链接')).code).toBe('PERMISSION_DENIED');
    expect(classifyPluginError(new Error('路径不能离开工作空间')).code).toBe('PERMISSION_DENIED');
    expect(classifyPluginError(new Error('目标目录层级超过上限（最多 16 级）')).code).toBe('INVALID_ARGUMENT');
    expect(classifyPluginError(new Error('目标父路径不是文件夹')).code).toBe('CONFLICT');
    expect(classifyPluginError(new Error('同名文件或文件夹已经存在')).code).toBe('CONFLICT');
    expect(classifyPluginError(new Error('当前工作区适配器不支持自动创建父目录')).code).toBe('UNAVAILABLE');
    expect(classifyPluginError(new Error('目标文件夹不存在，请先创建文件夹')).code).toBe('NOT_FOUND');
  });
});

describe('parsePluginDocumentCreateOptions & SDK types', () => {
  it('validates createParents option, ancestorPaths, and keeps TanoAutomationApi aligned with TanoPluginApi', () => {
    expect(parsePluginDocumentCreateOptions(undefined)).toEqual({ createParents: false });
    expect(parsePluginDocumentCreateOptions({})).toEqual({ createParents: false });
    expect(parsePluginDocumentCreateOptions({ createParents: false })).toEqual({ createParents: false });
    expect(parsePluginDocumentCreateOptions({ createParents: true })).toEqual({ createParents: true });
    expect(ancestorPaths('root.md')).toEqual([]);
    expect(ancestorPaths('a/b/c.md')).toEqual(['a', 'a/b']);
    expect(MAX_DOCUMENT_PARENT_DEPTH).toBe(16);

    for (const invalid of [null, 'true', 1, [], { createParents: 'true' }, { unknown: true }]) {
      expect(() => parsePluginDocumentCreateOptions(invalid)).toThrow(PluginError);
      try {
        parsePluginDocumentCreateOptions(invalid);
      } catch (error) {
        expect((error as PluginError).code).toBe('INVALID_ARGUMENT');
      }
    }

    type PluginCreate = Parameters<TanoPluginApi['documents']['create']>;
    type AutomationCreate = Parameters<TanoAutomationApi['documents']['create']>;
    const pluginArgs: PluginCreate = ['日记/2026/note.md', '# hi', { createParents: true }];
    const automationArgs: AutomationCreate = pluginArgs;
    expect(automationArgs[2]?.createParents).toBe(true);
  });
});
