// SPDX-License-Identifier: Apache-2.0
import { Palette } from 'lucide-vue-next';
import {
  builtinDefault,
  type AppearanceKind,
  type AppearanceSelection,
  type AppearanceSnapshot,
} from '../../../appearance/appearance';
import { interfaceFontPreferenceKey, type InterfaceFontChoice } from '../../../appearance/interface-font';
import type { ThemePreference } from '../../../appearance/theme';
import type { SplitFontSettings, VisualFontChoice } from '../../../appearance/editor-font';
import type { EditorPreferences } from '@tano/editor/runtime';
import type { SettingsSectionDefinition, TrustedSettingDefinition } from '../types';

export interface AppearanceSettingsBindings {
  getTheme(): ThemePreference;
  setTheme(value: ThemePreference): void;
  getDisplayModeDescription(): string;
  isFixedDisplayMode(): boolean;
  getAppearance(): AppearanceSnapshot | undefined;
  selectAppearance(selection: AppearanceSelection): void;
  isFrostActive(): boolean;
  getInterfaceFontChoice(): InterfaceFontChoice;
  setInterfaceFontChoice(choice: InterfaceFontChoice): void;
  getInterfaceFontCustomName(): string;
  setInterfaceFontCustomName(name: string): void;
  getVisualFontChoice(): VisualFontChoice;
  setVisualFontChoice(value: VisualFontChoice): void;
  getCustomFontName(): string;
  setCustomFontName(value: string): void;
  getSplitFontSettings(): SplitFontSettings | undefined;
  setSplitFontSettings(value: SplitFontSettings): void;
  isSplitFontsEnabled(): boolean;
  getVisualFontSize(): number;
  setVisualFontSize(value: number): void;
  getSourceFontSize(): number;
  setSourceFontSize(value: number): void;
  getEditorPreferences(): EditorPreferences;
  updateEditorPreferences(patch: Partial<EditorPreferences>): void;
}

const appearanceKindMeta: Record<
  AppearanceKind,
  { label: string; description: string; defaultLabel: string; keywords: string; order: number }
> = {
  color: {
    label: '配色主题',
    description: '从内置项和当前工作区已启用的插件中选择。',
    defaultLabel: '中性灰',
    keywords: 'theme 插件 风格 配色',
    order: 30,
  },
  icons: {
    label: '文件与目录图标',
    description: '从内置项和当前工作区已启用的插件中选择。',
    defaultLabel: '同页线框',
    keywords: 'icon 文件夹 图标 插件',
    order: 40,
  },
  layout: {
    label: '布局风格',
    description: '选择页面结构，可与任意配色、图标混搭。留边布局的内容区四周留空，侧栏融入背景。',
    defaultLabel: '贴边布局',
    keywords: 'layout inset islands paper 贴边 留边 卡片岛 纸页 纸页布局 纸感 布局 结构',
    order: 50,
  },
  material: {
    label: '材质',
    description: '选择侧栏和页面的质感与阴影，可与任意布局、配色混搭。',
    defaultLabel: '平面',
    keywords:
      'material flat raised elevated bevel card paper grain texture shadow glass frost frosted liquid translucent 材质 平面 立体 立体卡片 浮雕 边框 纸纹 纸质 阴影 玻璃 磨砂 毛玻璃 液态 液态玻璃 透明 质感',
    order: 60,
  },
  shape: {
    label: '形态与密度',
    description: '选择组件圆角与控件间距；字体在下方单独设置。',
    defaultLabel: '标准圆角',
    keywords: 'shape density 圆角 密度 间距',
    order: 70,
  },
};

export function createAppearanceSections(): SettingsSectionDefinition[] {
  return [
    {
      id: 'appearance.theme',
      group: 'appearance',
      page: 'appearance',
      label: '主题与材质',
      icon: Palette,
      order: 10,
      legacyPage: 'appearance',
    },
    {
      id: 'appearance.interfaceFont',
      group: 'appearance',
      page: 'appearance',
      label: '界面字体',
      order: 20,
      legacyPage: 'appearance',
    },
    {
      id: 'appearance.typography',
      group: 'appearance',
      page: 'appearance',
      label: '文档排版',
      order: 30,
      legacyPage: 'document-appearance',
    },
    {
      id: 'appearance.motion',
      group: 'appearance',
      page: 'appearance',
      label: '动效',
      order: 40,
      legacyPage: 'appearance',
    },
  ];
}

export function createAppearanceSettings(
  bindings: AppearanceSettingsBindings,
): TrustedSettingDefinition[] {
  const appearanceSlots: TrustedSettingDefinition[] = (
    ['color', 'icons', 'layout', 'material', 'shape'] as const
  ).map((kind) => {
    const meta = appearanceKindMeta[kind];
    const getOptions = () => {
      const snap = bindings.getAppearance();
      const list =
        kind === 'color'
          ? snap?.colors ?? []
          : kind === 'icons'
            ? snap?.icons ?? []
            : kind === 'layout'
              ? snap?.layouts ?? []
              : kind === 'material'
                ? snap?.materials ?? []
                : snap?.shapes ?? [];
      const options = [
        { value: builtinDefault, label: meta.defaultLabel },
        ...list.map((item) => ({ value: item.id, label: item.label })),
      ];
      const current = snap?.selected[kind];
      if (current && !options.some((o) => o.value === current)) {
        options.push({ value: current, label: current });
      }
      return options;
    };
    return {
      key: `appearance.${kind}`,
      type: 'select',
      scope: 'user',
      workspaceOverridable: true,
      section: 'appearance.theme',
      order: meta.order,
      label: meta.label,
      description: meta.description,
      keywords: meta.keywords,
      default: builtinDefault,
      options: [{ value: builtinDefault, label: meta.defaultLabel }],
      getOptions,
      legacySearchId: `appearance-${kind}`,
      legacyPage: 'appearance',
      isVisible: () => Boolean(bindings.getAppearance()),
      backing: {
        get: () => {
          const snap = bindings.getAppearance();
          return snap?.userSelected?.[kind] ?? snap?.selected[kind] ?? builtinDefault;
        },
        set: (value) => {
          const snap = bindings.getAppearance();
          if (!snap) return;
          bindings.selectAppearance({
            workspaceId: snap.workspaceId,
            kind,
            id: String(value),
            target: 'user',
          });
        },
        isOverridden: () => {
          const snap = bindings.getAppearance();
          return Boolean(snap?.workspaceId && snap.scope === 'workspace');
        },
        getOverride: () => bindings.getAppearance()?.selected[kind] ?? builtinDefault,
        setOverride: (value) => {
          const snap = bindings.getAppearance();
          if (!snap?.workspaceId) return;
          bindings.selectAppearance({
            workspaceId: snap.workspaceId,
            kind,
            id: String(value),
            target: 'workspace',
          });
        },
        resetOverride: () => {
          const snap = bindings.getAppearance();
          if (!snap?.workspaceId) return;
          bindings.selectAppearance({ workspaceId: snap.workspaceId, kind: 'scope', id: 'user' });
        },
      },
    };
  });

  return [
    {
      key: 'appearance.scope',
      type: 'custom',
      scope: 'user',
      section: 'appearance.theme',
      order: 5,
      label: '为此工作区单独设置',
      description: '用户默认与工作区覆盖',
      keywords: 'scope user workspace 用户 默认 覆盖',
      legacySearchId: 'appearance-scope',
      legacyPage: 'appearance',
      isVisible: () => Boolean(bindings.getAppearance()),
    },
    {
      key: 'appearance.colorMode',
      type: 'select',
      scope: 'user',
      section: 'appearance.theme',
      order: 10,
      label: '显示模式',
      get description() {
        return bindings.getDisplayModeDescription();
      },
      keywords: 'theme display mode light dark system 主题 模式 白天 黑夜 深色 浅色',
      default: 'system',
      options: [
        { value: 'light', label: '浅色' },
        { value: 'dark', label: '深色' },
        { value: 'system', label: '跟随系统' },
      ],
      legacySearchId: 'appearance-theme',
      legacyPage: 'appearance',
      isDisabled: () => bindings.isFixedDisplayMode(),
      backing: {
        get: () => bindings.getTheme(),
        set: (value) => bindings.setTheme(value as ThemePreference),
      },
    },
    {
      key: 'appearance.presets',
      type: 'custom',
      scope: 'user',
      workspaceOverridable: true,
      section: 'appearance.theme',
      order: 20,
      label: '主题预设',
      description: '只应用预设声明的配色、图标、布局、材质和形态，未指定的项保持当前。',
      keywords: 'preset theme 一键 整套 预设 风格',
      legacySearchId: 'appearance-presets',
      legacyPage: 'appearance',
      isVisible: () => Boolean(bindings.getAppearance()),
    },
    ...appearanceSlots,
    {
      key: 'appearance.glassWallpaper',
      type: 'custom',
      scope: 'user',
      section: 'appearance.theme',
      order: 65,
      label: '背景图片',
      description: '玻璃材质会透出这张图片，卡片透明度会按图片自动调整以保证文字清晰。',
      keywords: 'wallpaper background image glass overlay opacity 壁纸 背景 图片 柔化 蒙版 不透明度',
      legacySearchId: 'appearance-wallpaper',
      legacyPage: 'appearance',
      isVisible: () => Boolean(bindings.getAppearance()) && bindings.isFrostActive(),
    },
    {
      key: 'appearance.interfaceFont',
      type: 'select',
      scope: 'user',
      section: 'appearance.interfaceFont',
      order: 10,
      label: '界面字体',
      description: '用于侧栏、标签、菜单和对话框，不影响文档正文。',
      keywords: 'interface UI font Inter Noto 思源黑体 system sidebar menu 界面 字体 侧栏 菜单 仅保存在当前设备',
      default: 'builtin',
      options: [
        { value: 'builtin', label: '内置（Inter + 思源黑体）' },
        { value: 'system', label: '系统字体' },
        { value: 'custom', label: '自定义字体' },
      ],
      storage: { legacyKey: interfaceFontPreferenceKey },
      legacySearchId: 'appearance-interface-font',
      legacyPage: 'appearance',
      backing: {
        get: () => bindings.getInterfaceFontChoice(),
        set: (value) => bindings.setInterfaceFontChoice(value as InterfaceFontChoice),
      },
    },
    {
      key: 'appearance.interfaceFontName',
      type: 'string',
      scope: 'user',
      section: 'appearance.interfaceFont',
      order: 20,
      label: '界面字体名称',
      description: '输入本机字体名称；未安装时会回退到系统字体。',
      placeholder: '例如：HarmonyOS Sans SC',
      keywords: 'custom interface font 界面字体 名称',
      default: '',
      enabledWhen: { key: 'appearance.interfaceFont', equals: 'custom' },
      legacySearchId: 'appearance-interface-custom-font',
      legacyPage: 'appearance',
      isVisible: () => bindings.getInterfaceFontChoice() === 'custom',
      backing: {
        get: () => bindings.getInterfaceFontCustomName(),
        set: (value) => bindings.setInterfaceFontCustomName(String(value)),
      },
    },
    {
      key: 'appearance.documentFont',
      type: 'custom',
      scope: 'user',
      section: 'appearance.typography',
      order: 10,
      label: '可视化编辑字体',
      description: '选择内置字体，或使用本机已安装的字体。',
      keywords: 'font system serif mono Maple custom',
      default: 'system',
      storage: { legacyKey: 'tano.preference.visualFontChoice' },
      legacySearchId: 'appearance-visual-font',
      legacyPage: 'document-appearance',
      isVisible: () => !bindings.isSplitFontsEnabled(),
      backing: {
        get: () => bindings.getVisualFontChoice(),
        set: (value) => bindings.setVisualFontChoice(value as VisualFontChoice),
      },
    },
    {
      key: 'appearance.documentFontName',
      type: 'string',
      scope: 'user',
      section: 'appearance.typography',
      order: 12,
      label: '字体名称',
      description: '输入本机字体名称；未安装时会回退到系统字体。',
      keywords: 'custom font',
      default: '',
      storage: { legacyKey: 'tano.preference.customFontName' },
      legacySearchId: 'appearance-custom-font',
      legacyPage: 'document-appearance',
      isVisible: () =>
        !bindings.isSplitFontsEnabled() && bindings.getVisualFontChoice() === 'custom',
      backing: {
        get: () => bindings.getCustomFontName(),
        set: (value) => bindings.setCustomFontName(String(value)),
      },
    },
    {
      key: 'appearance.splitFonts',
      type: 'custom',
      scope: 'user',
      section: 'appearance.typography',
      order: 15,
      label: '分别设置中英文字体',
      description: '开启后分别选择中文和英文字体；关闭后恢复统一字体设置。',
      keywords: 'font split Chinese English 中英文 中文 英文 字体 拆分',
      storage: { legacyKey: 'tano.preference.splitFontSettings' },
      legacySearchId: 'appearance-split-fonts',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getSplitFontSettings(),
        set: (value) => bindings.setSplitFontSettings(value as SplitFontSettings),
      },
    },
    {
      key: 'appearance.chineseFont',
      type: 'custom',
      scope: 'user',
      section: 'appearance.typography',
      order: 16,
      label: '中文字体',
      description: '选择内置字体，或使用本机已安装的字体。',
      keywords: 'Chinese CJK 中文 字体',
      legacySearchId: 'appearance-chinese-font',
      legacyPage: 'document-appearance',
      isVisible: () => bindings.isSplitFontsEnabled(),
    },
    {
      key: 'appearance.englishFont',
      type: 'custom',
      scope: 'user',
      section: 'appearance.typography',
      order: 17,
      label: '英文字体',
      description: '选择内置字体，或使用本机已安装的字体。',
      keywords: 'English Latin 英文 字体',
      legacySearchId: 'appearance-english-font',
      legacyPage: 'document-appearance',
      isVisible: () => bindings.isSplitFontsEnabled(),
    },
    {
      key: 'appearance.visualFontSize',
      type: 'number',
      scope: 'user',
      section: 'appearance.typography',
      order: 20,
      label: '可视化编辑字号',
      description: '调整正文、标题和编辑中的内容大小。',
      keywords: 'font size',
      default: 16,
      min: 12,
      max: 24,
      step: 1,
      storage: { legacyKey: 'tano.preference.visualFontSize' },
      legacySearchId: 'appearance-visual-size',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getVisualFontSize(),
        set: (value) => bindings.setVisualFontSize(Number(value)),
      },
    },
    {
      key: 'appearance.sourceFontSize',
      type: 'number',
      scope: 'user',
      section: 'appearance.typography',
      order: 30,
      label: 'Markdown 源码字号',
      description: '调整源码视图中的文字大小。',
      keywords: 'source font size',
      default: 14,
      min: 12,
      max: 24,
      step: 1,
      storage: { legacyKey: 'tano.preference.sourceFontSize' },
      legacySearchId: 'appearance-source-size',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getSourceFontSize(),
        set: (value) => bindings.setSourceFontSize(Number(value)),
      },
    },
    {
      key: 'appearance.autoSpacing',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.typography',
      order: 40,
      label: '正文自动间距',
      description: '在中文与英文、数字、行内公式及引用之间自动留白，仅影响显示，不修改原文。',
      keywords: 'spacing typography 中英文 数字 公式 引用 空格 排版',
      default: false,
      storage: { legacyKey: 'tano.preference.autoSpacing' },
      legacySearchId: 'appearance-auto-spacing',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getEditorPreferences().autoSpacing === true,
        set: (value) => bindings.updateEditorPreferences({ autoSpacing: Boolean(value) }),
      },
    },
    {
      key: 'appearance.reduceInterfaceMotion',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.motion',
      order: 10,
      label: '减少界面动态效果',
      description:
        '关闭按钮回弹、面板弹出和页面入场等界面动画，不影响文档编辑动效。系统开启“减少动态效果”时始终生效。',
      keywords: 'reduce motion animation accessibility 减少 动态 动画 动效 无障碍',
      default: false,
      storage: { legacyKey: 'tano.preference.reduceInterfaceMotion' },
      legacySearchId: 'appearance-reduce-motion',
      legacyPage: 'appearance',
      backing: {
        get: () => bindings.getEditorPreferences().reduceInterfaceMotion === true,
        set: (value) => bindings.updateEditorPreferences({ reduceInterfaceMotion: Boolean(value) }),
      },
    },
    {
      key: 'appearance.entranceMotion',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.motion',
      order: 20,
      label: '页面入场动画',
      description: '打开欢迎页、插件中心、文件夹，或切换侧栏视图和设置分区时，内容从上到下依次浮现。',
      keywords: 'entrance page sidebar stagger animation motion 入场 进场 页面 侧栏 依次 浮现 动画 动效',
      default: true,
      enabledWhen: { key: 'appearance.reduceInterfaceMotion', equals: false },
      storage: { legacyKey: 'tano.preference.entranceMotion' },
      legacySearchId: 'appearance-entrance-motion',
      legacyPage: 'appearance',
      backing: {
        get: () => bindings.getEditorPreferences().entranceMotion !== false,
        set: (value) => bindings.updateEditorPreferences({ entranceMotion: Boolean(value) }),
      },
    },
    {
      key: 'appearance.reduceEditorMotion',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.motion',
      order: 30,
      label: '减少编辑动态效果',
      description:
        '关闭光标平滑移动、打字、段落和源码展开等文档编辑动画，不影响界面动画。系统开启“减少动态效果”时始终生效。',
      keywords: 'reduce editor motion animation accessibility 减少 编辑 动态 动画 动效 无障碍',
      default: false,
      storage: { legacyKey: 'tano.preference.reduceEditorMotion' },
      legacySearchId: 'appearance-reduce-editor-motion',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getEditorPreferences().reduceEditorMotion === true,
        set: (value) => bindings.updateEditorPreferences({ reduceEditorMotion: Boolean(value) }),
      },
    },
    {
      key: 'appearance.smoothCaret',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.motion',
      order: 40,
      label: '光标平滑移动',
      description: '输入、移动光标和换行时，光标平滑滑到新位置。',
      keywords: 'caret cursor smooth animation motion 光标 平滑 动画 动效',
      default: true,
      enabledWhen: { key: 'appearance.reduceEditorMotion', equals: false },
      storage: { legacyKey: 'tano.preference.smoothCaret' },
      legacySearchId: 'appearance-smooth-caret',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getEditorPreferences().smoothCaret !== false,
        set: (value) => bindings.updateEditorPreferences({ smoothCaret: Boolean(value) }),
      },
    },
    {
      key: 'appearance.typingMotion',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.motion',
      order: 50,
      label: '文字输入与删除动画',
      description: '新输入的文字淡入，删除的文字在原位置淡出。',
      keywords: 'typing delete animation motion 打字 输入 删除 退格 动画 动效',
      default: true,
      enabledWhen: { key: 'appearance.reduceEditorMotion', equals: false },
      storage: { legacyKey: 'tano.preference.typingMotion' },
      legacySearchId: 'appearance-typing-motion',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getEditorPreferences().typingMotion !== false,
        set: (value) => bindings.updateEditorPreferences({ typingMotion: Boolean(value) }),
      },
    },
    {
      key: 'appearance.blockMotion',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.motion',
      order: 60,
      label: '段落增删动画',
      description: '新段落浮现，删除的段落淡出，其余段落平滑让位。',
      keywords: 'block paragraph animation motion 段落 块 动画 动效',
      default: true,
      enabledWhen: { key: 'appearance.reduceEditorMotion', equals: false },
      storage: { legacyKey: 'tano.preference.blockMotion' },
      legacySearchId: 'appearance-block-motion',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getEditorPreferences().blockMotion !== false,
        set: (value) => bindings.updateEditorPreferences({ blockMotion: Boolean(value) }),
      },
    },
    {
      key: 'appearance.blockResizeMotion',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.motion',
      order: 70,
      label: '段落变高时下方内容平滑移动',
      description: '段落内换行或删减使高度变化时，下方内容平滑跟随。',
      keywords: 'block height wrap animation motion 段落 高度 换行 动画 动效',
      default: true,
      enabledWhen: { key: 'appearance.reduceEditorMotion', equals: false },
      storage: { legacyKey: 'tano.preference.blockResizeMotion' },
      legacySearchId: 'appearance-block-resize-motion',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getEditorPreferences().blockResizeMotion !== false,
        set: (value) => bindings.updateEditorPreferences({ blockResizeMotion: Boolean(value) }),
      },
    },
    {
      key: 'appearance.sourceRevealMotion',
      type: 'boolean',
      scope: 'user',
      section: 'appearance.motion',
      order: 80,
      label: 'Markdown 源码展开收起动画',
      description: '光标进入或离开链接、行内代码、公式和引用时，源码平滑展开，离开后平滑收起。',
      keywords:
        'markdown source reveal link code math reference wiki animation motion 源码 展开 收起 链接 公式 引用 动画 动效',
      default: true,
      enabledWhen: { key: 'appearance.reduceEditorMotion', equals: false },
      storage: { legacyKey: 'tano.preference.sourceRevealMotion' },
      legacySearchId: 'appearance-source-reveal-motion',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getEditorPreferences().sourceRevealMotion !== false,
        set: (value) => bindings.updateEditorPreferences({ sourceRevealMotion: Boolean(value) }),
      },
    },
  ];
}
