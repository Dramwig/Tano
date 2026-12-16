// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  SETTING_STRING_LIST_MAX_ITEMS,
  validateSettingDefinition,
  validateSettingValue,
  type SettingDefinition,
} from './index';

describe('@tano.page/protocol settings validation', () => {
  it('validates boolean values', () => {
    const def: SettingDefinition = {
      key: 'editor.autoSave',
      type: 'boolean',
      scope: 'user',
      section: 'editor.save',
      label: '自动保存',
      default: true,
    };
    expect(validateSettingDefinition(def).ok).toBe(true);
    expect(validateSettingValue(def, true)).toEqual({ ok: true, value: true });
    expect(validateSettingValue(def, false)).toEqual({ ok: true, value: false });
    expect(validateSettingValue(def, 'true').ok).toBe(false);
    expect(validateSettingValue(def, 1).ok).toBe(false);
  });

  it('validates string and text values including required and max length', () => {
    const strDef: SettingDefinition = {
      key: 'plugin.demo.apiBase',
      type: 'string',
      scope: 'user',
      section: 'plugin.demo',
      label: '服务地址',
      required: true,
    };
    expect(validateSettingValue(strDef, 'https://example.com')).toEqual({
      ok: true,
      value: 'https://example.com',
    });
    expect(validateSettingValue(strDef, '   ').ok).toBe(false);
    expect(validateSettingValue(strDef, 123).ok).toBe(false);

    const textDef: SettingDefinition = {
      key: 'plugin.demo.template',
      type: 'text',
      scope: 'workspace',
      section: 'plugin.demo',
      label: '模板',
      default: 'line 1\nline 2',
    };
    expect(validateSettingDefinition(textDef).ok).toBe(true);
    expect(validateSettingValue(textDef, 'a\nb').ok).toBe(true);
    expect(validateSettingValue(textDef, 'x'.repeat(20001)).ok).toBe(false);
  });

  it('validates number values with min/max/step constraints', () => {
    const def: SettingDefinition = {
      key: 'appearance.visualFontSize',
      type: 'number',
      scope: 'user',
      section: 'appearance.typography',
      label: '字号',
      min: 12,
      max: 24,
      step: 1,
      default: 16,
    };
    expect(validateSettingDefinition(def).ok).toBe(true);
    expect(validateSettingValue(def, 12)).toEqual({ ok: true, value: 12 });
    expect(validateSettingValue(def, 24)).toEqual({ ok: true, value: 24 });
    expect(validateSettingValue(def, 11).ok).toBe(false);
    expect(validateSettingValue(def, 25).ok).toBe(false);
    expect(validateSettingValue(def, Number.NaN).ok).toBe(false);
    expect(validateSettingValue(def, '16').ok).toBe(false);

    expect(
      validateSettingDefinition({ ...def, min: 30, max: 10 }).ok,
    ).toBe(false);
    expect(
      validateSettingDefinition({ ...def, step: 0 }).ok,
    ).toBe(false);
  });

  it('validates select options and membership', () => {
    const def: SettingDefinition = {
      key: 'calendar.panMode',
      type: 'select',
      scope: 'device',
      section: 'module.calendar',
      label: '拖拽空白处平移视图',
      default: 'drag',
      options: [
        { value: 'drag', label: '直接拖拽' },
        { value: 'alt-drag', label: '按住 Alt 拖拽' },
        { value: 'off', label: '不使用鼠标拖拽' },
      ],
    };
    expect(validateSettingDefinition(def).ok).toBe(true);
    expect(validateSettingValue(def, 'alt-drag')).toEqual({ ok: true, value: 'alt-drag' });
    expect(validateSettingValue(def, 'invalid').ok).toBe(false);
    expect(validateSettingDefinition({ ...def, options: [] }).ok).toBe(false);
    expect(
      validateSettingDefinition({
        ...def,
        options: [
          { value: 'a', label: 'A' },
          { value: 'a', label: 'A2' },
        ],
      }).ok,
    ).toBe(false);
  });

  it('validates string-list up to 50 items', () => {
    const def: SettingDefinition = {
      key: 'plugin.demo.tags',
      type: 'string-list',
      scope: 'user',
      section: 'plugin.demo',
      label: '标签',
      default: ['alpha'],
    };
    expect(validateSettingDefinition(def).ok).toBe(true);
    expect(validateSettingValue(def, ['a', 'b'])).toEqual({ ok: true, value: ['a', 'b'] });
    expect(
      validateSettingValue(
        def,
        Array.from({ length: SETTING_STRING_LIST_MAX_ITEMS + 1 }, (_, i) => `item-${i}`),
      ).ok,
    ).toBe(false);
    expect(validateSettingValue(def, ['ok', 42]).ok).toBe(false);
    expect(validateSettingValue(def, 'not-an-array').ok).toBe(false);
  });

  it('validates #rrggbb color values', () => {
    const def: SettingDefinition = {
      key: 'plugin.demo.accent',
      type: 'color',
      scope: 'user',
      section: 'plugin.demo',
      label: '颜色',
      default: '#3a4b5c',
    };
    expect(validateSettingDefinition(def).ok).toBe(true);
    expect(validateSettingValue(def, '#FFFFFF')).toEqual({ ok: true, value: '#FFFFFF' });
    expect(validateSettingValue(def, '#fff').ok).toBe(false);
    expect(validateSettingValue(def, 'red').ok).toBe(false);
    expect(validateSettingValue(def, '#gggggg').ok).toBe(false);
  });

  it('validates custom values and definition invariants', () => {
    const def: SettingDefinition = {
      key: 'appearance.presets',
      type: 'custom',
      scope: 'user',
      section: 'appearance.theme',
      label: '主题预设',
      workspaceOverridable: true,
    };
    expect(validateSettingDefinition(def).ok).toBe(true);
    expect(validateSettingValue(def, { preset: 'tano' }).ok).toBe(true);

    // workspaceOverridable only allowed for scope: 'user'
    expect(
      validateSettingDefinition({
        ...def,
        scope: 'device',
        workspaceOverridable: true,
      }).ok,
    ).toBe(false);
    expect(
      validateSettingDefinition({
        ...def,
        scope: 'workspace',
        workspaceOverridable: true,
      }).ok,
    ).toBe(false);

    // invalid default value rejected
    expect(
      validateSettingDefinition({
        key: 'plugin.demo.badDefault',
        type: 'color',
        scope: 'user',
        section: 'plugin.demo',
        label: '坏默认值',
        default: 'not-a-color',
      }).ok,
    ).toBe(false);
  });
});
