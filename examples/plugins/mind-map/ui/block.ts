// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, PluginResolvedTheme, TanoPluginViewApi } from '@tano.page/workbench/plugin-sdk';
import { MindMapCanvas } from '../canvas';
import { parseOutlineToTree } from '../model';
import '../canvas.css';

interface CodeBlockState {
  kind: 'codeBlock';
  fileId?: string;
  language?: string;
  source?: string;
  readonly?: boolean;
}

export default function mount(view: TanoPluginViewApi) {
  const app = document.getElementById('app') ?? document.body;
  app.innerHTML = '';

  const root = document.createElement('main');
  root.className = 'mm-root';
  root.setAttribute('aria-label', '思维导图代码块');
  app.appendChild(root);

  let currentTheme: PluginResolvedTheme | undefined = view.theme();
  const canvas = new MindMapCanvas({
    container: root,
    editable: false,
    compact: true,
    getTheme: () => currentTheme,
  });

  let lastSource = '';
  const renderSource = (source: string) => {
    const trimmed = source.trim();
    if (!trimmed) {
      const emptyTree = parseOutlineToTree('# 思维导图\n- 在源码中输入 Markdown 大纲', '思维导图');
      canvas.setReadOnlyTree(emptyTree, 'logical', 'auto', false);
      return;
    }
    const tree = parseOutlineToTree(source, '思维导图');
    const preserveFit = lastSource.length > 0;
    lastSource = source;
    canvas.setReadOnlyTree(tree, 'logical', 'auto', preserveFit);
  };

  const unsubState = view.onState((raw: PluginJson) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const state = raw as unknown as CodeBlockState;
    if (typeof state.source === 'string') {
      renderSource(state.source);
    }
  });

  const unsubTheme = view.onTheme((theme) => {
    currentTheme = theme;
    canvas.render();
  });

  addEventListener(
    'pagehide',
    () => {
      unsubState();
      unsubTheme();
      canvas.dispose();
    },
    { once: true },
  );
}
