// SPDX-License-Identifier: Apache-2.0
import type { AssistantRequest } from '@tano.page/protocol';
import { pomodoroDemoPackage } from './pomodoro-demo';

// The browser demo's scripted connection runs the same approval and sandbox
// tools as a model connection. Its board only reads Markdown task items.
const boardWorker = String.raw`
const workspace = kernel.capability('workspace.files');
const cards = [];
const files = await workspace.list();
for (const file of files.slice(0, 24)) {
  try {
    const snapshot = await workspace.read(file.id);
    for (const task of snapshot.content.matchAll(/^[\t ]*[-+*][\t ]+\[([ xX])\][\t ]+([^\r\n]+)/gm)) {
      if (cards.length >= 40) break;
      cards.push({ id: cards.length, done: task[1] !== ' ', text: task[2].slice(0, 100), path: file.path.slice(0, 80) });
    }
  } catch (error) {
    kernel.log('warn', String(error));
  }
  if (cards.length >= 40) break;
}
function render() { kernel.ui.post({ cards }); }
kernel.ui.onMessage(message => {
  const card = cards.find(card => card.id === message?.id);
  if (card) { card.done = !card.done; render(); }
});
render();
`;
const boardSource = `
tanoView.onState(state => {
  if (!state) return;
  for (const group of document.querySelectorAll('[data-lane]')) {
    const done = group.dataset.lane === 'done';
    const rows = state.cards.filter(card => card.done === done);
    group.querySelector('output').textContent = String(rows.length);
    group.querySelector('ul').replaceChildren(...rows.map(card => {
      const item = document.createElement('li');
      const action = document.createElement('button');
      action.type = 'button';
      action.textContent = card.text;
      action.onclick = () => tanoView.postMessage({ id: card.id });
      const source = document.createElement('small');
      source.textContent = card.path;
      item.append(action, source);
      return item;
    }));
  }
});
`;
const boardCss = `
* { box-sizing: border-box; }
body { margin: 0; }
main { padding: clamp(18px, 5vw, 64px); max-width: 1100px; margin: auto; }
h1 { font-size: 32px; margin: 0 0 18px; }
main > p { margin: 0 0 24px; }
.lanes { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 16px; }
section { border: 1px solid var(--line, #bbb); padding: 16px; border-radius: 8px; }
h2 { font-size: 16px; margin: 0; }
output, small { opacity: .72; }
ul { list-style: none; padding: 0; margin: 10px 0 0; }
li { padding: 9px 0; border-bottom: 1px solid var(--line, #ddd); }
button { display: block; background: transparent; border: 0; color: inherit; padding: 2px 0; font: inherit; text-align: left; cursor: pointer; }
button:hover { text-decoration: underline; }
small { display: block; overflow-wrap: anywhere; }
`;

function boardPackage(english: boolean, broken: boolean) {
  const lane = (id: string, title: string) => `<section data-lane="${id}"><h2>${title} <output></output></h2><ul></ul></section>`;
  const title = english ? 'Task board' : '任务看板';
  const help = english ? 'Click a task to move it for this session.' : '点击任务可临时移动卡片。';
  return {
    manifest: {
      id: 'demo.task-board', version: broken ? '1.1.0' : '1.0.0', abi: 1, origin: 'user', domain: 'sandboxed',
      requires: [{ name: 'workspace.files' }], surfaces: ['root'],
    },
    worker: broken ? 'throw new Error("Demo candidate activation failed");' : boardWorker,
    ui: { html: `<main><h1>${title}</h1><p>${help}</p><div class="lanes">${lane('todo', english ? 'To do' : '待处理')}${lane('done', english ? 'Done' : '已完成')}</div></main>`,
      css: boardCss, source: boardSource },
  };
}

export function demoKernelFrame(request: AssistantRequest, question: string, english: boolean): unknown | undefined {
  const timer = /番茄钟|pomodoro/i.test(question);
  const chat = /对话.*复制按钮|copy button.*(chat|assistant)/i.test(question);
  if (!chat && !timer && !/任务看板|task[ -]board|kanban/i.test(question)) return undefined;
  const tools = new Set(request.tools?.map(tool => tool.function.name));
  const last = request.messages.at(-1);
  if (!last) return undefined;
  const call = (name: string, args: unknown) => ({
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: crypto.randomUUID(), type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] } }],
  });
  const reply = (zh: string, en: string) => ({ choices: [{ index: 0, delta: { content: english ? en : zh } }] });
  let turnStart = request.messages.length;
  while (turnStart > 0 && request.messages[turnStart - 1]?.role !== 'user') turnStart--;
  const turn = request.messages.slice(turnStart);
  const calls = new Map(turn.flatMap(message => message.tool_calls ?? []).map(call => [call.id, call.function]));
  const receipts = turn.flatMap(message => message.role !== 'tool' ? [] : [{
    invocation: calls.get(message.tool_call_id!), result: JSON.parse(message.content ?? '{}'),
  }]);
  const previous = receipts.at(-1)?.invocation?.name;
  if (last.role === 'user' && !tools.has('kernel_stage') && tools.has('load_tools') &&
    request.messages.some(message => message.role === 'system' && /(?:^|\n)- kernel:/.test(message.content ?? ''))) {
    return call('load_tools', { groups: ['kernel'] });
  }
  if (chat) {
    const result = receipts.at(-1)?.result;
    if (result?.ok === false) return reply('改写失败：' + (result.error ?? result.reason), 'View edit failed: ' + result.error);
    const copyId = receipts.find(r => r.invocation?.name === 'kernel_checkout')?.result.copyId;
    if (!copyId) return tools.has('kernel_checkout') ? call('kernel_checkout', { id: 'agent.chat' }) : undefined;
    const edits = receipts.filter(r => r.invocation?.name === 'kernel_edit_module_file').length;
    if (edits < 2) {
      const path = edits === 0 ? 'manifest.json' : 'ui.js';
      if (previous !== 'kernel_read_module_file') return call('kernel_read_module_file', { ref: copyId, path, limit: edits ? 1 : 50 });
      const anchor = '  return article;';
      // The shipped view can change independently of the scripted demo. Edit the checked-out version.
      const version = /"version":\s*"(\d+\.\d+\.)(\d+)"/.exec(result.text ?? '');
      if (!edits && !version) return reply('无法识别对话模块版本。', 'Could not read the conversation version.');
      const from = edits ? anchor : version![0];
      const to = edits ? [
        '  if (message.role === "assistant") article.append(button("复制", () => {',
        '    const field = document.createElement("textarea");',
        '    field.value = message.parts.filter(p => p.kind === "text").map(p => p.text).join("\\n");',
        '    article.append(field); field.select();',
        '    try { if (!document.execCommand("copy")) throw new Error("复制失败"); } finally { field.remove(); }',
        '  }));', anchor,
      ].join('\n') : '"version": "' + version![1] + (Number(version![2]) + 1) + '"';
      return call('kernel_edit_module_file', { copyId, path, oldText: from, newText: to, baseHash: result.baseHash });
    }
    if (previous === 'kernel_stage') return call('kernel_install', { draftId: result.draftId });
    if (previous === 'kernel_install') return reply('已为助手消息添加复制按钮。', 'Added a copy button to assistant messages.');
    return call('kernel_stage', { copyId });
  }
  if (timer && (last.role === 'user' || previous === 'load_tools')) {
    if (tools.has('kernel_capabilities')) return call('kernel_capabilities', {});
    return reply('当前 Agent 无法发现工作台标签页能力。', 'This Agent version cannot discover workbench tab capabilities.');
  }
  if (previous === 'kernel_capabilities') {
    const capabilities = receipts.at(-1)?.result.capabilities;
    if (!['workbench.views', 'workbench.commands'].every(name =>
      Array.isArray(capabilities) && capabilities.some(item => item.name === name && item.supportsConfig))) {
      return reply('当前工作台未提供沙箱标签页与命令能力。', 'Sandbox tabs and commands are unavailable in this workbench.');
    }
  }
  const pkg = timer ? pomodoroDemoPackage(english) : boardPackage(english, /故意|错误版本|broken|fail/i.test(question));
  if ((last.role === 'user' || previous === 'load_tools' || previous === 'kernel_capabilities') && tools.has('kernel_create_module')) {
    return call('kernel_create_module', { manifest: pkg.manifest });
  }
  // Keep the demo usable with previously installed ABI 1 Agent versions.
  if ((last.role === 'user' || previous === 'load_tools') && tools.has('kernel_stage')) {
    return call('kernel_stage', { pkg });
  }
  if (previous === 'kernel_create_module' || previous === 'kernel_write_module_file' || previous === 'kernel_read_module_source') {
    const copyId = receipts.find(receipt => receipt.invocation?.name === 'kernel_create_module')?.result.copyId;
    const written = receipts.filter(receipt => receipt.invocation?.name === 'kernel_write_module_file');
    if (!copyId || written.some(receipt => !receipt.result.ok)) {
      return reply('无法写入模块工作副本。', 'Could not write the module working copy.');
    }
    const files = [['worker.js', pkg.worker], ['ui.html', pkg.ui.html], ['ui.css', pkg.ui.css], ['ui.js', pkg.ui.source]];
    const next = files[written.length];
    if (!next) return call('kernel_stage', { copyId });
    const [path, content] = next;
    const outline = receipts.find(receipt => receipt.invocation?.name === 'kernel_read_module_source')?.result;
    if (written.length === 2 && !outline) return call('kernel_read_module_source', { ref: copyId });
    const baseHash = outline?.files?.find((file: { path: string }) => file.path === path)?.hash;
    return call('kernel_write_module_file', { copyId, path, content, ...(baseHash && { baseHash }) });
  }
  if (previous === 'kernel_stage' && tools.has('kernel_install')) {
    const stage = JSON.parse(last.content ?? '{}');
    if (stage.ok && typeof stage.draftId === 'string') return call('kernel_install', { draftId: stage.draftId });
    return reply(`模块预检未通过。${stage.error ?? ''}`, `The module failed preflight. ${stage.error ?? ''}`);
  }
  if (previous === 'kernel_install') {
    const result = JSON.parse(last.content ?? '{}');
    if (result.ok && timer) {
      return reply('番茄钟已安装。可从侧栏打开，或在命令中心搜索 demo.pomodoro 的开始和暂停命令。',
        'Pomodoro is installed. Open it from the sidebar or find the start and pause commands under demo.pomodoro.');
    }
    if (result.ok) return reply('任务看板已打开。点击内核窗口栏的退出按钮即可返回工作台。', 'The task board is open. Use the kernel bar to return to the workbench.');
    return reply(`候选未启用（${result.phase ?? '未知阶段'}）。${result.error ?? ''} 可以请求修复后再试。`,
      `The candidate did not activate (${result.phase ?? 'unknown phase'}). ${result.error ?? ''} You can request a fix and retry.`);
  }
  return undefined;
}
