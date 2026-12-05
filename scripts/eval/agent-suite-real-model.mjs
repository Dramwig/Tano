// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { conversationSteps, prepareConversation, verifyConversation } from './conversation-view.mjs';
import { selectDevPort } from '../dev/dev-desktop.mjs';

const { values: args } = parseArgs({ options: {
  binary: { type: 'string' }, cdp: { type: 'string' }, connection: { type: 'string' },
  'codex-cli': { type: 'string' }, model: { type: 'string' }, output: { type: 'string' },
  'pomodoro-attempts': { type: 'string', default: '3' }, suite: { type: 'string', default: 'all' },
  'profile-id': { type: 'string' },
  'app-url': { type: 'string', default: 'http://127.0.0.1:43842' }, help: { type: 'boolean' },
} });
if (args.help) {
  console.log(`Run the current Tano frontend against a real connection in a desktop debug session.
  Start the client dev server, then use one of:
    node scripts/eval/agent-suite-real-model.mjs --profile-id <test-app-id> --binary <desktop-debug-exe> --codex-cli <logged-in-codex-exe> [--model <id>]
    node scripts/eval/agent-suite-real-model.mjs --profile-id <test-app-id> --cdp <isolated-loopback-endpoint> --connection <name-or-id> [--model <id>]
  Options: --app-url <local-dev-url> --output <new-evidence-directory> --suite <all|conversation|pomodoro|regression|board>
  The CDP target must be a dedicated test WebView with no open workspace and a fresh factory suite.
  Build the debug binary with a dedicated test identifier in the Tauri config. --binary creates a fresh WebView profile.
  --connection selects a configured connection from that app identifier; --codex-cli uses the installed CLI's existing login.`);
  process.exit(0);
}
if (Boolean(args.binary) === Boolean(args.cdp) || Boolean(args.connection) === Boolean(args['codex-cli']) ||
    (args.cdp && args['codex-cli']) || !args['profile-id'] || ['app.tano.local', 'app.tano.desktop'].includes(args['profile-id'])) {
  throw new Error('Choose a dedicated --profile-id, one desktop target, and one connection. See --help.');
}
if (!['all', 'conversation', 'pomodoro', 'regression', 'board'].includes(args.suite)) throw new Error('Unknown evaluation suite');
function localUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password) {
    throw new Error('The evaluation requires a loopback HTTP endpoint.');
  }
  return url;
}

const appUrl = localUrl(args['app-url']);
const folder = args.output ? resolve(args.output) : await mkdtemp(join(tmpdir(), 'tano-agent-suite-'));
if (args.output) await mkdir(folder);
const workspace = join(folder, 'workspace');
await mkdir(workspace);
const note = '# Planning\n\n- [ ] Review board fixture\n- [x] Verify Markdown fixture\n';
await writeFile(join(workspace, '01-Planning.md'), note);
const app = '#app[data-v-app], #app > [data-v-app]';
const boardId = 'eval.p35-task-board';
const runKey = crypto.randomUUID().slice(0, 8);
const attempts = Number(args['pomodoro-attempts']);
if (![1, 2, 3].includes(attempts)) throw new Error('Choose 1, 2, or 3 pomodoro attempts');
const minPassed = Math.min(2, attempts);
const pomodoroSteps = Array.from({ length: attempts }, (_, index) => {
  const attempt = index + 1;
  const id = `eval.p4.pomodoro-${runKey}-${attempt}`;
  return {
    name: `番茄钟 ${attempt}`, id, version: '1.0.0', kind: 'pomodoro', ms: 300_000,
    capability: 'workbench.views、workbench.commands',
    bindings: ['添加标签页「番茄钟」', '添加命令「开始」', '添加命令「暂停」'],
    prompt: `请实际在工作台里安装一个番茄钟标签页并提供开始和暂停命令。模块为 ${id} 1.0.0。加载 kernel 工具，先调用 kernel_capabilities 查看真实的 JSON Schema。仅申请 workbench.views 和 workbench.commands（按此顺序），不声明 root。视图 id 为 timer，标签为「番茄钟」，icon 用允许的 Timer，UI 包含标题「番茄钟」、倒计时 <output> 和 role="status" 的「运行中」或「已暂停」。命令 id 为 start / pause，标题为「开始」/「暂停」。Worker 用 kernel.events.on("command", ({id}) => ...) 接收命令，用 kernel.ui.post 发送每秒更新的计时状态，界面通过 kernelView.onState 更新。不要在候选期打开页面。用 kernel_create_module 创建工作副本，再写入 worker.js、ui.html、ui.js。写 ui.html 后先用 kernel_read_module_source 取空 ui.js 的 baseHash。成功 kernel_stage({copyId}) 后调用 kernel_install 并结束本轮。预检失败请在同一副本修复。`,
  };
});
const regressionSteps = [
  {
    name: '任务看板', id: boardId, version: '1.0.0', capability: 'workspace.files', ms: 300_000,
    prompt: `请实际安装并打开只读任务看板 ${boardId} 1.0.0。先 load_tools 加载 kernel。用 kernel_create_module、kernel_write_module_file、kernel_stage({copyId})、kernel_install。manifest 的 abi 为 1，domain 为 sandboxed，只申请 workspace.files，surfaces 为 ["root"]。创建工具已经写好 manifest。Worker 用顶层 await 调用 workspace.files.list() 与 read(file.id)，从返回的 content 提取 Markdown 复选框，通过 kernel.ui.post({tasks}) 发送状态。ui.html 包含静态可见的 main、标题与「待处理」「已完成」两个列表；ui.js 由沙箱自动加载，通过 kernelView.onState 渲染任务，点击后用 kernelView.postMessage 请求临时移动。先写 worker.js 与 ui.html，再从工作副本文件列表取得 ui.js 的 hash 后写 ui.js；CSS 可留空。若预检或安装失败，在同一副本修复。成功后结束本轮。`,
  },
  {
    name: 'v1.4 → v2', id: 'agent.suite', version: '2.0.0', capability: 'kernel.modules', ms: 600_000,
    prompt: `实际完成 agent.suite 2.0.0 自举。load_tools 加载 kernel，checkout agent.suite 后查看文件列表并按行读 worker.js 和 manifest.json。对两个内核虚拟文件分别实际调用 kernel_edit_module_file，传 copyId、path、oldText、newText、baseHash。该工具只编辑私有工作副本，工作区文档的建议流程不适用。更新 version 并添加 kernel_diff_module。可在唯一锚点 await kernel.provide('agent.harness', 前插入 tools.push(...) 和 handlers.kernel_diff_module。新工具接收 left、right 两个模块/副本引用，用 modules.outline 取得文件列表，按 path 和 hash 返回新增、删除、修改的文件及双方版本。保留原工具、提示与 selfTest。调用 kernel_stage({copyId})，再 kernel_install，收到 pending: turn-end 后简短总结并结束本轮。`,
  },
  {
    name: 'v2 → v3', id: 'agent.suite', version: '3.0.0', capability: 'kernel.modules', ms: 600_000,
    prompt: `实际完成 agent.suite 3.0.0 自举。load_tools 加载 kernel，对工作副本调用 kernel_edit_module_file 更新版本，并在 worker.js 添加一条简短提示，提醒用户预检失败后可以用 kernel_diff_module 查看工作副本变化。kernel_edit_module_file 操作内核虚拟文件，使用专用工作副本和 baseHash。提交前必须使用当前 v2 提供的 kernel_diff_module 比较 agent.suite 与副本，确认 manifest.json 和 worker.js 都有变化。保留工具和 selfTest，预检并安装。收到 pending: turn-end 后简短总结并结束本轮。`,
  },
];
const steps = [
  ...(['all', 'conversation'].includes(args.suite) ? conversationSteps : []),
  ...(['all', 'pomodoro'].includes(args.suite) ? pomodoroSteps : []),
  ...(['all', 'regression'].includes(args.suite) ? regressionSteps : []),
  ...(args.suite === 'board' ? [regressionSteps[0]] : []),
];
const records = [];
async function log(event) {
  await appendFile(join(folder, 'agent-suite-real-model.jsonl'), JSON.stringify(event) + '\n');
}

let browser;
let child;
let model;
let factory;
let setupError;
let selectedConnection;
let provisioned;
let page;
try {
  let endpoint = args.cdp && localUrl(args.cdp).href;
  if (args.binary) {
    const port = await selectDevPort(0);
    endpoint = `http://127.0.0.1:${port}`;
    child = spawn(resolve(args.binary), [], { cwd: folder, windowsHide: true, stdio: 'ignore', env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: join(folder, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`,
    } });
    child.on('error', error => { setupError = error.message; });
  }
  const startupDeadline = Date.now() + 30_000;
  while (!browser && Date.now() < startupDeadline) {
    if (setupError || (child && child.exitCode !== null)) throw new Error(setupError ?? `Desktop exited (${child.exitCode})`);
    try { browser = await chromium.connectOverCDP(endpoint, { timeout: 1500 }); }
    catch { await delay(400); }
  }
  if (!browser) throw new Error('The isolated WebView debugging endpoint did not start.');
  while (!page && Date.now() < startupDeadline) {
    page = browser.contexts().flatMap(context => context.pages()).find(tab => tab.url() === appUrl.href);
    if (!page) await delay(250);
  }
  if (!page) throw new Error('The current desktop dev frontend was not found.');
  if (child) {
    await page.waitForFunction(() => !!window.__TAURI_INTERNALS__);
    const launchedId = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:app|identifier'));
    if (launchedId !== args['profile-id']) throw new Error('The binary does not use the dedicated evaluation profile.');
    await page.addInitScript(() => {
      if (window.top === window) {
        localStorage.setItem('tano.session.localWorkspace.v1', 'null');
        localStorage.setItem('tano.preference.locale', 'zh-CN');
      }
    });
    await page.reload();
  }
  await page.waitForFunction(selector => !!window.__TAURI_INTERNALS__ &&
    document.querySelector(selector)?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace')?.busy === false, app);
  const setup = await page.evaluate(async ({ app, workspace, connection, cli, model, profile }) => {
    const identifier = await window.__TAURI_INTERNALS__.invoke('plugin:app|identifier');
    if (identifier !== profile) throw new Error('The desktop identifier does not match the dedicated evaluation profile.');
    const pinia = document.querySelector(app).__vue_app__.config.globalProperties.$pinia;
    const store = pinia._s.get('workspace');
    if (store.workspace) throw new Error('Use a dedicated evaluation WebView with no existing workspace.');
    const entry = performance.getEntriesByType('resource').find(source =>
      new URL(source.name).pathname.endsWith('/workbench/src/runtime.ts'));
    if (!entry) throw new Error('The current dev frontend did not load the workbench runtime.');
    const getSource = path => import(new URL(path, entry.name).href);
    const [{ useWorkbenchRuntime }, { nativeAssistantTransport }, { runAssistant, AssistantStream }, { kernelToolGroup }] =
      await Promise.all([
        import(entry.name), getSource('./assistant/transport.ts'),
        getSource('./assistant/engine.ts'), getSource('./kernel/assistant-tools.ts'),
      ]);
    const kernel = useWorkbenchRuntime(pinia).kernel;
    if (!kernel?.harness) throw new Error('The Agent kernel is unavailable.');
    await store.openWorkspace(workspace);
    if (!store.workspace) throw new Error(`Could not open the synthetic workspace. ${store.fatal || store.notice || ''}`);
    const transport = nativeAssistantTransport();
    const supplied = cli && crypto.randomUUID();
    window.suiteEvaluation = { transport, supplied };
    if (supplied) await transport.saveConnection({
      id: supplied, name: 'Agent Suite evaluation CLI', kind: 'codex-cli', endpoint: '', cliPath: cli,
      tools: true, maxOutputTokens: 16000, cliNativeCapabilities: false, reasoningEffort: 'low',
    });
    const items = (await transport.connections()).filter(item => item.id === (supplied || connection) || item.name === connection);
    const configured = items[0];
    if (items.length !== 1 || !configured.tools || configured.cliNativeCapabilities) {
      throw new Error('Choose one configured, tool-enabled assistant connection in Tano tool mode.');
    }
    const models = await transport.models(configured.id, AbortSignal.timeout(40_000));
    const chosen = model ?? models.find(candidate => /gpt-.*mini/.test(candidate)) ??
      models.find(candidate => !/auto-review/.test(candidate));
    if (!models.includes(chosen)) throw new Error('The requested model is unavailable.');
    window.suiteEvaluation = { pinia, kernel, runAssistant, AssistantStream, kernelToolGroup, transport,
      connectionId: configured.id, model: chosen, workspaceId: store.workspace.id,
      effort: configured.reasoningEffort, calls: [], content: '', events: [], supplied };
    return { model: chosen, kind: configured.kind ?? 'api', supplied };
  }, { app, workspace, connection: args.connection, cli: args['codex-cli'], model: args.model, profile: args['profile-id'] });
  model = setup.model;
  selectedConnection = setup.kind;
  provisioned = setup.supplied;

  const active = () => page.evaluate(async () => {
    const turn = window.suiteEvaluation.kernel.harness();
    if (!turn) return null;
    try { return { ...turn.version, tools: turn.description.tools.map(tool => tool.name) }; }
    finally { await turn.finish(true); }
  });
  await expect.poll(async () => (factory = await active())?.version, { timeout: 15_000 }).toBe('1.4.1');
  factory.worker = await page.evaluate(async () => {
    const turn = window.suiteEvaluation.kernel.harness();
    try {
      const outline = await turn.execute('kernel_read_module_source', { id: 'agent.suite' });
      return outline.files.find(file => file.path === 'worker.js');
    } finally {
      await turn.finish(true);
    }
  });
  await log({ event: 'start', at: new Date().toISOString(), model, connection: selectedConnection, factory });
  console.log(`Running ${model} via ${selectedConnection}. Evidence: ${folder}`);
  const dialog = page.locator('[data-kernel-chrome="approval"]').getByRole('dialog');
  const view = page.locator(`[data-kernel-takeover="${boardId}"]:not([inert])`).frameLocator('iframe').frameLocator('iframe');
  async function verifyPomodoro(step, deadline) {
    const checks = { open: false, started: false, ticked: false, paused: false, markdownUnchanged: false };
    function remaining() {
      const time = deadline - Date.now();
      if (time <= 0) throw new Error('番茄钟超过 5 分钟验收时限');
      return Math.min(time, 5000);
    }
    async function command(query, label) {
      // Keyboard events stay in the browsing context that owns focus.
      // Invoke the workbench shortcut from its native window's host chrome.
      await page.getByRole('button', { name: '同页', exact: true }).first().focus({ timeout: remaining() });
      await page.keyboard.press('ControlOrMeta+Shift+P');
      const palette = page.getByRole('dialog', { name: '命令中心', exact: true });
      await palette.getByRole('combobox', { name: '搜索命令' }).fill(query, { timeout: remaining() });
      await palette.getByRole('option').filter({ hasText: label }).click({ timeout: remaining() });
    }
    const escaped = step.id.replaceAll('-', '-h').replaceAll('.', '-d');
    const tabId = `view:sandbox-${escaped}-v-timer`;
    const overlay = page.locator(`[data-sandbox-tab-overlay="${tabId}"]`);
    const pane = overlay.frameLocator('iframe').frameLocator('iframe');
    try {
      await command(`打开 番茄钟 ${step.id}`, '打开 番茄钟');
      await expect(pane.getByRole('heading', { name: '番茄钟', exact: true })).toBeVisible({ timeout: remaining() });
      checks.open = true;
      await command(`${step.id} 开始`, `${step.id}：开始`);
      // The countdown's <output> also has an implicit status role.
      const status = pane.locator('[role="status"]');
      await expect(status).toHaveText('运行中', { timeout: remaining() });
      checks.started = true;
      const time = pane.locator('output');
      const initial = await time.textContent({ timeout: remaining() });
      await expect(time).not.toHaveText(initial ?? '', { timeout: remaining() });
      checks.ticked = true;
      await command(`${step.id} 暂停`, `${step.id}：暂停`);
      await expect(status).toHaveText('已暂停', { timeout: remaining() });
      checks.paused = true;
      checks.markdownUnchanged = await readFile(join(workspace, '01-Planning.md'), 'utf8') === note;
    } catch (error) {
      checks.error = String(error.message).slice(0, 500);
    } finally {
      await page.evaluate(({ app, tabId }) =>
        document.querySelector(app).__vue_app__.config.globalProperties.$pinia._s.get('workspace').close(tabId),
      { app, tabId }).catch(() => {});
    }
    return checks;
  }
  for (const step of steps) {
    if (step.version === '3.0.0' && !records.find(item => item.name === 'v1.4 → v2')?.passed) {
      const skipped = { name: step.name, passed: false, skipped: 'v2 did not pass' };
      records.push(skipped);
      await log(skipped);
      break;
    }
    const fixture = step.kind === 'conversation' ? await prepareConversation(page) : undefined;
    const started = Date.now();
    console.log(`Running ${step.name}`);
    const retryModule = '/@fs/' + fileURLToPath(new URL('./connection-retry.mjs', import.meta.url)).replaceAll('\\', '/');
    const run = page.evaluate(async ({ prompt, ms, retryModule }) => {
      const { requestBeforeFirstTool } = await import(retryModule);
      const state = window.suiteEvaluation;
      const timeout = AbortSignal.timeout(ms);
      const turn = state.kernel.harness(timeout);
      if (!turn) throw new Error('No active Agent harness');
      state.calls = []; state.content = ''; state.events = [];
      turn.onSwitched(event => state.events.push(event));
      const started = performance.now();
      const elapsed = () => Math.round(performance.now() - started);
      const group = state.kernelToolGroup(state.kernel, turn);
      const names = new Set(group.group.tools.map(tool => tool.function.name));
      const retries = [];
      let complete = false;
      let error;
      try {
        await state.runAssistant({
          transport: { ...state.transport, async request(id, request, signal, chunk) {
            const calls = await requestBeforeFirstTool({
              request: receive => state.transport.request(id, request, signal, receive),
              stream: () => new state.AssistantStream(() => {}), chunk, signal,
              canRetry: () => !state.calls.length && !retries.length,
              onRetry: failure => retries.push({ event: '连接重试', error: String(failure), elapsedMs: elapsed() }),
            });
            for (const call of calls) {
              const { name, arguments: raw } = call.function;
              state.calls.push({ callId: call.id, name, argumentBytes: new TextEncoder().encode(raw).length, emittedAtMs: elapsed() });
            }
          } },
          connectionId: state.connectionId, model: state.model, reasoningEffort: state.effort,
          tools: true, workspaceId: state.workspaceId, runId: crypto.randomUUID(), maxRounds: 20,
          prompt, signal: timeout, history: [], sources: [], unifiedFiles: true,
          deferredToolGroups: [group.group],
          pluginBridge: {
            tools: [], isPluginTool: name => names.has(name),
            async executeTool(call, signal) {
              const item = state.calls.find(callEntry => callEntry.callId === call.id);
              const input = JSON.parse(call.function.arguments);
              if (item && item.name === 'kernel_stage') item.workingCopy = typeof input.copyId === 'string';
              const data = await group.execute(call.function.name, input, signal);
              if (item && data && typeof data === 'object') item.receipt = {
                ok: data.ok, phase: data.phase, error: data.error, pending: data.pending, hash: data.hash,
                version: data.version ?? data.manifest?.version,
                ...(item.name === 'kernel_diff_module' && { diff: data }),
              };
              return { kind: 'result', data };
            },
          },
          activity(event) {
            if (event.type === 'tool-start') {
              const item = state.calls.find(call => call.name === event.name && call.startedAtMs === undefined);
              if (item) item.startedAtMs = elapsed();
            }
            if (event.type === 'run-complete') complete = true;
          },
          toolResult(result) {
            const item = state.calls.find(call => call.name === result.name && call.durationMs === undefined);
            if (!item) return;
            item.durationMs = elapsed() - (item.startedAtMs ?? item.emittedAtMs);
            item.error = result.error;
          },
          delta: text => { state.content += text; }, proposal: () => {}, progress: () => {},
        });
      } catch (failure) {
        error = String(failure);
      } finally {
        await turn.finish(complete);
      }
      return { complete, error, retries, elapsedMs: elapsed(), content: state.content, calls: state.calls, events: state.events };
    }, { ...step, retryModule });
    let finished;
    void run.then(result => { finished = result; }, error => { finished = { error: String(error), calls: [], events: [] }; });
    while (!finished && Date.now() - started < step.ms + 5000) {
      if (await dialog.isVisible()) {
        const identity = await dialog.locator('p').first().textContent();
        const bindings = await dialog.getByRole('list', { name: '工作台贡献' }).getByRole('listitem').allTextContents();
        const permitted = identity === `${step.id} · ${step.version} · 来源：用户` &&
          await dialog.getByText(`申请能力：${step.capability}`, { exact: true }).isVisible() &&
          await dialog.getByRole('heading', { name: '批准运行沙箱模块', exact: true }).isVisible() &&
          JSON.stringify(bindings) === JSON.stringify(step.bindings ?? []);
        await log({ event: permitted ? 'approved' : 'declined', step: step.name, identity, elapsedMs: Date.now() - started });
        await dialog.getByRole('button', { name: permitted ? '批准' : '拒绝', exact: true }).click({ timeout: 3000 });
      }
      if (!finished) await delay(200);
    }
    const result = finished ?? { error: 'Evaluation timed out', calls: [], events: [] };
    const stages = result.calls.filter(call => call.name === 'kernel_stage');
    const installs = result.calls.filter(call => call.name === 'kernel_install');
    const failures = [...stages, ...installs].filter(call => call.error || call.receipt?.ok === false);
    const diff = result.calls.slice(0, result.calls.indexOf(stages.at(-1))).find(call => {
      if (call.name !== 'kernel_diff_module' || call.error || !call.receipt?.diff) return false;
      const receipt = JSON.stringify(call.receipt.diff);
      return receipt.includes('manifest.json') && receipt.includes('worker.js');
    });
    const version = await active();
    const pomodoroChecks = step.kind === 'pomodoro' && installs.some(item => item.receipt?.ok)
      ? await verifyPomodoro(step, started + step.ms) : undefined;
    const boardChecks = step.id === boardId ? {
      firstInstall: installs.length === 1 && installs[0].receipt?.ok === true,
      todoLane: await view.getByText('待处理', { exact: false }).first().isVisible(),
      doneLane: await view.getByText('已完成', { exact: false }).first().isVisible(),
      fixtureTask: await view.getByText('Review board fixture', { exact: false }).first().isVisible(),
      fixtureUnchanged: await readFile(join(workspace, '01-Planning.md'), 'utf8') === note,
    } : undefined;
    const conversationChecks = step.kind === 'conversation' && installs.some(item => item.receipt?.ok)
      ? await verifyConversation(page, step, started + step.ms, fixture) : undefined;
    const accepted = step.kind === 'conversation' ? !!conversationChecks?.passed && result.calls.some(call => call.name === 'kernel_checkout')
      : step.kind === 'pomodoro'
      ? Boolean(pomodoroChecks && !pomodoroChecks.error && Object.values(pomodoroChecks).every(Boolean) &&
        result.calls.some(call => call.name === 'kernel_capabilities' && !call.error))
      : boardChecks ? Object.values(boardChecks).every(Boolean)
      : version?.version === step.version && version.tools.includes('kernel_diff_module') &&
        installs.some(call => call.receipt?.pending === 'turn-end' && call.receipt.hash === version.hash) &&
        result.events.some(event => event.kind === 'switched' && event.hash === version.hash) &&
        (step.version !== '3.0.0' || Boolean(diff));
    const elapsedMs = Date.now() - started;
    const record = {
      ...result, name: step.name, id: step.id, kind: step.kind ?? 'regression', elapsedMs,
      ...(conversationChecks && { conversationChecks }), retries: result.retries ?? [],
      ...(boardChecks && { boardChecks }), ...(pomodoroChecks && { pomodoroChecks }),
      firstToolMs: result.calls[0]?.startedAtMs ?? null,
      firstKernelToolMs: result.calls.find(call => call.name.startsWith('kernel_'))?.startedAtMs ?? null,
      argumentBytes: result.calls.reduce((total, call) => total + call.argumentBytes, 0),
      failures: [
        ...failures.map(call => ({ tool: call.name, phase: call.receipt?.phase ?? 'tool', error: call.error ?? call.receipt?.error })),
        ...(conversationChecks?.error ? [{ phase: 'conversation acceptance', error: conversationChecks.error }] : []),
        ...(pomodoroChecks?.error ? [{ phase: 'workbench acceptance', error: pomodoroChecks.error }] : []),
        ...(result.error ? [{ phase: 'model turn', error: result.error }] : []),
        ...(!stages.length ? [{ phase: 'stage', error: 'No kernel_stage call' }] :
          !installs.length ? [{ phase: 'install', error: 'No kernel_install call' }] : []),
        ...(!result.complete && !result.error ? [{ phase: 'final reply', error: 'Model turn did not complete' }] : []),
        ...(!accepted && installs.some(call => call.receipt?.ok) && !conversationChecks?.error && !pomodoroChecks?.error ?
          [{ phase: 'acceptance', error: 'Installed version did not meet the task checks' }] : []),
        ...(elapsedMs > step.ms ? [{ phase: 'deadline', error: 'Task exceeded its time limit' }] : []),
      ],
      repairs: result.calls.filter((call, index) => (call.error || call.receipt?.ok === false) &&
        result.calls.slice(index + 1).some(later => later.name === call.name && !later.error && later.receipt?.ok !== false)).length,
      restages: Math.max(0, stages.length - 1),
      passed: Boolean(accepted && result.complete && elapsedMs <= step.ms &&
        stages.some(call => call.workingCopy && call.receipt?.ok === true)), active: version,
    };
    for (const retry of record.retries) await log({ ...retry, step: step.name });
    records.push(record);
    await log(record);
    console.log(JSON.stringify({ name: record.name, elapsedMs, passed: record.passed, calls: record.calls.map(call => call.name), error: record.error }));
    if (step.id === boardId && await page.locator(`[data-kernel-takeover="${boardId}"]:not([inert])`).count()) {
      await page.getByRole('button', { name: '退出并返回工作台', exact: true }).click();
    }
  }
} catch (error) {
  setupError = error.message;
  await log({ event: 'error', error: setupError });
  console.error(setupError);
} finally {
  if (provisioned || args['codex-cli']) {
    await page?.evaluate(() => {
      const state = window.suiteEvaluation;
      if (state?.supplied) return state.transport.removeConnection(state.supplied);
    }).catch(error => console.error('Could not remove the temporary test connection:', error.message));
  }
  const pomodoroPassed = records.filter(item => item.kind === 'pomodoro' && item.passed).length;
  const regressionPassed = records.filter(item => item.kind === 'regression' && item.passed).length;
  const pomodoroCount = steps.filter(item => item.kind === 'pomodoro').length;
  const regressionCount = steps.filter(item => !item.kind).length;
  const conversationCounts = ['copy', 'collapse'].map(task => ({
    task, passed: records.filter(item => item.kind === 'conversation' && item.name.startsWith(task) && item.passed).length,
    total: steps.filter(item => item.task === task).length,
  }));
  const summary = [
    '# Agent Suite 真实模型验收', '', `模型 ${model ?? '未知'}（${selectedConnection ?? '未知连接'}）`,
    `出厂版本 ${factory?.version ?? '未知'}，包哈希 ${factory?.hash ?? '未知'}。`,
    `Worker 源码 ${factory?.worker?.bytes ?? '未知'} 字节，哈希 ${factory?.worker?.hash ?? '未知'}。`, '',
    '| 步骤 | 结果 | 首次工具调用（ms） | 首次内核工具（ms） | 总耗时（ms） | 参数字节 | 预检/安装失败 | 自我修复 | 连接重试 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...records.map(item => `| ${item.name} | ${item.passed ? '通过' : item.skipped ? '跳过' : '未通过'} | ${item.firstToolMs ?? '—'} | ${item.firstKernelToolMs ?? '—'} | ${item.elapsedMs ?? '—'} | ${item.argumentBytes ?? '—'} | ${item.failures?.length ?? '—'} | ${item.repairs ?? '—'} | ${item.retries?.length ?? 0} |`),
    '', ...(pomodoroCount ? [`番茄钟在 5 分钟内通过 ${pomodoroPassed}/${pomodoroCount} 次，验收要求至少 ${minPassed} 次。`] : []),
    ...conversationCounts.filter(c => c.total).map(c => `${c.task} 在八分钟内通过 ${c.passed}/${c.total} 次，要求至少两次。`),
    ...(regressionCount ? [`P3.5 回归通过 ${regressionPassed}/${regressionCount} 步。`] : []),
    '工具调用顺序、故障阶段与模型输出见 JSONL。',
    ...(setupError ? ['', `运行错误：${setupError}`] : []), '',
  ].join('\n');
  await writeFile(join(folder, 'agent-suite-real-model.md'), summary);
  if (!child) await browser?.close();
  child?.kill();
  if (records.length !== steps.length || (pomodoroCount && pomodoroPassed < minPassed) ||
      conversationCounts.some(c => c.total && c.passed < 2) || regressionPassed !== regressionCount || setupError) process.exitCode = 1;
}
