// @vitest-environment jsdom
import { beforeAll, afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import type { Ref } from 'vue';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { configureWorkbench, type WorkbenchRuntime } from '@tano.page/workbench/runtime';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { createWorkspaceObjectsRuntime } from '../../objects/runtime';
import { createWorkspacePluginsState } from '../../plugins/runtime/workspace-plugins-state';
import { pluginsContribution } from '../../plugins/distro/contribution';
import { createWorkspaceAssistantBridge } from '../context/workspace-bridge';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useAssistantStore } from '../store';
import { ASSISTANT_TAB_ID } from '../context/navigation';
import AssistantPanel from './AssistantPanel.vue';
import { preloadAssistantMarkdownEditor } from '../distro/async-components';
import { setUiLocale, preloadUiLocale } from '@tano.page/workbench/i18n';
import { assistantTaskPrompts } from '../language';
import { demoAssistantTransport } from '../transport';
import type { AssistantTransport } from '@tano.page/protocol';
import { composerEditorOf } from '../composer/composer-editor';
let app: ReturnType<typeof createApp> | undefined;
let pinia: ReturnType<typeof createPinia>;
let root: HTMLDivElement;
const composerInput = () => root.querySelector<HTMLElement>('.assistant-composer-input')!;
const composerEditor = () => composerEditorOf(composerInput())!;
/** Type into the composer the way a browser reports it: one cancelable beforeinput per character. */
function typeInComposer(text: string) {
  for (const data of text) composerInput().dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data, bubbles: true, cancelable: true }));
}
function editComposer(inputType: string) {
  const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true });
  composerInput().dispatchEvent(event);
  return event;
}
function keyInComposer(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  composerInput().dispatchEvent(event);
  return event;
}
afterEach(() => { setUiLocale('zh-CN'); app?.unmount(); root?.remove(); useWorkspaceStore(pinia).dispose(); disposePinia(pinia); vi.unstubAllGlobals(); });
it('opens task evidence from an assistant report and disables references in a different workspace', async () => {
  localStorage.clear();
  pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: false, mobile: false });
  setActivePinia(pinia); const workspace = useWorkspaceStore(); workspace.attachObjectsRuntime(createWorkspaceObjectsRuntime()); await workspace.openWorkspace();
  const task = await workspace.createObject({ type: 'event', name: '验收', description: '', archived: false, properties: { checkable: true, completed: true } });
  const assistant = useAssistantStore(); assistant.setDisplayMode('sidebar');
  await vi.waitFor(() => expect(assistant.loading).toBe(false));
  assistant.session = { version: 1, id: crypto.randomUUID(), workspaceId: workspace.workspace!.id, title: '周报', createdAt: 1, updatedAt: 1, revision: 0,
    messages: [{ id: 'answer', role: 'assistant', content: `本周完成 [@验收](object://event/${task.object.id})。`, createdAt: 1, state: 'completed' }] };
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  const opened = vi.fn(); root = document.createElement('div'); document.body.append(root);
  app = createApp(() => h(AssistantPanel, { onOpenReference: opened })).use(pinia); app.mount(root);
  await vi.waitFor(() => expect(root.querySelector('.tano-reference button')).not.toBeNull());
  root.querySelector<HTMLButtonElement>('.tano-reference button')!.click();
  expect(opened).toHaveBeenCalledWith({ type: 'event', id: task.object.id });
  expect(root.querySelector<HTMLButtonElement>('.tano-reference button')!.dataset.tooltip).toContain('已完成');
  assistant.session.workspaceId = 'another-workspace'; await nextTick();
  expect(root.querySelector<HTMLButtonElement>('.tano-reference button')!.disabled).toBe(true);
});

async function mountEmptyConversation(
  fullscreenTarget?: string | Ref<HTMLElement | undefined>,
  assistantTransport?: AssistantTransport,
  attachments?: WorkbenchRuntime['attachments'],
) {
  localStorage.clear();
  vi.stubGlobal('navigator', Object.create(navigator, {
    platform: { value: navigator.platform },
    userAgent: { value: navigator.userAgent },
    locks: { value: { request: async (_name: string, action: () => unknown) => action() } },
  }));
  pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), assistant: assistantTransport, attachments, native: false, mobile: false });
  setActivePinia(pinia);
  const workspace = useWorkspaceStore();
  workspace.attachPluginsRuntime(createWorkspacePluginsState);
  workspace.attachAssistantBridge(createWorkspaceAssistantBridge);
  await workspace.openWorkspace();
  const file = workspace.workspace!.files.find(file => file.kind === 'file' && file.path.endsWith('.md'))!;
  await workspace.openFileInNewTab(file);
  const assistant = useAssistantStore(); assistant.setDisplayMode('sidebar');
  await vi.waitFor(() => expect(assistant.loading).toBe(false));
  assistant.open();
  root = document.createElement('div'); document.body.append(root);
  app = createApp(() => h(AssistantPanel, { fullscreenTarget: typeof fullscreenTarget === 'string' ? fullscreenTarget : fullscreenTarget?.value })).use(pinia); app.mount(root);
  await nextTick();
  return { workspace, assistant };
}

it('uses the configured marketplace catalog from the composer and opens the suggested plugin on click', async () => {
  const url = 'https://diagrams.example.test/index.json';
  const prompt = '市场里有哪些画图或思维导图插件？';
  const date = '2026-12-25T00:00:00.000Z';
  const catalog = {
    catalogVersion: 1, name: '绘图目录', updatedAt: date,
    publishers: [{ id: 'team', name: 'Team', homepage: 'https://diagrams.example.test/', pluginIds: ['test-diagram'] }],
    releases: [{
      publisher: 'team', manifest: { manifestVersion: 1, id: 'test-diagram', name: '绘图工具', version: '1.0.0',
        description: '绘图和思维导图', objectTypes: [], relationTypes: [] },
      integrity: 'a'.repeat(64), bytes: 100, publishedAt: date, source: 'https://diagrams.example.test/commit',
      license: 'MIT', status: 'published', notes: '绘图工具发布',
    }],
  };
  const fetchIndex = vi.fn(async () => new Response(JSON.stringify(catalog)));
  const request: AssistantTransport['request'] = async (_id, request, _signal, chunk) => {
    const toolResults = request.messages.filter(message => message.role === 'tool');
    const tools = request.tools?.map(tool => tool.function.name);
    const emit = (delta: unknown, finish_reason: string) => chunk(new TextEncoder().encode(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\ndata: [DONE]\n\n`,
    ));
    const call = (id: string, name: string, args: unknown) => emit({
      tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    }, 'tool_calls');
    expect(tools).not.toContain('install_plugin');
    if (!toolResults.length) {
      expect(request.messages.filter(message => message.role === 'user').at(-1)?.content).toContain(prompt);
      expect(tools).toContain('load_tools');
      call('load-marketplace', 'load_tools', { groups: ['marketplace'] });
      return;
    }
    if (toolResults.length === 1) {
      expect(tools).toContain('search_marketplace_plugins');
      expect(tools).toContain('inspect_marketplace_plugin');
      call('find-diagram', 'search_marketplace_plugins', { query: '绘图' });
      return;
    }
    const result = JSON.parse(String(toolResults.at(-1)?.content));
    const recommendation = result.plugins.find((item: { id: string }) => item.id === 'test-diagram');
    emit({ content: `推荐[绘图工具](${recommendation.navigation.href})。` }, 'stop');
  };
  const { workspace, assistant } = await mountEmptyConversation(undefined, { ...demoAssistantTransport(), request });
  const dispose = await pluginsContribution.activate?.({ pinia, native: false, mobile: false, store: workspace });
  try {
    vi.stubGlobal('fetch', fetchIndex);
    const source = workspace.addCatalogSource(url);
    const initialInstalled = workspace.installedPlugins.map(plugin => plugin.manifest.id);
    await assistant.selectModel(assistant.models[0] ?? 'demo');
    composerInput().focus();
    typeInComposer(prompt);
    keyInComposer('Enter');
    const href = '#workbench-resource-plugin:test-diagram:catalog:' + source.id;
    const link = () => root.querySelector<HTMLAnchorElement>(`.assistant-answer a[href="${href}"]`);
    await vi.waitFor(() => {
      const reply = assistant.session?.messages.at(-1);
      expect(reply, reply?.error).toMatchObject({
        state: 'completed',
        toolResults: expect.arrayContaining([expect.objectContaining({ name: 'search_marketplace_plugins', status: 'succeeded' })]),
      });
    });
    expect(fetchIndex).toHaveBeenCalledWith(url, expect.objectContaining({ credentials: 'omit' }));
    await vi.waitFor(() => expect(link()).not.toBeNull());
    expect(workspace.activeId).not.toContain('test-diagram');
    link()!.click();
    await vi.waitFor(() => expect(workspace.activeId).toBe('plugin:test-diagram:catalog:' + source.id));
    expect(workspace.installedPlugins.map(plugin => plugin.manifest.id)).toEqual(initialInstalled);
  } finally {
    if (typeof dispose === 'function') await dispose();
  }
});

it('prepares automatic translation in one click without rewriting a draft on locale change', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  setUiLocale('en-US'); await nextTick();
  const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('.assistant-starter')];
  expect(buttons().map(button => button.textContent)).toEqual(['Summarize this note', 'Polish this note', 'Translate this note', 'Extract action items']);
  buttons()[2]!.click(); await nextTick();
  // 当前文档作为内联引用追加在提示词后面。
  expect(assistant.prompt).toBe(`${assistantTaskPrompts.starters.translate}\u2002@${workspace.active!.path}\u2002`);
  expect(assistant.files).toContain(workspace.active!.id);
  expect(document.activeElement).toBe(composerInput());
  expect(buttons()[2]!.hasAttribute('aria-haspopup')).toBe(false);
  expect(buttons()[2]!.querySelectorAll('svg')).toHaveLength(1);
  expect(root.querySelector('.assistant-popover')).toBeNull();
  assistant.prompt = '用户草稿 {0}: please answer in Japanese';
  setUiLocale('zh-CN'); await nextTick();
  expect(assistant.prompt).toBe('用户草稿 {0}: please answer in Japanese');
  expect(buttons().map(button => button.textContent)).toContain('翻译这篇笔记');
  buttons()[2]!.click(); await nextTick();
  expect(assistant.prompt).toBe(`请结合这篇笔记的内容与对话上下文，将其翻译为合适的目标语言，并保留原有的 Markdown 格式。\u2002@${workspace.active!.path}\u2002`);
  expect(assistant.files.filter(id => id === workspace.active!.id)).toHaveLength(1);
  expect(root.querySelector('.assistant-popover')).toBeNull();
});

it.each(['zh-CN', 'en-US'] as const)('shows live work, collapses it on completion and copies only the final answer (%s)', async locale => {
  const { assistant } = await mountEmptyConversation();
  setUiLocale(locale);
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  assistant.session!.messages = [{ id: 'activity-reply', role: 'assistant', createdAt: 1, state: 'running',
    content: '先查资料。\n\n最终总结。', toolResults: [], activity: [
      { kind: 'text', start: 0, end: 5, phase: 'working' },
      { kind: 'tool', name: 'search_documents', status: 'running' },
    ] }];
  await nextTick();
  const reply = assistant.session!.messages[0];
  const process = root.querySelector<HTMLDetailsElement>('.assistant-process')!;
  expect(process.open).toBe(true);
  expect(process.textContent).toContain(locale === 'en-US' ? 'Running' : '执行中');
  reply.toolResults!.push({ name: 'search_documents', status: 'succeeded' });
  Object.assign(reply.activity![1], { status: 'succeeded', resultIndex: 0 });
  reply.activity!.push({ kind: 'text', start: 7, end: 12, phase: 'pending' });
  await vi.waitFor(() => expect(root.querySelector('.assistant-message-assistant > .assistant-answer')?.textContent).toContain('最终总结。'));
  const answerView = root.querySelector('.assistant-message-assistant > .assistant-answer .ProseMirror');
  Object.assign(reply.activity![2], { phase: 'answer' });
  reply.state = 'completed'; await nextTick();
  expect(process.open).toBe(false);
  expect(root.querySelector('.assistant-message-assistant > .assistant-answer .ProseMirror')).toBe(answerView);
  root.querySelector<HTMLButtonElement>(locale === 'en-US' ? '[aria-label="Copy assistant answer"]' : '[aria-label="复制助手回答"]')!.click();
  expect(writeText).toHaveBeenCalledWith('最终总结。');
  process.querySelector('summary')!.click(); await nextTick();
  expect(process.open).toBe(true);
  await vi.waitFor(() => expect(process.textContent).toContain('先查资料。'));
  expect(process.textContent).toContain(locale === 'en-US' ? 'Completed' : '已完成');
});

it('keeps failure counts visible after folding and does not export intermediate commentary as an answer', async () => {
  const { assistant } = await mountEmptyConversation();
  assistant.session!.messages = [{ id: 'failed-work', role: 'assistant', createdAt: 1, state: 'failed',
    content: '先查资料。', error: '连接中断', toolResults: [{ name: 'read_document', status: 'failed', error: '文档已移除' }], activity: [
      { kind: 'text', start: 0, end: 5, phase: 'working' },
      { kind: 'tool', name: 'read_document', status: 'failed', resultIndex: 0 },
    ] }];
  await nextTick();
  expect(root.querySelector('.assistant-process summary')?.textContent).toContain('1 次失败');
  expect(root.querySelector('.assistant-run-detail')?.textContent).toContain('连接中断');
  expect(root.querySelector<HTMLButtonElement>('[aria-label="复制助手回答"]')!.disabled).toBe(true);
  expect(root.querySelector<HTMLButtonElement>('[aria-label="将助手回答保存为文档"]')!.disabled).toBe(true);
  root.querySelector<HTMLElement>('.assistant-process summary')!.click(); await nextTick();
  expect(root.querySelector('.assistant-tool-step-error')?.textContent).toBe('文档已移除');
});

it('shows tool status as a glyph and reveals the call input and output on click', async () => {
  const { assistant } = await mountEmptyConversation();
  assistant.session!.messages = [{ id: 'tool-detail', role: 'assistant', createdAt: 1, state: 'running',
    content: '', toolResults: [{ name: 'shell', status: 'succeeded' }], activity: [
      { kind: 'tool', name: 'shell', status: 'succeeded', resultIndex: 0, input: '{\n  "command": "npm test"\n}', output: '{\n  "stdout": "5 passed"\n}' },
      { kind: 'tool', name: 'read', status: 'running', input: '{\n  "path": "notes/会议.md"\n}' },
    ] }];
  await nextTick();
  const steps = [...root.querySelectorAll<HTMLElement>('.assistant-tool-step')];
  expect(steps.map(step => step.dataset.status)).toEqual(['succeeded', 'running']);
  expect(steps[1]!.querySelector('.assistant-tool-step-target')?.textContent).toBe('notes/会议.md');
  expect(steps[1]!.querySelector('.assistant-tool-step-spinner')).not.toBeNull();
  const row = steps[0]!.querySelector<HTMLButtonElement>('.assistant-tool-step-row')!;
  expect(row.getAttribute('aria-expanded')).toBe('false');
  row.click(); await nextTick();
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(steps[0]!.querySelector('.assistant-tool-step-input')?.textContent).toBe('npm test');
  expect(steps[0]!.querySelector('.assistant-tool-step-output')?.textContent).toBe('5 passed');
});

it.each(['zh-CN', 'en-US'] as const)('keeps waiting work open and shows real partial results after interruption (%s)', async locale => {
  const { assistant } = await mountEmptyConversation();
  setUiLocale(locale);
  assistant.session!.messages = [{ id: 'waiting-work', role: 'assistant', createdAt: 1, state: 'waiting',
    content: 'Waiting for an answer.', activity: [{ kind: 'text', start: 0, end: 22, phase: 'working' }],
    proposals: ['applied', 'ready', 'unknown'].map(status => ({ id: status, runId: 'waiting-work', workspaceId: assistant.session!.workspaceId,
      kind: 'create', path: `${status}.md`, base: '', content: 'text', reason: 'test', status: status as 'applied' | 'ready' | 'unknown' })),
  }];
  await nextTick();
  const process = root.querySelector<HTMLDetailsElement>('.assistant-process')!;
  expect(process.open).toBe(true);
  expect(process.querySelector('summary')?.textContent).toContain(locale === 'en-US' ? 'Waiting for your answer' : '等待你的回答');
  expect(root.querySelector('.assistant-run-summary')).toBeNull();
  expect(root.querySelector('[aria-label="Copy assistant answer"], [aria-label="复制助手回答"]')).toBeNull();
  const reply = assistant.session!.messages[0];
  reply.state = 'failed'; reply.termination = { reason: 'round_limit' };
  await nextTick();
  expect(process.open).toBe(false);
  const summary = root.querySelector('.assistant-run-summary')!;
  expect(summary.textContent).toContain(locale === 'en-US' ? 'Request round limit reached' : '已达到请求轮数上限');
  expect(summary.querySelectorAll('li')).toHaveLength(0);
  const changeList = root.querySelector('.assistant-change-list')!;
  changeList.querySelector<HTMLButtonElement>('.change-list-toggle')!.click();
  await nextTick();
  expect([...changeList.querySelectorAll('.change-file-name')].map(item => item.textContent)).toEqual(['applied.md', 'ready.md', 'unknown.md']);
  expect(root.querySelector('.assistant-message-assistant > .assistant-answer')).toBeNull();
  expect(root.querySelector<HTMLButtonElement>('[aria-label="Copy assistant answer"], [aria-label="复制助手回答"]')!.disabled).toBe(true);
});

it('selects reasoning beside the model, restores focus, and hides it for other connections', async () => {
  const { assistant } = await mountEmptyConversation();
  expect(root.querySelector('[aria-label="选择推理强度"]')).toBeNull();
  assistant.connections[0].kind = 'codex-cli';
  assistant.reasoningEffort = 'medium';
  await nextTick();
  const trigger = root.querySelector<HTMLButtonElement>('[aria-label="选择推理强度"]')!;
  expect(trigger.closest('.assistant-composer')).not.toBeNull();
  expect(trigger.textContent?.trim()).toBe('中');
  trigger.click(); await nextTick();
  const menu = root.querySelector('#assistant-reasoning-options')!;
  expect(menu.querySelector('[aria-label="中"]')!.getAttribute('aria-checked')).toBe('true');
  menu.querySelector<HTMLButtonElement>('[aria-label="低"]')!.click();
  await vi.waitFor(() => expect(root.querySelector('#assistant-reasoning-options')).toBeNull());
  expect(assistant.reasoningEffort).toBe('low');
  expect(assistant.session!.reasoningEffort).toBe('low');
  expect(document.activeElement).toBe(trigger);
  trigger.click(); await nextTick();
  root.querySelector('#assistant-reasoning-options')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick(); expect(document.activeElement).toBe(trigger);
  assistant.busy = true; await nextTick(); expect(trigger.disabled).toBe(true);
  assistant.busy = false; assistant.connections[0].kind = 'claude-cli'; await nextTick();
  expect(root.querySelector('[aria-label="选择推理强度"]')).toBeNull();
});

it('hides the notice for absent proposals while preserving failed receipts and actual proposals', async () => {
  const { assistant, workspace } = await mountEmptyConversation();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  assistant.session!.messages = [{ id: 'reply', role: 'assistant', createdAt: 1, state: 'completed',
    content: '我已经提出了创建 test.md 的建议，请采纳。', proposals: [],
    toolResults: [{ name: 'propose_create', status: 'failed', error: '新文档路径或正文无效' }] }];
  await nextTick();
  expect(root.querySelector('.assistant-result-notice')).toBeNull();
  expect(root.querySelector('.assistant-proposal')).toBeNull();
  const failures = root.querySelector<HTMLDetailsElement>('.assistant-tool-errors')!;
  failures.querySelector('summary')!.click();
  expect(failures.open).toBe(true);
  expect(failures.textContent).toContain('创建文档建议：新文档路径或正文无效');
  assistant.session!.messages[0].proposals!.push({ id: 'real-proposal', runId: 'reply', workspaceId: workspace.workspace!.id,
    kind: 'create', path: 'test.md', content: '# Test', base: '', reason: '测试', status: 'ready' });
  await nextTick();
  expect(root.querySelector('.assistant-result-notice')).toBeNull();
  expect(root.querySelector('.assistant-change-list')?.textContent).toContain('1 个文件 · 1 项操作');
  expect(root.querySelector('.assistant-file-change')).toBeNull();
  root.querySelector<HTMLElement>('.change-list-toggle')!.click();
  await nextTick();
  root.querySelector<HTMLElement>('.assistant-file-change summary')!.click();
  await vi.waitFor(() => expect(root.querySelector('.assistant-proposal')).not.toBeNull());
  expect(root.querySelector('.assistant-proposal')?.textContent).toContain('新增 · test.md');
  expect(root.querySelector('.assistant-proposal')?.textContent).toContain('查看差异');
});

it('renders Markdown as answer chunks arrive and keeps the same view when generation completes', async () => {
  const { assistant } = await mountEmptyConversation();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  assistant.session!.messages = [
    { id: 'question', role: 'user', content: '**总结**', createdAt: 1 },
    { id: 'streaming-answer', role: 'assistant', content: '', createdAt: 1, state: 'running' },
  ];
  await nextTick();
  const message = assistant.session!.messages[1]!;
  const reply = root.querySelector('.assistant-message-assistant')!;
  expect(reply.querySelector('.assistant-answer')).toBeNull();
  message.content = '## 文档总结\n\n**主要内容**\n\n- 数学公式';
  await nextTick();
  // More content can arrive while the editor is still initializing.
  message.content += '\n- 代码示例';
  await vi.waitFor(() => {
    expect(reply.querySelector('h2')?.textContent).toBe('文档总结');
    expect(reply.querySelector('strong')?.textContent).toBe('主要内容');
    expect(reply.querySelectorAll('li')).toHaveLength(2);
  });
  const view = reply.querySelector('.ProseMirror')!;
  expect(view.getAttribute('contenteditable')).toBe('false');
  expect(root.querySelector('.assistant-message-user .assistant-message-text')?.textContent).toBe('**总结**');
  expect(reply.querySelector('.assistant-message-actions')).toBeNull();
  message.content += '\n\n公式：$a^2+b^2=c^2$\n\n```js\nconst answer =';
  await vi.waitFor(() => {
    expect(reply.querySelector('.katex')).not.toBeNull();
    expect(reply.querySelector('pre')?.textContent).toContain('const answer =');
  });
  message.content += ' 42;\n```\n\n**生成完成**';
  await vi.waitFor(() => {
    expect(reply.querySelector('pre')?.textContent).toContain('const answer = 42;');
    expect([...view.querySelectorAll('strong')].at(-1)?.textContent).toBe('生成完成');
  });
  expect(message.state).toBe('running');
  expect(reply.querySelector('.ProseMirror')).toBe(view);
  message.state = 'completed';
  await nextTick();
  expect(reply.querySelector('.ProseMirror')).toBe(view);
  expect(reply.querySelector('[aria-label="复制助手回答"]')).not.toBeNull();
});

it('preserves partially streamed Markdown in the folded work log after interruption', async () => {
  const { assistant } = await mountEmptyConversation();
  assistant.session!.messages = [{ id: 'partial-answer', role: 'assistant',
    content: '## 已生成内容\n\n```text\n尚未写完', createdAt: 1, state: 'running' }];
  await vi.waitFor(() => expect(root.querySelector('.assistant-answer h2')?.textContent).toBe('已生成内容'));
  assistant.session!.messages[0]!.state = 'interrupted';
  await nextTick();
  expect(root.querySelector('.assistant-message-assistant > .assistant-answer')).toBeNull();
  const process = root.querySelector<HTMLDetailsElement>('.assistant-process')!;
  expect(process.open).toBe(false);
  process.querySelector('summary')!.click();
  await vi.waitFor(() => expect(process.querySelector('.assistant-answer pre')?.textContent).toContain('尚未写完'));
  expect(root.querySelector('.assistant-run-summary')?.textContent).toContain('已中断');
  expect(root.querySelector('.assistant-message-error')).toBeNull();
});

it('shows sent selections above the user bubble while keeping retrieved sources and answer links with the reply', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  const source = await workspace.assistantSnapshot({ id: workspace.workspace!.id, path: workspace.workspace!.path }, workspace.active!.id);
  source.id = 'S1';
  const retrieved = { ...source, id: 'S2', fileId: 'other-file', path: '检索结果.md' };
  source.selection = { text: '当时划选的文字' };
  assistant.session!.messages = [
    { id: 'question', role: 'user', content: '你好', createdAt: 1 },
    { id: 'answer', role: 'assistant', content: '', createdAt: 1, state: 'running', sources: [source, retrieved], attachedSourceIds: ['S1'] },
  ];
  await nextTick();
  const user = root.querySelector('.assistant-message-user')!;
  const reply = root.querySelector('.assistant-message-assistant')!;
  expect(user.querySelector('.assistant-message-text')!.previousElementSibling).toBe(user.querySelector('.assistant-attachments'));
  expect(user.querySelector('.assistant-attachments')!.textContent).toBe(source.selection.text);
  expect(user.querySelector('.assistant-sent-selection')!.textContent).toBe(source.selection.text);
  expect(reply.querySelector('.assistant-citations')!.textContent).toBe('S2 · 检索结果.md');
  assistant.files = [];
  assistant.selection = { fileId: source.fileId, text: '后来划选的另一段文字' };
  await nextTick();
  expect(user.querySelector('.assistant-sent-selection')!.textContent).toBe(source.selection.text);
  assistant.selection = null;
  assistant.session = JSON.parse(JSON.stringify(assistant.session));
  await nextTick();
  expect(user.querySelector('.assistant-attachments')!.textContent).toBe(source.selection.text);
  const open = vi.spyOn(workspace, 'openFileInNewTab');
  const tabsBefore = workspace.tabs.map(tab => tab.id);
  user.querySelector<HTMLButtonElement>('.assistant-attachments button')!.click();
  await nextTick();
  expect(workspace.active?.id).toBe(source.fileId);
  assistant.session!.messages[1]!.content = '参见[来源:S1]。';
  await vi.waitFor(() => expect(reply.querySelector('.assistant-answer a')).not.toBeNull());
  reply.querySelector<HTMLAnchorElement>('.assistant-answer a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
  await nextTick();
  user.querySelector<HTMLButtonElement>('.assistant-sent-selection')!.click();
  await nextTick();
  expect(open).not.toHaveBeenCalled();
  expect(workspace.tabs.map(tab => tab.id)).toEqual(tabsBefore);
  // Document references are rendered inline rather than as a top pill row; only selections remain above the prompt.
  delete assistant.session!.messages[1]!.attachedSourceIds;
  await nextTick();
  expect(user.querySelectorAll('.assistant-attachments button')).toHaveLength(1);
  expect(reply.querySelector('.assistant-citations')).toBeNull();
  assistant.session!.messages[1]!.attachedSourceIds = [];
  await nextTick();
  expect(user.querySelector('.assistant-attachments')).toBeNull();
  expect(reply.querySelectorAll('.assistant-citations button')).toHaveLength(2);
});

it('renders sent file references inline like the composer without a top file pill row', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  const active = workspace.active!;
  const other = workspace.workspace!.files.find(file => file.kind === 'file' && file.id !== active.id)!;
  const source = await workspace.assistantSnapshot({ id: workspace.workspace!.id, path: workspace.workspace!.path }, active.id);
  source.id = 'S1';
  const historical = { ...source, id: 'S2', fileId: 'removed-file', path: '已归档文档.md' };
  assistant.session!.messages = [
    { id: 'question', role: 'user', content: `@${active.path}\u2002对比\u2002@${historical.path}\u2002的差异`, createdAt: 1 },
    { id: 'answer', role: 'assistant', content: '好的', createdAt: 1, state: 'completed', sources: [source, historical], attachedSourceIds: ['S1', 'S2'] },
  ];
  await nextTick();
  const user = root.querySelector('.assistant-message-user')!;
  expect(user.querySelector('.assistant-attachments')).toBeNull();
  const refs = user.querySelectorAll<HTMLElement>('.assistant-message-text .assistant-inline-reference');
  expect(refs).toHaveLength(2);
  expect(refs[0]!.querySelector('.assistant-inline-reference-name')!.textContent).toBe(active.path);
  expect(refs[0]!.querySelector('svg')).not.toBeNull();
  expect(refs[1]!.querySelector('.assistant-inline-reference-name')!.textContent).toBe(historical.path);
  expect(refs[1]!.querySelector('svg')).not.toBeNull();
  expect(user.querySelector('.assistant-message-text')!.textContent).toBe(`${active.path}对比${historical.path}的差异`);
  // Clicking an inline file reference opens the referenced document.
  await workspace.openFile(other);
  expect(workspace.active?.id).toBe(other.id);
  refs[0]!.click();
  await vi.waitFor(() => expect(workspace.active?.id).toBe(active.id));
});

it('moves the same conversation between sidebar, floating and the current tab with a keyboard-accessible mode menu', async () => {
  const { workspace, assistant } = await mountEmptyConversation('#assistant-test-fullscreen');
  const host = document.createElement('div'); host.id = 'assistant-test-fullscreen'; root.append(host);
  const originalPanel = root.querySelector('.assistant-panel');
  const originalInput = composerInput();
  assistant.prompt = '未发送的草稿';
  const files = [...assistant.files];
  await nextTick();
  const choose = async (mode: string) => {
    document.querySelector<HTMLButtonElement>('[aria-label="助手更多选项"]')!.click(); await nextTick();
    const menu = document.querySelector('#assistant-more-options')!;
    expect(menu.querySelector('[aria-checked="true"]')!.textContent).toContain(({ sidebar: '侧栏', floating: '浮动', fullscreen: '全屏', window: '独立窗口' })[assistant.displayMode]);
    [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(button => button.textContent === mode)!.click();
    await nextTick(); await nextTick();
    expect(document.querySelector('#assistant-more-options')).toBeNull();
    expect(document.querySelector('.assistant-composer-input')).toBe(originalInput);
    expect(assistant.prompt).toBe('未发送的草稿');
  };
  await choose('浮动');
  expect(document.body.querySelector('.assistant-panel-floating')).toBe(originalPanel);
  expect(originalPanel!.parentElement).toBe(document.body);
  expect(root.querySelector('.assistant-panel')).toBeNull();
  expect(document.querySelector('[aria-label="调整浮动助手大小"]')).toBeNull();
  await choose('全屏');
  expect(host.querySelector('.assistant-panel-fullscreen')).toBe(originalPanel);
  expect(assistant.fullscreenTabId).toBe('');
  document.querySelector<HTMLButtonElement>('[aria-label="助手更多选项"]')!.click(); await nextTick();
  expect(document.activeElement!.textContent).toBe('侧栏');
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  expect(document.activeElement!.textContent).toBe('全屏');
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await nextTick();
  expect(document.activeElement).toBe(document.querySelector('[aria-label="助手更多选项"]'));
  await choose('侧栏');
  expect(root.querySelector('.assistant-panel-sidebar')).toBe(originalPanel);
  expect(host.querySelector('.assistant-panel')).toBeNull();
  await choose('浮动');
  expect(originalPanel!.parentElement).toBe(document.body);
  await choose('全屏');
  expect(originalPanel!.parentElement).toBe(host);
  await choose('侧栏');
  expect(assistant.files).toEqual(files);
});

it('opens the dedicated assistant tab when switching to fullscreen from the mode menu and restores the document on return', async () => {
  const { workspace, assistant } = await mountEmptyConversation('#assistant-test-fullscreen-tab');
  workspace.registerViews([{ id: ASSISTANT_TAB_ID, label: '助手', icon: {} }]);
  const host = document.createElement('div'); host.id = 'assistant-test-fullscreen-tab'; root.append(host);
  const originalDocId = workspace.activeId;
  expect(originalDocId).toBeTruthy();
  expect(workspace.tabs.some(tab => tab.id === ASSISTANT_TAB_ID)).toBe(false);
  document.querySelector<HTMLButtonElement>('[aria-label="助手更多选项"]')!.click(); await nextTick();
  [...document.querySelectorAll<HTMLButtonElement>('#assistant-more-options [role="menuitemradio"]')]
    .find(button => button.textContent === '全屏')!.click();
  await nextTick(); await nextTick();
  expect(workspace.activeId).toBe(ASSISTANT_TAB_ID);
  expect(workspace.tabs.some(tab => tab.id === originalDocId)).toBe(true);
  expect(workspace.tabs.some(tab => tab.id === ASSISTANT_TAB_ID)).toBe(true);
  expect(assistant.fullscreenTabId).toBe(ASSISTANT_TAB_ID);
  expect(assistant.isFullscreenTab(ASSISTANT_TAB_ID)).toBe(true);
  expect(assistant.isFullscreenTab(originalDocId)).toBe(false);
  expect(host.querySelector('.assistant-panel-fullscreen')).not.toBeNull();
  // Switching back to sidebar closes the assistant tab and returns to the original document tab.
  document.querySelector<HTMLButtonElement>('[aria-label="助手更多选项"]')!.click(); await nextTick();
  [...document.querySelectorAll<HTMLButtonElement>('#assistant-more-options [role="menuitemradio"]')]
    .find(button => button.textContent === '侧栏')!.click();
  await nextTick(); await nextTick();
  expect(assistant.displayMode).toBe('sidebar');
  expect(assistant.opened).toBe(true);
  expect(workspace.activeId).toBe(originalDocId);
  expect(workspace.tabs.some(tab => tab.id === ASSISTANT_TAB_ID)).toBe(false);
});

it('hides the fullscreen assistant immediately without playing a sidebar leave animation when returning to the original tab', async () => {
  localStorage.clear();
  vi.stubGlobal('navigator', Object.create(navigator, {
    platform: { value: navigator.platform },
    locks: { value: { request: async (_name: string, action: () => unknown) => action() } },
  }));
  pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: false, mobile: false });
  setActivePinia(pinia);
  const workspace = useWorkspaceStore();
  workspace.attachPluginsRuntime(createWorkspacePluginsState);
  workspace.attachAssistantBridge(createWorkspaceAssistantBridge);
  await workspace.openWorkspace();
  workspace.registerViews([{ id: ASSISTANT_TAB_ID, label: '助手', icon: {} }]);
  const file = workspace.workspace!.files.find(entry => entry.kind === 'file' && entry.path.endsWith('.md'))!;
  await workspace.openFileInNewTab(file);
  const originalDocId = workspace.activeId;
  const assistant = useAssistantStore();
  assistant.setDisplayMode('sidebar');
  await vi.waitFor(() => expect(assistant.loading).toBe(false));
  assistant.open();
  const closed = vi.fn();
  root = document.createElement('div'); document.body.append(root);
  app = createApp(() => h(AssistantPanel, { fullscreenTarget: '#assistant-test-tab-return', onClosed: closed })).use(pinia);
  app.mount(root);
  const host = document.createElement('div'); host.id = 'assistant-test-tab-return'; root.append(host);
  await nextTick();
  const panel = root.querySelector<HTMLElement>('.assistant-panel')!;
  assistant.setDisplayMode('fullscreen');
  await nextTick(); await nextTick();
  expect(workspace.activeId).toBe(ASSISTANT_TAB_ID);
  expect(host.contains(panel)).toBe(true);
  // Switch back to the original document tab: no sidebar leave transition should flash.
  workspace.activeId = originalDocId;
  await nextTick(); await nextTick();
  expect(assistant.opened).toBe(false);
  expect(assistant.displayMode).toBe('sidebar');
  expect(panel.classList.contains('assistant-sidebar-leave-active')).toBe(false);
  expect(panel.classList.contains('assistant-floating-leave-active')).toBe(false);
  expect(panel.style.display).toBe('none');
  expect(closed).toHaveBeenCalledTimes(1);
});

it('shows the separate window display mode only when supported and switches into window mode', async () => {
  const { assistant } = await mountEmptyConversation();
  document.querySelector<HTMLButtonElement>('[aria-label="助手更多选项"]')!.click(); await nextTick();
  expect([...document.querySelectorAll<HTMLButtonElement>('#assistant-more-options [role="menuitemradio"]')].map(button => button.textContent)).toEqual(['侧栏', '浮动', '全屏']);
  app?.unmount(); root.remove();
  root = document.createElement('div'); document.body.append(root);
  app = createApp(() => h(AssistantPanel, { canOpenWindow: true })).use(pinia); app.mount(root);
  await nextTick();
  document.querySelector<HTMLButtonElement>('[aria-label="助手更多选项"]')!.click(); await nextTick();
  const options = [...document.querySelectorAll<HTMLButtonElement>('#assistant-more-options [role="menuitemradio"]')];
  expect(options.map(button => button.textContent)).toEqual(['侧栏', '浮动', '全屏', '独立窗口']);
  options[3]!.click();
  await nextTick();
  expect(assistant.displayMode).toBe('window');
  expect(root.querySelector('.assistant-panel-window')).not.toBeNull();
});

it('opens model recovery after a provider error without sending or changing the draft and references', async () => {
  const { assistant } = await mountEmptyConversation();
  const message = { id: 'failed-answer', role: 'assistant' as const, content: '', createdAt: 1,
    state: 'failed' as const, error: '模型服务返回 HTTP 403；服务要求通过标准 Codex 客户端使用此模型' };
  assistant.session = { version: 1, id: crypto.randomUUID(), workspaceId: useWorkspaceStore().workspace!.id,
    title: '失败问题', createdAt: 1, updatedAt: 1, revision: 0, messages: [message] };
  assistant.prompt = '保留草稿';
  const files = [...assistant.files];
  await nextTick();
  root.querySelector<HTMLButtonElement>('.assistant-recovery-actions button')!.click(); await nextTick();
  expect(root.querySelector('#assistant-model-options')).not.toBeNull();
  expect(assistant.session.messages).toHaveLength(1);
  expect(assistant.prompt).toBe('保留草稿');
  expect(assistant.files).toEqual(files);
  assistant.busy = true; await nextTick();
  expect(root.querySelector<HTMLButtonElement>('.assistant-recovery-actions button')!.disabled).toBe(true);
  assistant.busy = false;
});

it('restores the same fullscreen conversation when a compact pane replaces its host', async () => {
  const target = ref<HTMLElement>();
  const { assistant } = await mountEmptyConversation(target);
  const originalPanel = root.querySelector<HTMLElement>('.assistant-panel')!;
  const host = document.createElement('div'); root.append(host); target.value = host;
  assistant.prompt = '保留草稿'; assistant.setDisplayMode('fullscreen');
  await nextTick(); await nextTick();
  expect(originalPanel.parentElement).toBe(host);
  target.value = undefined; host.remove();
  await nextTick(); await nextTick();
  expect(originalPanel.parentElement).toBe(document.body);
  expect(originalPanel.style.display).toBe('none');
  const replacement = document.createElement('div'); root.append(replacement); target.value = replacement;
  await nextTick(); await nextTick();
  expect(replacement.querySelector('.assistant-panel')).toBe(originalPanel);
  expect(originalPanel.style.display).not.toBe('none');
  expect(composerEditorOf(originalPanel.querySelector('.assistant-composer-input'))!.value).toBe('保留草稿');
  expect(assistant.displayMode).toBe('fullscreen');
});

it('prepares a starter draft with the current document without sending', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  root.querySelector<HTMLButtonElement>('.assistant-starters button')!.click();
  await nextTick();
  expect(assistant.prompt).toBe(`请总结这篇笔记，提炼核心观点与重点。\u2002@${workspace.active!.path}\u2002`);
  expect(assistant.files).toEqual([workspace.active!.id]);
  // 引用是输入框里真实占位的不可编辑元素：图标 + 名称，不再有叠在 textarea 下面的镜像层。
  const reference = composerInput().querySelector<HTMLElement>('.assistant-inline-reference')!;
  expect(reference.getAttribute('contenteditable')).toBe('false');
  expect(reference.querySelector('.assistant-inline-reference-name')!.textContent).toBe(workspace.active!.path);
  expect(reference.querySelector('svg')).not.toBeNull();
  expect(root.querySelector('textarea, .assistant-composer-mirror')).toBeNull();
  expect(assistant.session!.messages).toHaveLength(0);
  expect(document.activeElement).toBe(composerInput());
  const starters = root.querySelectorAll<HTMLButtonElement>('.assistant-starters button');
  for (const index of [0, 2, 0]) {
    starters[index]!.click();
    await nextTick();
    expect(assistant.files).toEqual([workspace.active!.id]);
    expect(composerInput().querySelectorAll('.assistant-inline-reference')).toHaveLength(1);
  }
  expect(assistant.prompt).toBe(`请总结这篇笔记，提炼核心观点与重点。\u2002@${workspace.active!.path}\u2002`);
});

it('selects a model in the composer and dismisses menus without losing focus', async () => {
  const { assistant } = await mountEmptyConversation();
  await vi.waitFor(() => expect(assistant.modelsLoading).toBe(false));
  expect(root.querySelector('.assistant-model-option')).toBeNull();
  root.querySelector<HTMLButtonElement>('[aria-label="选择助手模型"]')!.click(); await nextTick();
  expect(document.activeElement).toBe(root.querySelector('.assistant-connection-option'));
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  expect(document.activeElement).toBe(root.querySelector('.assistant-model-option'));
  root.querySelector<HTMLButtonElement>('.assistant-model-option')!.click();
  await vi.waitFor(() => expect(root.querySelector('#assistant-model-options')).toBeNull());
  expect(assistant.modelId).toBe(assistant.models[0]);
  expect(root.querySelector('.assistant-compose-model')!.textContent).toContain(assistant.modelId);
  root.querySelector<HTMLButtonElement>('[aria-label="选择助手模型"]')!.click(); await nextTick();
  composerInput()!.dispatchEvent(new Event('pointerdown', { bubbles: true })); await nextTick();
  expect(root.querySelector('#assistant-model-options')).toBeNull();
  root.querySelector<HTMLButtonElement>('[aria-label="助手更多选项"]')!.click(); await nextTick();
  root.querySelector('#assistant-more-options')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await nextTick();
  expect(root.querySelector('#assistant-more-options')).toBeNull();
  expect(document.activeElement).toBe(root.querySelector('[aria-label="助手更多选项"]'));
  composerInput()!.focus();
  composerInput()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(document.activeElement).toBe(composerInput());
});

it('switches the connection from its list and returns to model selection', async () => {
  const { assistant } = await mountEmptyConversation();
  await vi.waitFor(() => expect(assistant.modelsLoading).toBe(false));
  const connection = { ...assistant.connections[0]!, id: crypto.randomUUID(), name: '备用连接', icon: 'siliconcloud' };
  assistant.connections.push(connection);
  await assistant.selectModel('模拟响应');
  root.querySelector<HTMLButtonElement>('[aria-label="选择助手模型"]')!.click(); await nextTick();
  const modelPopover = root.querySelector('#assistant-model-options');
  root.querySelector<HTMLButtonElement>('[aria-label="搜索模型列表"]')!.click(); await nextTick();
  const search = root.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')!;
  search.value = 'previous-model'; search.dispatchEvent(new Event('input')); await nextTick();
  root.querySelector<HTMLButtonElement>('[aria-label="选择模型连接"]')!.click(); await nextTick();
  expect(root.querySelector('#assistant-model-options')).toBe(modelPopover);
  const connections = root.querySelectorAll<HTMLButtonElement>('#assistant-model-options button[aria-pressed]');
  expect(Array.from(connections, button => button.querySelector('.assistant-menu-label')?.textContent)).toEqual(assistant.connections.map(connection => connection.name));
  expect(connections[1]!.querySelector('.connection-avatar')?.getAttribute('data-brand')).toBe('siliconcloud');
  connections[1]!.click();
  await vi.waitFor(() => expect(root.querySelector('.assistant-connection-option')).not.toBeNull());
  expect(assistant.connectionId).toBe(connection.id);
  expect(assistant.modelId).toBe('');
  expect(root.querySelector('.assistant-connection-option .assistant-menu-label')?.textContent).toBe('备用连接');
  expect(root.querySelector('.assistant-connection-option .connection-avatar')?.getAttribute('data-brand')).toBe('siliconcloud');
  expect(root.querySelector('[inert] #assistant-model-search')).not.toBeNull();
  root.querySelector<HTMLButtonElement>('[aria-label="搜索模型列表"]')!.click(); await nextTick();
  expect(root.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')!.value).toBe('');
  expect(root.querySelector('#assistant-model-options')).not.toBeNull();
});

it('searches all discovered models, preserves a custom selection and accepts manual IDs after discovery fails', async () => {
  const { assistant } = await mountEmptyConversation();
  await vi.waitFor(() => expect(assistant.modelsLoading).toBe(false));
  assistant.models = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];
  await assistant.selectModel('custom-model');
  root.querySelector<HTMLButtonElement>('[aria-label="选择助手模型"]')!.click(); await nextTick();
  expect(root.querySelector('[aria-label="使用模型 custom-model"]')!.getAttribute('aria-pressed')).toBe('true');
  expect(root.querySelectorAll('.assistant-model-option')).toHaveLength(6);
  expect(root.querySelector('[aria-label="查看全部模型"]')).toBeNull();
  expect(root.querySelector('[inert] #assistant-model-search')).not.toBeNull();
  const searchToggle = root.querySelector<HTMLButtonElement>('[aria-label="搜索模型列表"]')!;
  expect(searchToggle.getAttribute('aria-expanded')).toBe('false');
  searchToggle.click(); await nextTick();
  let search = root.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')!;
  expect(document.activeElement).toBe(search);
  expect(searchToggle.getAttribute('aria-expanded')).toBe('true');
  search.value = 'ECHO'; search.dispatchEvent(new Event('input')); await nextTick();
  expect(root.querySelectorAll('.assistant-model-option')).toHaveLength(1);
  searchToggle.click(); await nextTick();
  expect(root.querySelector('[inert] #assistant-model-search')).not.toBeNull();
  expect(root.querySelectorAll('.assistant-model-option')).toHaveLength(6);
  expect(document.activeElement).toBe(searchToggle);
  searchToggle.click(); await nextTick();
  search = root.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')!;
  expect(search.value).toBe('');
  search.value = 'ECHO'; search.dispatchEvent(new Event('input')); await nextTick();
  root.querySelector<HTMLButtonElement>('[aria-label="使用模型 echo"]')!.click();
  await vi.waitFor(() => expect(root.querySelector('#assistant-model-options')).toBeNull());
  expect(assistant.modelId).toBe('echo');
  assistant.models = []; assistant.modelsError = '模型列表不可用';
  root.querySelector<HTMLButtonElement>('[aria-label="选择助手模型"]')!.click(); await nextTick();
  root.querySelector<HTMLButtonElement>('[aria-label="手动指定对话模型"]')!.click(); await nextTick();
  const manual = root.querySelector<HTMLInputElement>('[aria-label="当前对话的模型 ID"]')!;
  manual.value = 'manual-model'; manual.dispatchEvent(new Event('input')); await nextTick();
  root.querySelector<HTMLFormElement>('.assistant-manual-model')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => expect(assistant.modelId).toBe('manual-model'));
  expect(assistant.session!.model).toBe('manual-model');
});

it('uses an inline reference picker to attach a document', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  root.querySelector<HTMLButtonElement>('[aria-label="添加内容"]')!.click(); await nextTick();
  const addMenuItems = [...root.querySelectorAll<HTMLButtonElement>('#assistant-add-options .assistant-menu-item')];
  expect(addMenuItems.map(item => item.textContent)).not.toContain('引用当前笔记');
  expect(root.querySelectorAll('#assistant-add-options .assistant-menu-divider')).toHaveLength(1);
  root.querySelector<HTMLButtonElement>('#assistant-add-options > button')!.click(); await nextTick(); await nextTick();
  expect(root.querySelector('#assistant-add-options')).toBeNull();
  expect(assistant.prompt).toBe('@');
  expect(root.querySelector('#assistant-mention-options')).not.toBeNull();
  const activeOption = [...root.querySelectorAll<HTMLButtonElement>('#assistant-mention-options .assistant-mention-option')]
    .find(el => el.title === workspace.active!.path)!;
  activeOption.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.files).toEqual([workspace.active!.id]);
  expect(root.querySelector('.assistant-transcript')).not.toBeNull();
  expect(root.querySelector('#assistant-mention-options')).toBeNull();
  // 引用写进正文：不再挂在输入框上方，而是以「图标 + 名称」内联在文字里。
  expect(root.querySelector('.assistant-context')).toBeNull();
  expect(assistant.prompt).toBe(`\u2002@${workspace.active!.path}\u2002`);
  expect(root.querySelector('.assistant-inline-reference')!.textContent).toContain(workspace.active!.path);
  // 删掉正文里的引用串，附加的文档随之移除。
  assistant.prompt = '';
  await nextTick();
  expect(assistant.files).toEqual([]);
});

function pasteIntoAssistant(files: File[] = [], items: Partial<DataTransferItem>[] = []) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files, items } });
  composerInput()!.dispatchEvent(event);
  return event;
}

it('pastes multiple files and image clipboard items inline without replacing the draft or intercepting plain text', async () => {
  const { assistant } = await mountEmptyConversation();
  assistant.prompt = '对照这些内容';
  await nextTick();
  composerEditorOf(composerInput())!.setSelectionRange(assistant.prompt.length, assistant.prompt.length);
  expect(pasteIntoAssistant([], [{ kind: 'string', type: 'text/plain' }]).defaultPrevented).toBe(false);
  const notes = new File(['笔记'], 'notes.md');
  const table = new File(['name,score'], 'scores.csv');
  const screenshot = new File(['image'], 'image.png', { type: 'image/png' });
  expect(pasteIntoAssistant([notes, table]).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(assistant.attachments.map(file => file.name)).toEqual(['notes.md', 'scores.csv']));
  expect(pasteIntoAssistant([], [{ kind: 'file', getAsFile: () => screenshot }]).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(assistant.attachments.map(file => file.name)).toEqual(['notes.md', 'scores.csv', 'image.png']));
  await nextTick();
  expect([...root.querySelectorAll('.assistant-attachment-chip span')].map(el => el.textContent)).toEqual(['notes.md', 'scores.csv', '图片 1']);
  expect(root.querySelector('.assistant-attachment-chip img.assistant-context-thumb')).not.toBeNull();
  expect(assistant.prompt).toBe('对照这些内容\u2002@notes.md\u2002\u2002@scores.csv\u2002\u2002@image.png\u2002');
  expect([...composerInput().querySelectorAll('.assistant-inline-reference-name')].map(el => el.textContent)).toEqual(['notes.md', 'scores.csv', '图片 1']);
  expect(composerInput().querySelector('img.assistant-inline-reference-thumb')).not.toBeNull();
  // 输入框内点击图片引用即可全屏展开大图，支持缩放与关闭。
  composerInput().querySelector<HTMLElement>('.assistant-inline-reference[data-has-preview="true"]')!.click();
  await nextTick();
  expect(document.querySelector('.assistant-image-lightbox')).not.toBeNull();
  expect(document.querySelector('.assistant-image-lightbox-zoom-value')?.textContent?.trim()).toBe('100%');
  document.querySelector<HTMLButtonElement>('[aria-label="放大"]')!.click();
  await nextTick();
  expect(document.querySelector('.assistant-image-lightbox-zoom-value')?.textContent?.trim()).toBe('125%');
  document.querySelector<HTMLButtonElement>('.assistant-image-lightbox-close')!.click();
  await nextTick();
  expect(document.querySelector('.assistant-image-lightbox')).toBeNull();
  // 删除行内附件引用会同步移除附件，按 Ctrl+Z 撤销会一并恢复。
  composerInput().dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', cancelable: true, bubbles: true }));
  await nextTick();
  expect(assistant.attachments.map(file => file.name)).toEqual(['notes.md', 'scores.csv']);
  composerInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true, bubbles: true }));
  await nextTick();
  expect(assistant.attachments.map(file => file.name)).toEqual(['notes.md', 'scores.csv', 'image.png']);
  // 同一张图片再次粘贴时只保留单个附件文件，正文里插入指向同一图片的索引；删掉其中一处不影响附件。
  const sameScreenshot = new File(['image'], 'image.png', { type: 'image/png' });
  expect(pasteIntoAssistant([sameScreenshot]).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(composerInput().querySelectorAll('.assistant-inline-reference-name')).toHaveLength(4));
  expect(assistant.attachments.map(file => file.name)).toEqual(['notes.md', 'scores.csv', 'image.png']);
  expect([...composerInput().querySelectorAll('.assistant-inline-reference-name')].map(el => el.textContent)).toEqual(['notes.md', 'scores.csv', '图片 1', '图片 1']);
  composerInput().dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', cancelable: true, bubbles: true }));
  await nextTick();
  expect(assistant.attachments.map(file => file.name)).toEqual(['notes.md', 'scores.csv', 'image.png']);
  // 粘贴不同内容的同名图片时才作为第二张图片，行内分别显示为「图片 1」「图片 2」。
  const screenshot2 = new File(['image-2'], 'image.png', { type: 'image/png' });
  expect(pasteIntoAssistant([screenshot2]).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(assistant.attachments.map(file => file.name)).toEqual(['notes.md', 'scores.csv', 'image.png', 'image (2).png']));
  await nextTick();
  expect([...composerInput().querySelectorAll('.assistant-inline-reference-name')].map(el => el.textContent)).toEqual(['notes.md', 'scores.csv', '图片 1', '图片 2']);
  expect(composerInput().querySelectorAll('img.assistant-inline-reference-thumb')).toHaveLength(2);
  expect(document.activeElement).toBe(composerInput());
  assistant.newSession();
  expect(assistant.attachments).toEqual([]);
});

it('detects clipboard text without relying on extensions and sends binary attachments with their bytes', async () => {
  const demo = demoAssistantTransport();
  const transport: AssistantTransport = { ...demo, request: vi.fn(demo.request), supportsMediaAttachments: () => true };
  const { assistant } = await mountEmptyConversation(undefined, transport);
  await assistant.selectModel('demo');
  const notes = new File(['附件正文'], 'Makefile');
  const batch = new File(['@echo off\r\necho fixture\r\n'], 'local-desktop.bat', { type: 'application/octet-stream' });
  const utf16 = new File([Uint8Array.of(0xff, 0xfe, 0x68, 0x00, 0x69, 0x00)], 'script.ps1');
  const document = new File([Uint8Array.of(0x50, 0x4b, 3, 4, 0)], 'guide.docx');
  const image = new File(['image'], 'image.png', { type: 'image/png' });
  const duplicateImage = new File(['image'], 'image.png', { type: 'image/png' });
  pasteIntoAssistant([notes, batch, utf16, document, image, duplicateImage]);
  await vi.waitFor(() => expect(assistant.attachments).toHaveLength(5));
  await nextTick();
  const send = root.querySelector<HTMLButtonElement>('.assistant-send')!;
  expect(send.disabled).toBe(false);
  send.click();
  await vi.waitFor(() => expect(assistant.session?.messages.at(-1)?.state).toBe('completed'));
  const request = vi.mocked(transport.request).mock.calls[0]![1];
  const user = request.messages.find(message => message.role === 'user')!;
  expect(user.content).toContain('附件正文');
  expect(user.content).toContain(JSON.stringify({ name: 'local-desktop.bat', content: '@echo off\r\necho fixture\r\n' }));
  expect(user.content).toContain(JSON.stringify({ name: 'script.ps1', content: 'hi' }));
  expect(user.attachments).toEqual([
    { name: 'guide.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: 'UEsDBAA=' },
    { name: 'image.png', mime: 'image/png', data: 'aW1hZ2U=' },
  ]);
  const [saved] = (await transport.loadSessions(assistant.session!.workspaceId))[0]!.messages;
  expect(saved.attachments).toEqual([
    { name: 'Makefile', kind: 'text' },
    { name: 'local-desktop.bat', kind: 'text' },
    { name: 'script.ps1', kind: 'text' },
    { name: 'guide.docx', kind: 'file' },
    { name: 'image.png', kind: 'image' },
  ]);
  expect(saved.content).toBe('@Makefile\u2002\u2002@local-desktop.bat\u2002\u2002@script.ps1\u2002\u2002@guide.docx\u2002\u2002@image.png\u2002\u2002@image.png');
  expect(assistant.attachments).toEqual([]);
  const userBubble = root.querySelector('.assistant-message-user')!;
  expect([...userBubble.querySelectorAll('.assistant-attachments .assistant-sent-file span')].map(el => el.textContent))
    .toEqual(['Makefile', 'local-desktop.bat', 'script.ps1', 'guide.docx', '图片 1']);
  expect(userBubble.querySelector('.assistant-attachments .assistant-sent-file img.assistant-sent-file-thumb')).not.toBeNull();
  expect([...userBubble.querySelectorAll('.assistant-message-text .assistant-inline-reference-name')].map(el => el.textContent))
    .toEqual(['Makefile', 'local-desktop.bat', 'script.ps1', 'guide.docx', '图片 1', '图片 1']);
  const sentImgRef = userBubble.querySelectorAll<HTMLElement>('.assistant-message-text .assistant-inline-reference')[4]!;
  expect(sentImgRef.querySelector('img.assistant-inline-reference-thumb')).not.toBeNull();
  sentImgRef.click();
  await nextTick();
  expect(globalThis.document.querySelector('.assistant-image-lightbox')).not.toBeNull();
  globalThis.document.querySelector<HTMLButtonElement>('.assistant-image-lightbox-close')!.click();
  await nextTick();
  expect(globalThis.document.querySelector('.assistant-image-lightbox')).toBeNull();
});

it.each([
  ['image.png', 'image/png', '图片 1'],
  ['project.zip', '', 'project.zip'],
])('can paste %s and keeps it in the draft when the selected connection cannot send it', async (name, type, label) => {
  const { assistant } = await mountEmptyConversation();
  await assistant.selectModel('demo');
  expect(pasteIntoAssistant([new File([Uint8Array.of(0, 0xff)], name, { type })]).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(assistant.attachments).toHaveLength(1));
  await nextTick();
  expect(root.querySelector('.assistant-attachment-chip span')?.textContent).toBe(label);
  expect(composerInput().querySelector('.assistant-inline-reference-name')?.textContent).toBe(label);
  await assistant.send();
  expect(assistant.error).toContain(`当前模型连接无法接收此附件：${name}`);
  expect(assistant.attachments).toHaveLength(1);
  expect(assistant.session?.messages).toEqual([]);
});

it('groups and searches recent sessions in the title menu while keeping the conversation visible', async () => {
  const { assistant } = await mountEmptyConversation();
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const older = new Date(today); older.setDate(older.getDate() - 7);
  assistant.sessions = [today, yesterday, older].map((date, index) => ({ ...assistant.session!, id: crypto.randomUUID(), title: ['今天的整理', '昨天的翻译', '上周的计划'][index]!, updatedAt: date.getTime(), messages: [] }));
  root.querySelector<HTMLButtonElement>('[aria-label="打开助手会话记录"]')!.click(); await nextTick();
  expect([...root.querySelectorAll('.assistant-history-group h3')].map(element => element.textContent)).toEqual(['今天', '昨天', '更早']);
  expect(root.querySelector('.assistant-transcript')).not.toBeNull();
  root.querySelector<HTMLButtonElement>('[aria-label="搜索会话记录"]')!.click(); await nextTick();
  const search = root.querySelector<HTMLInputElement>('[aria-label="搜索助手会话"]')!;
  search.value = '翻译'; search.dispatchEvent(new Event('input')); await nextTick();
  expect(root.querySelectorAll('.assistant-session-option')).toHaveLength(1);
  root.querySelector<HTMLButtonElement>('.assistant-session-option')!.click(); await nextTick();
  expect(assistant.session!.title).toBe('昨天的翻译');
  expect(root.querySelector('#assistant-history-options')).toBeNull();
});

it('adds dragged sources once and rejects cross-workspace references', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  const targets = workspace.referenceTargets.filter(target => target.type === 'document').slice(0, 2);
  assistant.files = [];
  const drop = (workspaceId: string) => {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: {
      types: ['application/x-tano-entry-references'],
      getData: () => JSON.stringify({ workspace: workspaceId, ids: targets.map(target => target.id) }),
    } });
    root.querySelector('.assistant-panel')!.dispatchEvent(event);
  };
  drop('foreign'); expect(assistant.files).toEqual([]);
  drop(workspace.workspace!.id); drop(workspace.workspace!.id);
  expect(assistant.files).toEqual(targets.map(target => target.id));
});

it('renders dragged workspace non-markdown files as @path inline references and attaches only images, PDFs, and Office docs', async () => {
  const readAttachment = vi.fn(async (_wsId: string, path: string) => {
    if (path.endsWith('.png')) return Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (path.endsWith('.pdf')) return new TextEncoder().encode('%PDF-1.4');
    return Uint8Array.from([0x50, 0x4b, 3, 4, 0]);
  });
  const demo = demoAssistantTransport();
  const transport: AssistantTransport = { ...demo, request: vi.fn(demo.request), supportsMediaAttachments: () => true };
  const { workspace, assistant } = await mountEmptyConversation(undefined, transport, {
    readAttachment,
    imageUrl: () => null,
    importAttachment: vi.fn(),
    exportAttachment: vi.fn(),
  });
  await assistant.selectModel('demo');
  workspace.workspace!.files.push(
    { id: 'a00001', path: 'assets/diagram.png', name: 'diagram.png', kind: 'file', size: 8, modified: 0 },
    { id: 'a00002', path: 'docs/spec.pdf', name: 'spec.pdf', kind: 'file', size: 8, modified: 0 },
    { id: 'a00003', path: 'src/app.ts', name: 'app.ts', kind: 'file', size: 8, modified: 0 },
    { id: 'a00004', path: 'media/demo.mp4', name: 'demo.mp4', kind: 'file', size: 8, modified: 0 },
  );
  await nextTick();
  const dropIds = (ids: string[]) => {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        types: ['application/x-tano-entry-references'],
        getData: () => JSON.stringify({ workspace: workspace.workspace!.id, ids }),
      },
    });
    root.querySelector('.assistant-panel')!.dispatchEvent(event);
  };
  dropIds(['a00001', 'a00002', 'a00003', 'a00004']);
  await vi.waitFor(() => expect(assistant.attachments.map(item => item.workspacePath)).toEqual(['assets/diagram.png', 'docs/spec.pdf']));
  await nextTick();
  // 全部工作区文件统一渲染为 @相对路径 内联芯片，不再出现 [[object://asset/...]]。
  expect(assistant.prompt).not.toContain('object://');
  expect(assistant.prompt).toBe('\u2002@assets/diagram.png\u2002\u2002@docs/spec.pdf\u2002\u2002@src/app.ts\u2002\u2002@media/demo.mp4\u2002');
  expect([...composerInput().querySelectorAll('.assistant-inline-reference-name')].map(el => el.textContent))
    .toEqual(['assets/diagram.png', 'docs/spec.pdf', 'src/app.ts', 'media/demo.mp4']);
  // 工作区图片保留内联缩略图与附件行缩略图；代码与视频不挂进附件行，也不弹旧提示。
  expect(composerInput().querySelectorAll('img.assistant-inline-reference-thumb')).toHaveLength(1);
  expect([...root.querySelectorAll('.assistant-attachment-chip span')].map(el => el.textContent))
    .toEqual(['assets/diagram.png', 'docs/spec.pdf']);
  expect(root.querySelectorAll('.assistant-attachment-chip img.assistant-context-thumb')).toHaveLength(1);
  expect(root.querySelector('.assistant-notice')).toBeNull();
  // 从附件行点移除按钮会同步删掉正文内联引用，按 Ctrl+Z 撤销会一起恢复。
  root.querySelector<HTMLButtonElement>('[aria-label="移除附件：docs/spec.pdf"]')!.click();
  await nextTick();
  expect(assistant.attachments.map(item => item.workspacePath)).toEqual(['assets/diagram.png']);
  expect(assistant.prompt).not.toContain('@docs/spec.pdf');
  keyInComposer('z', { ctrlKey: true });
  await nextTick();
  expect(assistant.attachments.map(item => item.workspacePath)).toEqual(['assets/diagram.png', 'docs/spec.pdf']);
  expect(assistant.prompt).toContain('@docs/spec.pdf');
  // 发送后气泡顶部附件行与气泡内联芯片都按相对路径展示。
  root.querySelector<HTMLButtonElement>('.assistant-send')!.click();
  await vi.waitFor(() => expect(assistant.session?.messages.at(-1)?.state).toBe('completed'));
  await nextTick();
  const userBubble = root.querySelector('.assistant-message-user')!;
  expect([...userBubble.querySelectorAll('.assistant-attachments .assistant-sent-file span')].map(el => el.textContent))
    .toEqual(['assets/diagram.png', 'docs/spec.pdf']);
  expect(userBubble.querySelectorAll('.assistant-attachments img.assistant-sent-file-thumb')).toHaveLength(1);
  expect([...userBubble.querySelectorAll('.assistant-message-text .assistant-inline-reference-name')].map(el => el.textContent))
    .toEqual(['assets/diagram.png', 'docs/spec.pdf', 'src/app.ts', 'media/demo.mp4']);
});

it('attaches workspace images/PDFs when selected via @ autocomplete and degrades gracefully on read error', async () => {
  const readAttachment = vi.fn(async (_wsId: string, path: string) => {
    if (path.endsWith('broken.pdf')) throw new Error('disk error');
    return Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  });
  const { workspace, assistant } = await mountEmptyConversation(undefined, undefined, {
    readAttachment,
    imageUrl: () => null,
    importAttachment: vi.fn(),
    exportAttachment: vi.fn(),
  });
  workspace.workspace!.files.push(
    { id: 'a00005', path: 'images/cover.png', name: 'cover.png', kind: 'file', size: 8, modified: 0 },
    { id: 'a00006', path: 'docs/broken.pdf', name: 'broken.pdf', kind: 'file', size: 8, modified: 0 },
    { id: 'a00007', path: 'src/util.ts', name: 'util.ts', kind: 'file', size: 8, modified: 0 },
  );
  await nextTick();
  composerInput().focus();
  typeInComposer('@cover');
  await nextTick();
  const coverOption = [...root.querySelectorAll<HTMLButtonElement>('#assistant-mention-options .assistant-mention-option')]
    .find(option => option.title === 'images/cover.png')!;
  coverOption.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(assistant.attachments.map(item => item.workspacePath)).toEqual(['images/cover.png']));
  await nextTick();
  expect(composerInput().querySelector('img.assistant-inline-reference-thumb')).not.toBeNull();
  expect(root.querySelector('.assistant-attachment-chip span')?.textContent).toBe('images/cover.png');
  // @ 选中无法读取的 PDF 时，仍保留 @相对路径 芯片并在底部提示。
  typeInComposer('@broken');
  await nextTick();
  const brokenOption = [...root.querySelectorAll<HTMLButtonElement>('#assistant-mention-options .assistant-mention-option')]
    .find(option => option.title === 'docs/broken.pdf')!;
  brokenOption.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(root.querySelector('.assistant-notice')?.textContent).toContain('docs/broken.pdf'));
  expect(assistant.prompt).toContain('@docs/broken.pdf');
  expect(assistant.attachments.map(item => item.workspacePath)).toEqual(['images/cover.png']);
  // @ 选中代码文件只插入 @相对路径，不挂附件。
  typeInComposer('@util');
  await nextTick();
  const codeOption = [...root.querySelectorAll<HTMLButtonElement>('#assistant-mention-options .assistant-mention-option')]
    .find(option => option.title === 'src/util.ts')!;
  codeOption.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toContain('@src/util.ts');
  expect(assistant.attachments.map(item => item.workspacePath)).toEqual(['images/cover.png']);
});

it('inserts dragged desktop files and images inline into the composer', async () => {
  const { assistant } = await mountEmptyConversation();
  assistant.prompt = '请分析';
  await nextTick();
  composerEditorOf(composerInput())!.setSelectionRange(assistant.prompt.length, assistant.prompt.length);
  const panel = root.querySelector('.assistant-panel')!;
  const script = new File(['echo hello'], 'start-antigravity-proxy.bat');
  const screenshot = new File(['png-bytes'], 'image.png', { type: 'image/png' });
  const dragOver = new Event('dragover', { bubbles: true, cancelable: true });
  Object.defineProperty(dragOver, 'dataTransfer', { value: { types: ['Files'], files: [script, screenshot], dropEffect: 'none' } });
  panel.dispatchEvent(dragOver);
  await nextTick();
  expect(dragOver.defaultPrevented).toBe(true);
  expect(root.querySelector('.assistant-composer')?.classList.contains('is-drop-target')).toBe(true);
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', {
    value: {
      types: ['Files'],
      files: [script, screenshot],
      items: [
        { kind: 'file', getAsFile: () => script, webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', getAsFile: () => screenshot, webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', getAsFile: () => new File([], 'folder'), webkitGetAsEntry: () => ({ isDirectory: true }) },
      ],
    },
  });
  panel.dispatchEvent(drop);
  expect(drop.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(assistant.attachments.map(item => item.name)).toEqual(['start-antigravity-proxy.bat', 'image.png']));
  await nextTick();
  expect(root.querySelector('.assistant-composer')?.classList.contains('is-drop-target')).toBe(false);
  expect(assistant.prompt).toBe('请分析\u2002@start-antigravity-proxy.bat\u2002\u2002@image.png\u2002');
  expect([...composerInput().querySelectorAll('.assistant-inline-reference-name')].map(el => el.textContent))
    .toEqual(['start-antigravity-proxy.bat', '图片 1']);
});

it('opens keyboard-navigable @ context autocomplete, inserts mention, and mounts context chip', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  const { parsePluginManifest } = await import('@tano.page/protocol');
  const manifest = parsePluginManifest({
    manifestVersion: 2,
    apiVersion: 1,
    id: 'kanban-board',
    name: '项目看板',
    version: '1.0.0',
    description: '看板插件',
    objectTypes: [],
    relationTypes: [],
    permissions: ['documents.read'],
    networkOrigins: [],
    nativeCommands: [],
    commands: [],
    views: [],
    assistantTools: [
      {
        name: 'create_card',
        label: '新建卡片',
        description: '创建看板卡片',
        effect: 'write',
        parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
      },
    ],
    assistantContextProviders: [
      { id: 'board', label: '进行中看板', description: '当前迭代卡片摘要' },
      { id: 'backlog', label: '待办池', description: '待排期任务列表' },
    ],
  });
  workspace.installedPlugins = [
    {
      manifest,
      enabled: true,
      authorized: true,
      scope: 'user',
      personalCodePolicy: 'read-only',
    },
  ];
  workspace.pluginRuntime = [
    { id: 'kanban-board', instanceId: 'i1', name: '项目看板', status: 'running', message: '', commands: [], views: [] },
  ];
  workspace.personalCodePluginPolicy = 'read-only';
  await nextTick();

  // The composer stays minimal: no capability pill; plugin contexts are reached through @.
  expect(root.querySelector('.assistant-compose-capabilities')).toBeNull();

  // Typing "@" in composer opens mention listbox and supports ArrowDown + Enter without sending
  const box = composerInput();
  assistant.prompt = '结合 ';
  await nextTick();
  typeInComposer('@');
  await nextTick();
  expect(root.querySelector('#assistant-mention-options')).not.toBeNull();
  const options = root.querySelectorAll('.assistant-mention-option');
  expect(options.length).toBeGreaterThanOrEqual(2);
  expect(options[0]!.textContent).toContain('@board');
  expect(options[1]!.textContent).toContain('@backlog');

  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  await nextTick();
  expect(root.querySelectorAll('.assistant-mention-option')[1]!.getAttribute('aria-selected')).toBe('true');

  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toBe('结合\u2002@backlog\u2002');
  expect(assistant.pluginContextKeys).toEqual(['kanban-board:backlog']);
  expect(assistant.session!.messages).toHaveLength(0);
  expect(root.querySelector('#assistant-mention-options')).toBeNull();
});

it('supports @ workspace file mentions, / slash commands, and $ skill triggers in the composer', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  const activeFile = workspace.active!;
  assistant.availableSkills = [
    { name: 'release-check', description: '检查发布前清单', source: 'workspace', sourceLabel: '.tano/skills' },
  ];
  await nextTick();

  const box = composerInput();

  // 1. "@" triggers workspace file mention and attaches the Markdown doc to assistant.files
  assistant.prompt = '参考 ';
  await nextTick();
  typeInComposer('@');
  await nextTick();
  expect(root.querySelector('#assistant-mention-options')).not.toBeNull();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toContain(`\u2002@${activeFile.path}\u2002`);
  expect(assistant.files).toContain(activeFile.id);

  // 2. "/" triggers slash command menu, fills /clear into the composer, and executes it on submit without sending to model
  assistant.prompt = '/cl';
  await nextTick();
  typeInComposer('e');
  await nextTick();
  expect(root.querySelector('#assistant-slash-options')).not.toBeNull();
  expect(root.querySelector('#assistant-slash-options')!.textContent).toContain('clear');
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toBe('/clear ');
  expect(root.querySelector('#assistant-slash-options')).toBeNull();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toBe('');
  expect(assistant.files).toEqual([]);
  expect(root.querySelector('.assistant-notice')?.textContent).toContain('已清空草稿与已选上下文');

  // 3. "$" triggers Agent Skill menu and inserts $release-check
  assistant.prompt = '请用 $re';
  await nextTick();
  typeInComposer('l');
  await nextTick();
  expect(root.querySelector('#assistant-skill-options')).not.toBeNull();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toBe('请用 $release-check ');
  expect(root.querySelector('#assistant-skill-options')).toBeNull();
});

it('supports Codex-style message queueing, editing via ArrowUp, pausing on stop, and steering via Ctrl+Enter', async () => {
  const gates: Array<() => void> = [];
  const seenPrompts: string[] = [];
  const customTransport: AssistantTransport = {
    ...demoAssistantTransport(),
    request: vi.fn(async (_id, request, signal, chunk) => {
      const lastUser = [...request.messages].reverse().find(m => m.role === 'user');
      seenPrompts.push(typeof lastUser?.content === 'string' ? lastUser.content.split('\n\n')[0]! : '');
      await new Promise<void>((resolve, reject) => {
        gates.push(resolve);
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      });
      chunk(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
    }),
  };
  const { assistant } = await mountEmptyConversation(undefined, customTransport);
  await assistant.selectModel(assistant.models[0] ?? 'demo');

  const box = composerInput();
  assistant.prompt = '第一条问题';
  await nextTick();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(gates).toHaveLength(1));
  expect(assistant.busy).toBe(true);
  expect(root.querySelector('.assistant-stop')).not.toBeNull();
  expect(root.querySelector('.assistant-send')).toBeNull();

  // Typing while busy replaces the stop button with a single circular queue submit button and Enter enqueues the follow-up
  assistant.prompt = '第二条排队';
  await nextTick();
  const queueSubmit = root.querySelector('.assistant-queue-submit');
  expect(queueSubmit).not.toBeNull();
  expect(queueSubmit?.classList.contains('primary-button')).toBe(false);
  expect(root.querySelector('.assistant-stop')).toBeNull();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toBe('');
  expect(root.querySelector('.assistant-stop')).not.toBeNull();
  expect(root.querySelector('.assistant-queue-submit')).toBeNull();
  expect(root.querySelector('.assistant-queue-tray')?.textContent).toContain('第二条排队');
  expect(root.querySelector('.assistant-queue-tray')?.textContent).not.toContain('清空');

  // Queue tray can be collapsed and expanded via icon-only button without clearing queued messages
  const toggleBtn = root.querySelector<HTMLButtonElement>('.assistant-queue-toggle')!;
  const queueBody = root.querySelector<HTMLElement>('.assistant-queue-body')!;
  expect(toggleBtn.textContent?.trim()).toBe('');
  expect(toggleBtn.getAttribute('aria-label')).toBe('收起');
  expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
  expect(queueBody.classList.contains('is-collapsed')).toBe(false);
  expect(queueBody.getAttribute('aria-hidden')).toBe('false');
  toggleBtn.click();
  await nextTick();
  expect(queueBody.classList.contains('is-collapsed')).toBe(true);
  expect(queueBody.getAttribute('aria-hidden')).toBe('true');
  expect(toggleBtn.textContent?.trim()).toBe('');
  expect(toggleBtn.getAttribute('aria-label')).toBe('展开');
  expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
  expect(assistant.queuedMessages).toHaveLength(1);
  toggleBtn.click();
  await nextTick();
  expect(queueBody.classList.contains('is-collapsed')).toBe(false);
  expect(queueBody.getAttribute('aria-hidden')).toBe('false');
  expect(toggleBtn.getAttribute('aria-label')).toBe('收起');
  expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');

  // Pressing ArrowUp on empty composer pulls the last queued message back for editing
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toBe('第二条排队');
  expect(root.querySelector('.assistant-queue-tray')).toBeNull();

  // Re-queue and test Ctrl+Enter steering from composer
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  assistant.prompt = '立即插队';
  await nextTick();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(gates).toHaveLength(2));
  expect(seenPrompts).toEqual(['第一条问题', '立即插队']);

  // Clicking stop pauses remaining queued message and reveals resume button
  root.querySelector<HTMLButtonElement>('.assistant-stop')!.click();
  await vi.waitFor(() => expect(assistant.busy).toBe(false));
  await nextTick();
  expect(root.querySelector('.assistant-queue-paused')).not.toBeNull();
  expect(root.querySelector('.assistant-queue-resume')).not.toBeNull();
  expect(assistant.queuedMessages.map(item => item.prompt)).toEqual(['第二条排队']);
});

it('hides queue item index numbers and supports dragging the handle to reorder queued messages', async () => {
  const gates: Array<() => void> = [];
  const customTransport: AssistantTransport = {
    ...demoAssistantTransport(),
    request: vi.fn(async (_id, _request, signal, chunk) => {
      await new Promise<void>((resolve, reject) => {
        gates.push(resolve);
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      });
      chunk(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
    }),
  };
  const { assistant } = await mountEmptyConversation(undefined, customTransport);
  await assistant.selectModel(assistant.models[0] ?? 'demo');

  assistant.prompt = '运行中消息';
  void assistant.send();
  await vi.waitFor(() => expect(gates).toHaveLength(1));

  for (const text of ['排队 A', '排队 B', '排队 C']) {
    assistant.prompt = text;
    expect(assistant.enqueue()).toBe(true);
  }
  await nextTick();

  // No ordinal index badges are rendered inside queue items
  expect(root.querySelector('.assistant-queue-index')).toBeNull();
  const rows = () => [...root.querySelectorAll<HTMLLIElement>('.assistant-queue-item')];
  expect(rows()).toHaveLength(3);
  expect(rows().map(row => row.querySelector('.assistant-queue-text')?.textContent)).toEqual(['排队 A', '排队 B', '排队 C']);

  const mockRowRects = () => {
    const list = root.querySelector<HTMLElement>('.assistant-queue-list')!;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({
      top: 100, bottom: 200, left: 0, right: 320, width: 320, height: 100, x: 0, y: 100, toJSON: () => ({}),
    });
    rows().forEach((row, index) => {
      const top = 104 + index * 30;
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
        top, bottom: top + 28, left: 6, right: 314, width: 308, height: 28, x: 6, y: top, toJSON: () => ({}),
      });
    });
  };
  mockRowRects();

  // Drag first item ("排队 A") below the last item ("排队 C") via its hover drag handle
  const firstHandle = rows()[0]!.querySelector<HTMLButtonElement>('.assistant-queue-drag')!;
  expect(firstHandle.getAttribute('aria-label')).toBe('拖动调整顺序');
  expect(firstHandle.classList.contains('icon-button')).toBe(false);
  firstHandle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientY: 118 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientY: 190 }));
  await nextTick();
  expect(rows()[0]!.classList.contains('is-dragging')).toBe(true);
  expect(rows()[0]!.style.transform).toBe('translate3d(0, 60px, 0)');
  expect(rows()[1]!.style.transform).toBe('translate3d(0, -30px, 0)');
  expect(rows()[2]!.style.transform).toBe('translate3d(0, -30px, 0)');

  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientY: 190 }));
  await nextTick();
  expect(assistant.queuedMessages.map(item => item.prompt)).toEqual(['排队 B', '排队 C', '排队 A']);
  expect(rows().every(row => row.style.transform === '')).toBe(true);

  // Pressing Escape cancels an in-progress drag without changing order
  mockRowRects();
  const thirdHandle = rows()[2]!.querySelector<HTMLButtonElement>('.assistant-queue-drag')!;
  thirdHandle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientY: 178 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientY: 106 }));
  await nextTick();
  expect(rows()[0]!.style.transform).toBe('translate3d(0, 30px, 0)');
  expect(rows()[1]!.style.transform).toBe('translate3d(0, 30px, 0)');
  expect(rows()[2]!.style.transform).toBe('translate3d(0, -60px, 0)');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientY: 106 }));
  await nextTick();
  expect(assistant.queuedMessages.map(item => item.prompt)).toEqual(['排队 B', '排队 C', '排队 A']);
  expect(rows().every(row => row.style.transform === '')).toBe(true);

  // Keyboard ArrowUp on the drag handle also moves the item up
  rows()[2]!.querySelector<HTMLButtonElement>('.assistant-queue-drag')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.queuedMessages.map(item => item.prompt)).toEqual(['排队 B', '排队 A', '排队 C']);
});

it('keeps composer focus without placeholder swap when clicking new session', async () => {
  await mountEmptyConversation();
  const box = composerInput();
  const newSessionButton = root.querySelector<HTMLButtonElement>('button[aria-label="新建助手会话"]')!;

  box.focus();
  await nextTick();
  expect(box.getAttribute('aria-placeholder')).toBe('输入 @ 引用、/ 命令、$ 技能');

  const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  newSessionButton.dispatchEvent(mousedown);
  expect(mousedown.defaultPrevented).toBe(true);

  newSessionButton.click();
  await nextTick();
  expect(box.getAttribute('aria-placeholder')).toBe('输入 @ 引用、/ 命令、$ 技能');
});

it('supports Ctrl+Z and Ctrl+Y/Ctrl+Shift+Z across inline reference edits', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  const activeFile = workspace.active!;
  composerInput().focus();

  // Insert an inline file reference via @ mention completion
  typeInComposer('@');
  await nextTick();
  root.querySelector<HTMLButtonElement>('#assistant-mention-item-0')!
    .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await nextTick();
  const token = `\u2002@${activeFile.path}\u2002`;
  expect(assistant.prompt).toBe(token);
  expect(assistant.files).toContain(activeFile.id);
  expect(composerInput().querySelectorAll('.assistant-inline-reference')).toHaveLength(1);

  // Backspace right after the reference removes it as one unit (with its separators).
  composerEditor().setSelectionRange(token.length, token.length);
  expect(editComposer('deleteContentBackward').defaultPrevented).toBe(true);
  await nextTick();
  expect(assistant.prompt).toBe('');
  expect(assistant.files).not.toContain(activeFile.id);
  expect(composerInput().querySelector('.assistant-inline-reference')).toBeNull();

  // Ctrl+Z restores the reference and re-attaches the document
  const undo = keyInComposer('z', { ctrlKey: true });
  await nextTick();
  expect(undo.defaultPrevented).toBe(true);
  expect(assistant.prompt).toBe(token);
  expect(assistant.files).toContain(activeFile.id);
  expect(composerInput().querySelectorAll('.assistant-inline-reference')).toHaveLength(1);

  // Ctrl+Y redoes the deletion
  const redo = keyInComposer('y', { ctrlKey: true });
  await nextTick();
  expect(redo.defaultPrevented).toBe(true);
  expect(assistant.prompt).toBe('');
  expect(assistant.files).not.toContain(activeFile.id);

  // Ctrl+Z twice walks back through mention completion to '@' and then Ctrl+Shift+Z redoes
  keyInComposer('z', { ctrlKey: true });
  await nextTick();
  expect(assistant.prompt).toBe(token);
  keyInComposer('z', { ctrlKey: true });
  await nextTick();
  expect(assistant.prompt).toBe('@');
  keyInComposer('Z', { ctrlKey: true, shiftKey: true });
  await nextTick();
  expect(assistant.prompt).toBe(token);
  // The browser's own undo (Edit menu / context menu) goes through the same stack.
  expect(editComposer('historyUndo').defaultPrevented).toBe(true);
  await nextTick();
  expect(assistant.prompt).toBe('@');
});

it('undoes a continuous typing run like 1111111111111111 in a single Ctrl+Z', async () => {
  const { assistant } = await mountEmptyConversation();
  composerInput().focus();

  typeInComposer('1111111111111111');
  await nextTick();
  expect(assistant.prompt).toBe('1111111111111111');
  expect(composerEditor().value).toBe('1111111111111111');

  keyInComposer('z', { ctrlKey: true });
  await nextTick();
  expect(assistant.prompt).toBe('');

  keyInComposer('y', { ctrlKey: true });
  await nextTick();
  expect(assistant.prompt).toBe('1111111111111111');
});

it('keeps separate undo steps for typing, a new line and typing after moving the caret', async () => {
  const { assistant } = await mountEmptyConversation();
  composerInput().focus();
  typeInComposer('abc');
  editComposer('insertLineBreak');
  typeInComposer('de');
  composerEditor().setSelectionRange(1, 1);
  typeInComposer('X');
  await nextTick();
  expect(assistant.prompt).toBe('aXbc\nde');
  const steps: string[] = [];
  for (let index = 0; index < 4; index++) {
    keyInComposer('z', { ctrlKey: true });
    await nextTick();
    steps.push(assistant.prompt);
  }
  expect(steps).toEqual(['abc\nde', 'abc\n', 'abc', '']);
});

it('pastes plain text into the composer and keeps a typed reference as one undo step', async () => {
  const { workspace, assistant } = await mountEmptyConversation();
  composerInput().focus();
  typeInComposer('看');
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { files: [], items: [], getData: (type: string) => type === 'text/plain' ? ` @${workspace.active!.path} 写摘要` : '' } });
  composerInput().dispatchEvent(paste);
  await nextTick(); await nextTick();
  expect(paste.defaultPrevented).toBe(true);
  // 粘贴进来的引用自动补上分隔字符并渲染成引用元素；补字符与粘贴算同一步撤销。
  expect(assistant.prompt).toBe(`看\u2002@${workspace.active!.path}\u2002写摘要`);
  expect(composerInput().querySelectorAll('.assistant-inline-reference')).toHaveLength(1);
  keyInComposer('z', { ctrlKey: true });
  await nextTick();
  expect(assistant.prompt).toBe('看');
});

it('shows a draggable resize handle only in desktop sidebar mode and resizes the assistant sidebar', async () => {
  const { assistant } = await mountEmptyConversation();
  const panel = root.querySelector<HTMLElement>('.assistant-panel-sidebar')!;
  const handle = panel.querySelector<HTMLElement>('.assistant-sidebar-resize-handle')!;
  expect(handle).not.toBeNull();
  expect(handle.getAttribute('role')).toBe('separator');
  expect(handle.getAttribute('aria-label')).toBe('调整助手侧栏宽度');

  root.getBoundingClientRect = () => new DOMRect(0, 0, 1280, 800);
  panel.getBoundingClientRect = () => new DOMRect(880, 0, 400, 800);

  const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 880, button: 0 });
  Object.defineProperty(down, 'pointerId', { value: 7 });
  handle.dispatchEvent(down);
  await nextTick();
  expect(panel.classList.contains('assistant-panel-resizing')).toBe(true);

  const move = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 780 });
  Object.defineProperty(move, 'pointerId', { value: 7 });
  window.dispatchEvent(move);
  await nextTick();
  expect(panel.style.getPropertyValue('--assistant-sidebar-width')).toBe('500px');

  const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 780 });
  Object.defineProperty(up, 'pointerId', { value: 7 });
  window.dispatchEvent(up);
  await nextTick();
  expect(panel.classList.contains('assistant-panel-resizing')).toBe(false);
  expect(localStorage.getItem('tano.preference.assistantSidebarWidth')).toBe('500');

  // Floating and fullscreen modes do not render the sidebar resize handle or apply the sidebar width.
  assistant.setDisplayMode('floating');
  await nextTick();
  expect(document.querySelector('.assistant-sidebar-resize-handle')).toBeNull();
  expect(panel.style.getPropertyValue('--assistant-sidebar-width')).toBe('');

  assistant.setDisplayMode('sidebar');
  await nextTick();
  expect(panel.querySelector('.assistant-sidebar-resize-handle')).not.toBeNull();
  expect(panel.style.getPropertyValue('--assistant-sidebar-width')).toBe('500px');
});

it('exposes all slash commands while busy, runs /btw immediately, and queues other commands for execution after the turn', async () => {
  const gates: Array<() => void> = [];
  const seenPrompts: string[] = [];
  const customTransport: AssistantTransport = {
    ...demoAssistantTransport(),
    request: vi.fn(async (_id, request, signal, chunk) => {
      const lastUser = [...request.messages].reverse().find(m => m.role === 'user');
      seenPrompts.push(typeof lastUser?.content === 'string' ? lastUser.content.split('\n\n')[0]! : '');
      await new Promise<void>((resolve, reject) => {
        gates.push(resolve);
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      });
      chunk(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
    }),
  };
  const { assistant } = await mountEmptyConversation(undefined, customTransport);
  await assistant.selectModel(assistant.models[0] ?? 'demo');

  const box = composerInput();
  assistant.prompt = '主任务';
  await nextTick();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(gates).toHaveLength(1));
  expect(assistant.busy).toBe(true);

  // 1. "+" -> "命令" inserts "/" and directly opens the slash command panel with all commands while busy (not just btw)
  root.querySelector<HTMLButtonElement>('button[aria-label="添加内容"]')!.click();
  await nextTick();
  const cmdMenuTrigger = [...document.querySelectorAll<HTMLButtonElement>('#assistant-add-options .assistant-menu-item')]
    .find(el => el.textContent?.includes('命令'))!;
  cmdMenuTrigger.click();
  await nextTick();
  await nextTick();
  expect(document.querySelector('#assistant-add-options')).toBeNull();
  expect(assistant.prompt).toBe('/');
  const slashMenuFromAdd = document.querySelector('#assistant-slash-options')!;
  expect(slashMenuFromAdd).not.toBeNull();
  expect(slashMenuFromAdd.closest('.assistant-composer')).not.toBeNull();
  expect(slashMenuFromAdd.textContent).toContain('btw');
  expect(slashMenuFromAdd.textContent).toContain('plan');
  expect(slashMenuFromAdd.textContent).toContain('compact');
  expect(slashMenuFromAdd.textContent).toContain('new');

  // Selecting a no-arg command like /new from the slash panel fills it into the composer without immediately sending; Enter queues it
  const newCmdBtn = [...slashMenuFromAdd.querySelectorAll<HTMLButtonElement>('.assistant-mention-option')]
    .find(el => el.querySelector('strong')?.textContent?.trim() === 'new')!;
  const initialSessionId = assistant.session!.id;
  newCmdBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.session!.id).toBe(initialSessionId);
  expect(assistant.prompt).toBe('/new ');
  expect(assistant.queuedMessages).toHaveLength(0);
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.queuedMessages.map(item => item.prompt.trim())).toEqual(['/new']);

  // 2. Typing "/" while busy also opens the same slash panel anchored to the composer
  typeInComposer('/');
  await nextTick();
  const slashMenu = document.querySelector('#assistant-slash-options')!;
  expect(slashMenu).not.toBeNull();
  expect(slashMenu.closest('.assistant-composer')).not.toBeNull();
  expect(slashMenu.textContent).toContain('btw');
  expect(slashMenu.textContent).toContain('plan');
  expect(slashMenu.textContent).toContain('compact');

  // 3. Submitting /btw while busy executes immediately without entering the send queue
  typeInComposer('btw 什么是 CRDT');
  await nextTick();
  expect(document.querySelector('#assistant-slash-options')).toBeNull();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(gates).toHaveLength(2));
  expect(assistant.btw?.question).toBe('什么是 CRDT');
  expect(assistant.queuedMessages.map(item => item.prompt.trim())).toEqual(['/new']);
  gates[1]!();
  await vi.waitFor(() => expect(assistant.btw?.state).toBe('completed'));

  // 4. Submitting a workflow command like /plan while busy enters the send queue
  typeInComposer('/plan 梳理下一步');
  await nextTick();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.queuedMessages.map(item => item.prompt.trim())).toEqual(['/new', '/plan 梳理下一步']);

  // 5. Finishing the active turn runs queued /new (creates new session) then drains /plan into the new session
  gates[0]!();
  await vi.waitFor(() => expect(gates).toHaveLength(3));
  expect(assistant.session!.id).not.toBe(initialSessionId);
  expect(seenPrompts).toContain('/plan 梳理下一步');
  expect(seenPrompts).not.toContain('/new');
  gates[2]!();
  await vi.waitFor(() => expect(assistant.busy).toBe(false));
  expect(assistant.queuedMessages).toHaveLength(0);
});

it('supports inline /btw, /compact, /new, /fork, and /memory in the inline slash menu and execution', async () => {
  const seenPrompts: string[] = [];
  const customTransport: AssistantTransport = {
    ...demoAssistantTransport(),
    request: vi.fn(async (_id, request, _signal, chunk) => {
      const lastUser = [...request.messages].reverse().find(m => m.role === 'user');
      seenPrompts.push(typeof lastUser?.content === 'string' ? lastUser.content.split('\n\n')[0]! : '');
      chunk(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
    }),
  };
  const { assistant } = await mountEmptyConversation(undefined, customTransport);
  await assistant.selectModel(assistant.models[0] ?? 'demo');

  const box = composerInput();
  // Inline "/" after text lists all inline-capable commands (not just the 4 workflow commands)
  typeInComposer('帮我写周报 /');
  await nextTick();
  const inlineMenu = document.querySelector('#assistant-slash-options')!;
  expect(inlineMenu).not.toBeNull();
  for (const name of ['btw', 'plan', 'goal', 'grill-me', 'learn', 'compact', 'new', 'fork', 'memory']) {
    expect(inlineMenu.textContent).toContain(name);
  }
  expect(inlineMenu.textContent).not.toContain('clear');
  expect(inlineMenu.textContent).not.toContain('model');

  // Submitting "帮我写周报 /new" creates a new session and sends "帮我写周报" into it
  const initialSessionId = assistant.session!.id;
  typeInComposer('new ');
  await nextTick();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(seenPrompts).toEqual(['帮我写周报']));
  await vi.waitFor(() => expect(assistant.busy).toBe(false));
  expect(assistant.session!.id).not.toBe(initialSessionId);

  // Typing "CRDT 是什么 /btw": first Enter completes the slash suggestion, second Enter invokes /btw
  typeInComposer('CRDT 是什么 /btw');
  await nextTick();
  expect(document.querySelector('#assistant-slash-options')).not.toBeNull();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
  expect(assistant.prompt).toBe('CRDT 是什么 /btw ');
  expect(document.querySelector('#assistant-slash-options')).toBeNull();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(assistant.btw?.question).toBe('CRDT 是什么'));
  await vi.waitFor(() => expect(assistant.btw?.state).toBe('completed'));
});

it('keeps the new-session button in the header and relies on the composer stop button while a question is pending', async () => {
  const { assistant } = await mountEmptyConversation();
  const stopSpy = vi.spyOn(assistant, 'stop').mockImplementation(() => {
    assistant.pendingUserInput = null;
    assistant.busy = false;
  });

  assistant.busy = true;
  assistant.pendingUserInput = {
    request: {
      id: 'q-req-1',
      status: 'pending',
      contentOffset: 0,
      questions: [{ id: 'q1', question: '请选择输出格式', options: ['Markdown', '纯文本'] }],
    },
    step: 0,
    values: [''],
    submitting: false,
  };
  await nextTick();
  await vi.waitFor(() => expect(root.querySelector('.assistant-question-card')).not.toBeNull());

  const heading = root.querySelector('.assistant-heading')!;
  const newSessionButton = heading.querySelector<HTMLButtonElement>('button[aria-label="新建助手会话"]');
  expect(newSessionButton).not.toBeNull();
  expect(newSessionButton!.disabled).toBe(false);
  expect(heading.querySelector('button[aria-label="停止助手生成"]')).toBeNull();
  expect(root.querySelector('.assistant-question-card button[aria-label="停止助手生成"]')).toBeNull();

  const composerStopButton = root.querySelector<HTMLButtonElement>('.assistant-composer button[aria-label="停止助手生成"]');
  expect(composerStopButton).not.toBeNull();
  expect(composerStopButton!.getAttribute('data-tooltip')).toBe('停止询问');

  // Clicking new session while a question is pending switches to an idle session without stopping the background one
  const firstSessionId = assistant.session!.id;
  if (!assistant.sessions.some(item => item.id === firstSessionId)) {
    assistant.sessions.unshift(assistant.session!);
  }
  newSessionButton!.click();
  await nextTick();
  expect(assistant.session!.id).not.toBe(firstSessionId);
  expect(assistant.busy).toBe(false);
  expect(assistant.pendingUserInput).toBeNull();
  expect(assistant.isSessionBusy(firstSessionId)).toBe(true);
  expect(heading.querySelector('.assistant-title-running-dot')).not.toBeNull();

  // Switching back restores the pending question card and composer stop still aborts it
  assistant.selectSession(firstSessionId);
  await nextTick();
  await vi.waitFor(() => expect(root.querySelector('.assistant-question-card')).not.toBeNull());
  root.querySelector<HTMLButtonElement>('.assistant-composer button[aria-label="停止助手生成"]')!.click();
  await nextTick();
  expect(stopSpy).toHaveBeenCalledTimes(1);
});

it('docks the question card above the composer and allows hard-sending existing composer draft', async () => {
  const { assistant } = await mountEmptyConversation();
  const steerSpy = vi.spyOn(assistant, 'steerDraft').mockResolvedValue();
  const enqueueSpy = vi.spyOn(assistant, 'enqueue');

  assistant.prompt = '直接帮我按方案 B 重写';
  assistant.busy = true;
  assistant.pendingUserInput = {
    request: {
      id: 'q-req-2',
      status: 'pending',
      contentOffset: 0,
      questions: [{ id: 'q1', question: '请选择输出格式', options: ['Markdown', '纯文本'] }],
    },
    step: 0,
    values: [''],
    submitting: false,
  };
  await nextTick();
  await vi.waitFor(() => expect(root.querySelector('.assistant-question-card')).not.toBeNull());

  const card = root.querySelector('.assistant-question-card')!;
  const composer = root.querySelector<HTMLFormElement>('.assistant-composer')!;
  expect(composer).not.toBeNull();
  expect(card.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  const sendButton = composer.querySelector<HTMLButtonElement>('.assistant-send')!;
  expect(sendButton).not.toBeNull();
  expect(sendButton.classList.contains('assistant-queue-submit')).toBe(false);
  expect(sendButton.getAttribute('data-tooltip')).toBe('立即发送');

  composer.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await nextTick();
  expect(steerSpy).toHaveBeenCalledTimes(1);
  expect(enqueueSpy).not.toHaveBeenCalled();
});

it('keeps the composer text visible above the voice bar in the action row and streams live transcripts', async () => {
  let recognition!: { onresult: ((event: any) => void) | null; onend: (() => void) | null };
  class FakeSpeechRecognition {
    continuous = false;
    interimResults = false;
    lang = '';
    onresult: ((event: any) => void) | null = null;
    onerror: ((event: any) => void) | null = null;
    onend: (() => void) | null = null;
    constructor() { recognition = this; }
    start() {}
    stop() { this.onend?.(); }
    abort() { this.onend?.(); }
  }
  vi.stubGlobal('SpeechRecognition', FakeSpeechRecognition);

  const { assistant } = await mountEmptyConversation();
  assistant.prompt = '基于这篇文档：';
  await nextTick();

  const mic = root.querySelector<HTMLButtonElement>('.assistant-voice-trigger')!;
  expect(mic).not.toBeNull();
  mic.click();
  await vi.waitFor(() => expect(root.querySelector('.assistant-compose-actions .voice-input-bar')).not.toBeNull());

  // Composer text input stays visible above the action row; normal action buttons are replaced.
  const input = root.querySelector<HTMLElement>('.assistant-composer-input')!;
  const actions = root.querySelector<HTMLElement>('.assistant-compose-actions')!;
  expect(input).not.toBeNull();
  expect(input.getAttribute('contenteditable')).toBe('false');
  expect(input.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(actions.querySelector('.assistant-send')).toBeNull();

  // Live transcript streams directly into the composer text above.
  recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: '提炼三个重点' } }] });
  await nextTick();
  expect(assistant.prompt).toBe('基于这篇文档：提炼三个重点');

  // Cancelling restores the original text cleanly and restores editability.
  actions.querySelector<HTMLButtonElement>('.voice-input-cancel')!.click();
  await nextTick();
  expect(root.querySelector('.voice-input-bar')).toBeNull();
  expect(assistant.prompt).toBe('基于这篇文档：');
  expect(input.getAttribute('contenteditable')).toBe('true');

  // Start again, stream live text, confirm without duplication, and verify one-step undo.
  root.querySelector<HTMLButtonElement>('.assistant-voice-trigger')!.click();
  await vi.waitFor(() => expect(root.querySelector('.assistant-compose-actions .voice-input-bar')).not.toBeNull());
  recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '整理行动清单' } }] });
  await nextTick();
  expect(assistant.prompt).toBe('基于这篇文档：整理行动清单');

  root.querySelector<HTMLButtonElement>('.voice-input-confirm')!.click();
  await nextTick();
  expect(root.querySelector('.voice-input-bar')).toBeNull();
  expect(assistant.prompt).toBe('基于这篇文档：整理行动清单');
  expect(input.getAttribute('contenteditable')).toBe('true');

  vi.unstubAllGlobals();
});

beforeAll(async () => {
  const { uiLocales } = await import('@tano.page/workbench/locale');
  await Promise.all([preloadAssistantMarkdownEditor(), ...uiLocales.map(preloadUiLocale)]);
});
