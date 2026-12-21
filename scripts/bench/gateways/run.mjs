// SPDX-License-Identifier: Apache-2.0
// Windows integration exercise. Requires an unused test identifier generated
// by build.mjs. The only folder opened is created here for this run.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rename } from 'node:fs/promises';
import { createServer } from 'node:http';
import { openSync, writeFileSync, fsyncSync, closeSync } from 'node:fs';
import { once } from 'node:events';
import { resolve, join, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectDesktop } from '../composition-desktop.mjs';

const { id, exe, flash = false } = JSON.parse(await readFile(process.argv[2], 'utf8'));
assert.equal(flash,process.argv[3]==='flash-continuity');
if (flash) {
  assert.equal(process.env.TANO_DEEPSEEK_PROBE,'four-public-requests');
  process.env.TANO_CLIENT_STREAM = '';
  process.env.TANO_CLIENT_CANCEL = '';
  process.env.TANO_CLIENT_THINKING = 'disabled';
}
assert.match(id, /^app\.tano\.cold-start-bench\.c6-a5-[a-f0-9-]{36}$/);
assert.equal(exe, resolve('apps/client/src-tauri/target/release/a5-' + id.slice(-12) + '.exe'));
const data = join(process.env.APPDATA, id);
const dir = await mkdtemp(join(resolve('artifacts'), 'gateway-check-'));
const folder = join(dir, 'workspace');
const doc = join(folder, 'a5.md');
const source = '# Temporary gateway check\n';
const live = process.argv[3] === 'live';
const rollback = process.argv[3] === 'rollback';
const combined = process.argv[3] === 'combined';
const hash = text => createHash('sha256').update(text).digest('hex');
console.log('A5', live ? 'agent' : 'model', hash(await readFile(exe)), dir);
await mkdir(folder);
await writeFile(doc, source, {flag:'wx'});
const bind = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
async function freePort() {
  const server = createServer();
  const port = await bind(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}
const port = await freePort();
const debug = await freePort();
const continuity = flash || process.argv[3] === 'continuity';
const calls = [];
// One independently reviewed paid run. Never restart with a new fixture on
// top of an outstanding reservation. Account figures are in micro-CNY.
function flashMeter() {
  const fd = openSync(resolve('artifacts/adr5-seed-review/flash-a5-144.jsonl'),'wx',0o600);
  let spent = 4_220_000 + 9694 * 8;
  const hold = 2_110_000;
  let pending = false;
  function record(row) {
    writeFileSync(fd,JSON.stringify(row)+'\n');
    fsyncSync(fd);
  }
  return {
    reserve() {
      assert.ok(!pending && calls.length < 4 && spent + hold <= 10_000_000);
      record({reserve:calls.length+1,ceiling:spent+hold});
      pending=true;
    },
    settle(usage) {
      const input = usage?.prompt_tokens, output = usage?.completion_tokens;
      assert.ok(pending && Number.isSafeInteger(input) && input>0 && input<=8192 &&
        Number.isSafeInteger(output) && output>0 && output<=512 &&
        usage.total_tokens===input+output);
      spent += (input+output)*8;
      record({settled:calls.length+1,input,output,ceiling:spent});
      pending=false;
      calls.push('flash');
      console.log('A5_METER',calls.length,input,output);
    },
    close(){closeSync(fd);},
  };
}
let meter;
let pendingTool;
function exchange(input) {
  const last = input.messages.at(-1);
  if (!continuity) return {role:'assistant',content:input.messages[0].content};
  if (last.role === 'user') {
    assert.equal(pendingTool,undefined);
    assert.equal(input.tools[0].function.name,'get_challenge');
    pendingTool = randomUUID();
    return {role:'assistant',content:null,tool_calls:[{
      type:'function',id:pendingTool,function:{name:'get_challenge',arguments:'{}'},
    }]};
  }
  assert.equal(last.role,'tool');
  assert.ok(pendingTool && last.tool_call_id===pendingTool);
  assert.equal(input.messages[1].tool_calls[0].id,pendingTool);
  assert.match(last.content,/^[a-f0-9-]{36}$/);
  pendingTool = undefined;
  return {role:'assistant',content:last.content};
}
const upstream = createServer(async (request, response) => {
  assert.equal(request.headers.authorization, undefined);
  assert.equal(request.method, 'POST');
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const input = JSON.parse(raw);
  assert.equal(input.model,'test');
  assert.match(request.url, /^\/[ab]\/chat\/completions$/);
  calls.push(request.url[1]);
  response.writeHead(200, {'Content-Type':'application/json'});
  response.end(JSON.stringify({model:'test',choices:[{message:exchange(input)}],
    usage:{prompt_tokens:10,completion_tokens:8}}));
});
const token = 'tano-' + randomUUID().replaceAll('-','') + randomUUID().replaceAll('-','');
async function inference(label) {
  const text = randomUUID();
  const response = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', {
    method:'POST', headers:{authorization:'Bearer ' + token,'Content-Type':'application/json'},
    body:JSON.stringify({model:'coding',messages:[{role:'user',content:text}]}),signal:AbortSignal.timeout(5000),
  });
  assert.equal(response.status,200);
  const body = await response.json();
  assert.equal(body.model,'coding');
  assert.equal(body.choices[0].message.content,text);
  console.log(label, 'HTTP', response.status, port, calls.join(''));
}
async function agent(page) {
  await page.waitForFunction(() => window.__TANO_FACTORY_MODULES__?.list().some(m => m.active && m.id === 'tano.agent-gateway'));
  const active = await page.evaluate(() => window.__TANO_FACTORY_MODULES__.list().filter(m=>m.active).map(m=>m.id));
  console.log('active',active);
  assert.ok(active.includes('tano.workspace') && !active.includes('tano.assistant') && !active.includes('tano.model-gateway'));
  for (let i=0; i<100; i++) {
    if (await readFile(join(folder,'.tano/identities.json')).catch(()=>null)) break;
    await delay(100);
  }
  const workspace = JSON.parse(await readFile(join(folder,'.tano/config.json'),'utf8'));
  const client = new Client({name:'a5-isolated',version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath,
    args:[resolve('apps/mcp/dist/tano-mcp.cjs'),'--workspace',folder,'--data-dir',data,'--access','write','--live-ui']}));
  try {
    async function call(name,args={},error=false) {
      const out = await client.callTool({name,arguments:args});
      console.log(name, out.isError ? 'rejected' : 'ok');
      assert.equal(Boolean(out.isError), error, out.content[0]?.text?.slice(0,360));
      return error ? out.content[0].text : JSON.parse(out.content[0].text);
    }
    assert.equal((await call('tano_gateway_capabilities')).version,1);
    const status = await call('tano_live_status');
    assert.equal(status.online,true);
    assert.equal(status.workspaceId,workspace.id);
    const listing = await call('tano_query_files');
    const fileId = listing.items.find(f=>f.path==='a5.md')?.fileId;
    assert.match(fileId,/^[a-f0-9]{6}$/);
    const item = await call('tano_read_file',{fileId});
    assert.equal(item.content,source);
    assert.equal(item.sha256,hash(source));
    const expectedHash = item.sha256;
    const path = 'a5.md';
    const proposal = {operationId:randomUUID(),edits:[{fileId,path,expectedHash,content:'# Review\n',reason:'A5 check'}]};
    const receipt = await call('tano_propose_changes',proposal);
    assert.equal(receipt.written,false);
    assert.ok(receipt.items[0].proposalId);
    assert.equal((await call('tano_get_operation',{operationId:proposal.operationId})).items[0].proposalId,receipt.items[0].proposalId);
    assert.equal(await readFile(doc,'utf8'),source);
    const changed = '# Conditional change\n';
    await call('tano_write_document',{path,expectedHash,content:changed});
    assert.equal(await readFile(doc,'utf8'),changed);
    const reason = await call('tano_write_document',{path,expectedHash,content:'stale overwrite'},true);
    assert.match(reason,/内容已变化/);
    console.log('stale reason',reason.slice(0,175));
    assert.equal(await readFile(doc,'utf8'),changed);
    assert.equal((await call('tano_read_file',{fileId})).sha256,hash(changed));
    assert.equal((await call('tano_live_status')).workspaceId,workspace.id);
  } finally { await client.close(); }
}
async function enableTestWorkspace(clientConfig = false) {
  // Scope the native confirmation to this exact disposable process and
  // the expected non-networked workspace grant or isolated client diff.
  const script = `
    $ProgressPreference='SilentlyContinue'
    $ErrorActionPreference='Stop'
    $proc=Get-Process -Id ${app.pid}
    if ($proc.Path -ne '${exe.replaceAll("'", "''")}') { throw "Unexpected test host" }
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class A5Button { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr handle, uint msg, int w, int l); }'
    $desktop=[Windows.Automation.AutomationElement]::RootElement
    $mine=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$proc.Id)
    for($i=0;$i -lt 70;$i++){
      foreach($win in $desktop.FindAll([Windows.Automation.TreeScope]::Children,$mine)){
        if($win.Current.Name -ne '${clientConfig ? "同页 · 本机模型网关" : "同页 · 原生模块授权"}'){continue}
        $parts=$win.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
        $text=($parts | ForEach-Object {$_.Current.Name}) -join " "
        ${clientConfig
          ? `if (!$text.Contains("修改同页示例客户端") -or !$text.Contains("${id}") -or !$text.Contains("client.json") -or !$text.Contains("coding") -or !$text.Contains("old-alias")) {throw "Unexpected test file"}`
          : 'if (!$text.Contains("tano.workspace") -or !$text.Contains("tano.document-workbench:device")) {throw "Unexpected permission"}'}
        foreach($part in $parts){
          if($part.Current.Name -eq "${clientConfig ? '确认' : '重新启用'}" -and $part.Current.ClassName -eq "CCPushButton"){
            $handle=$part.Current.NativeWindowHandle
            if (!$handle -or $part.Current.ProcessId -ne $proc.Id) {throw "No button"}
            if (![A5Button]::PostMessage([IntPtr]$handle,0x00F5,0,0)) {throw "Cannot click"}
            exit 0
          }
        }
      }
      Start-Sleep -Milliseconds 125
    }
    throw "Expected native test confirmation not found"
  `;
  const helper = spawn('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,stdio:['ignore','ignore','inherit']});
  assert.equal((await once(helper,'exit'))[0],0);
  console.log(clientConfig ? 'native test client diff approved' : 'native test workspace approved');
}
async function model(page) {
  const button = name => page.getByRole('button',{name,exact:true});
  const start = Date.now();
  while (Date.now() - start < 25000) {
    const panelApproval = page.getByRole('dialog',{name:'批准运行沙箱模块',exact:true});
    if (await panelApproval.isVisible()) {
      const pins = JSON.parse(await readFile('packages/distro-docs/src/kernel-host/factory/distro-digests.json','utf8'));
      const digest = pins.digests['tano.model-gateway-panel'];
      assert.match(digest,/^[a-f0-9]{64}$/);
      const summary = await panelApproval.innerText();
      assert.ok(summary.includes('tano.model-gateway-panel · 1.0.0 · 来源：出厂'));
      assert.ok(summary.includes('SHA-256：'+digest));
      await panelApproval.getByRole('button',{name:'批准',exact:true}).click();
    }
    if (await page.evaluate(() => window.__TANO_FACTORY_MODULES__?.list()
      .some(m => m.active && m.id==='tano.model-gateway-panel'))) break;
    await delay(100);
  }
  const initial = await page.evaluate(() => window.__TANO_FACTORY_MODULES__.list().filter(m=>m.active).map(m=>m.id));
  assert.deepEqual(initial.sort(),['tano.models','tano.plugins','tano.updates','tano.model-gateway','tano.model-gateway-panel'].sort());
  if (!continuity) await inference('gateway alone');
  if (process.argv[3] === 'crash') {
    const panel = page.frameLocator('[data-sandbox-tab-anchor*=gateway] iframe').frameLocator('iframe');
    await panel.locator('#refresh').click();
    await panel.locator('#routes').filter({ hasText: '最近选择 1' }).waitFor();
    await panel.locator('#connections').filter({ hasText: '上报 18' }).waitFor();
    assert.equal(await panel.locator('#clients').innerText(), '1');
    const summary = await panel.locator('main').innerText();
    assert.ok(!summary.includes('sample') && !summary.includes('coding') && !summary.includes('127.0.0.1')
      && !summary.includes(token) && !summary.includes('100000'));
    console.log('sanitized panel verified');
    return;
  }

  if (process.argv[3] === 'client') {
    const configs = join(data,'model-gateway');
    await mkdir(configs);
    const path = join(configs,'client.json');
    const original = JSON.stringify({version:1,port:16890,alias:'old-alias'})+'\n';
    await writeFile(path,original,{flag:'wx'});
    await button('管理模型网关').click();
    const dialog=page.locator('dialog[open]');
    await dialog.locator('summary').filter({hasText:'同页示例客户端'}).click();
    const change=async restore=>{
      await button(restore?'预览恢复':'预览配置差异').click();
      await enableTestWorkspace(true);
      await dialog.locator('fieldset:enabled').waitFor();
      assert.equal(await dialog.locator('[role=alert]').count(),0);
    };
    await change(false);
    const installed=await readFile(path,'utf8');
    assert.deepEqual(JSON.parse(installed),{version:1,port,alias:'coding'});
    const external = JSON.stringify({version:1,port:16891,alias:'externally-edited'});
    await writeFile(path,external);
    await button('预览恢复').click();
    await dialog.locator('[role=alert]').filter({hasText:'用户已修改客户端'}).waitFor();
    assert.equal(await readFile(path,'utf8'),external);
    await writeFile(path,installed);
    await change(true);
    assert.equal(await readFile(path,'utf8'),original);
    console.log('client configuration, external conflict and byte-exact restore verified');
    return;
  }
  async function toggle(name) {
    await button('组合').click();
    await page.locator('.cards button').filter({has:page.getByText(name,{exact:true})}).click();
    await button('预览并应用').click();
    await button('确认应用').click();
    if (name==='写作' && calls.length===1) await enableTestWorkspace();
    const stop = Date.now()+18000;
    while (Date.now()<stop && await page.locator('.composition-backdrop').count()) {
      const approval = page.getByRole('dialog',{name:'批准运行沙箱模块',exact:true});
      if (await approval.isVisible()) {
        const pins = JSON.parse(await readFile('packages/distro-docs/src/kernel-host/factory/distro-digests.json','utf8'));
        const summary = await approval.innerText();
        const allowed = ['tano.editor.chinese-input','typeset','word-preview','presentation-preview'];
        assert.ok(name==='写作' && allowed.some(id=>summary.includes(id+' · ') &&
          summary.includes('来源：出厂') && /^[a-f0-9]{64}$/.test(pins.digests[id]) &&
          summary.includes('SHA-256：'+pins.digests[id])));
        await approval.getByRole('button',{name:'批准',exact:true}).click();
      }
      await delay(120);
    }
    assert.equal(await page.locator('.composition-backdrop').count(),0);
  }
  const tray = process.argv[3] === 'tray';
  const dependency = process.argv[3] === 'provider';
  async function switchWriting(writing) {
    await toggle('写作');
    await page.waitForFunction(w => window.__TANO_FACTORY_MODULES__.list()
      .some(m=>m.active && m.id==='tano.editor.markdown')===w,writing);
    const active = await page.evaluate(()=>window.__TANO_FACTORY_MODULES__.list().filter(m=>m.active).map(m=>m.id));
    console.log('active',active);
    assert.equal(active.includes('tano.workspace'),writing);
    assert.ok(active.includes('tano.model-gateway') && !active.includes('tano.agent-gateway') && !active.includes('tano.assistant'));
  }
  if (continuity) {
    const { runGatewayToolRoundtrip } = await import('../gateway-harness.mjs');
    const config = join(dir,'continuity.json');
    const original = JSON.stringify({version:1,port,alias:'coding'});
    await writeFile(config,original,{flag:'wx'});
    if (flash) meter=flashMeter();
    for(const writing of [true,false]){
      const receipt = await runGatewayToolRoundtrip(config,token,async()=>{
        if (!flash) assert.ok(pendingTool);
        await switchWriting(writing);
        assert.equal(await readFile(config,'utf8'),original);
      },meter);
      assert.deepEqual(receipt,{alias:'coding',requests:2,verified:true});
      assert.equal(pendingTool,undefined);
      assert.equal(await readFile(config,'utf8'),original);
      if (flash) console.log('A5_CONFIG',hash(original),port);
      console.log(flash?'DeepSeek tool continuation verified':'Controlled tool continuation verified',writing?'added writing':'removed writing',calls.join(''));
    }
  } else for (const writing of tray || dependency ? [] : [true,false]) {
    await switchWriting(writing);
    await inference(writing ? 'with writing' : 'writing removed');
  }
  if (tray) {
    const { checkTray } = await import('./tray.mjs');
    await checkTray(page, inference);
  }
  if (dependency) {
    // Simulate a second trusted profile writer. No call to session.unload()
    // here. The original selection continues to include the gateway suite.
    const next=JSON.parse(text);
    next.profiles[0].selection.modules['tano.models']=false;
    next.revision++;
    next.previousHash=hash(text);
    const body=JSON.stringify(next);
    const published=await page.evaluate(async ({distroId,body,hash,baseHash})=>{
      const profile=operation=>window.__TAURI_INTERNALS__.invoke('host_profile_store',{distroId,operation});
      await profile({op:'stage',hash,text:body});
      return profile({op:'publish',hash,baseHash});
    },{distroId,body,hash:hash(body),baseHash:hash(text)});
    assert.equal(published,true);
    assert.deepEqual(calls,['a']);
    console.log('disabled required provider by CAS');
  } else {
    assert.deepEqual(calls,flash ? Array(4).fill('flash') : continuity ? ['a','a','b','b'] : ['a','b','a']);
    await toggle('模型网关');
    await page.waitForFunction(()=>!window.__TANO_FACTORY_MODULES__.list().some(m=>m.active && m.id==='tano.model-gateway'));
  }
  const check=createServer();
  check.listen(port,'127.0.0.1');
  await once(check,'listening');
  check.close();
  console.log('released',port);
}
const distroId='tano.document-workbench';
const selection={version:1,distroId,suites:live||rollback?[]:combined?
  ['writing','knowledge','personal','agent','developer','model-gateway'].map(id=>'tano.suite.'+id):['tano.suite.model-gateway'],
  modules:rollback?{'tano.workspace':true,'tano.editor.markdown':true}:live?{'tano.workspace':true,'tano.agent-gateway':true}:{}};
const profile={id:'a5',name:'A5',selection};
const text=JSON.stringify({version:1,distroId,revision:1,previousHash:null,currentId:'a5',profiles:[profile]});
await mkdir(data);
let app, browser, page;
try {
  const profiles=join(data,'profiles');
  await mkdir(join(profiles,'a5'),{recursive:true});
  await mkdir(join(profiles,'.revisions'));
  // The native head read creates its own canonical mirror. JS object key order
  // can differ from Rust's sorted module map for a manually selected profile.
  if (!rollback) await writeFile(join(profiles,'a5/composition.json'),JSON.stringify(profile));
  await writeFile(join(profiles,'.revisions',hash(text)+'.json'),text);
  await writeFile(join(profiles,'current'),hash(text));
  const remote = flash ? 0 : await bind(upstream);
  async function launch(recovery) {
    const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER:join(dir,'browser'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --remote-debugging-address=127.0.0.1 --remote-debugging-port='+debug };
    for (const key of ['FIXTURE_RECOVERY','FIXTURE_PORT','FIXTURE_UPSTREAM','FIXTURE_TOKEN']) delete env[key];
    if (flash) env.TANO_GATEWAY_LIVE='four-public-requests';
    if (recovery) env.FIXTURE_RECOVERY='1';
    else Object.assign(env, { FIXTURE_PORT:String(port), FIXTURE_UPSTREAM:String(remote), FIXTURE_TOKEN:token });
    app=spawn(exe,live||combined||rollback?['--open-folder',folder]:[],{windowsHide:true,cwd:dir,env});
    app.stdout.resume(); app.stderr.resume();
    const endpoint='http://127.0.0.1:'+debug;
    for (let i=0; i<200; i++) {
      if (app.exitCode!==null) throw Error('host exited '+app.exitCode);
      if (await fetch(endpoint+'/json/version').then(r=>r.ok).catch(()=>false)) break;
      await delay(100);
    }
    browser=await chromium.connectOverCDP(endpoint);
    page=browser.contexts()[0].pages()[0] ?? await browser.contexts()[0].waitForEvent('page');
    page.setDefaultTimeout(18000);
    page.on('pageerror',error=>console.error(error.message.slice(0,250)));
  }
  await launch(false);
  if (rollback) {
    const { checkRollback } = await import('./rollback.mjs');
    await checkRollback(page,enableTestWorkspace,folder,data,doc,source);
  } else if (combined) {
    const {active} = await inspectDesktop(page,63);
    console.log('active',active);
    await inference('all suites');
  } else if(live) await agent(page); else await model(page);
  if (process.argv[3] === 'crash') {
    const { crashFixture, reusable } = await import('./crash.mjs');
    await crashFixture(app, port);
    app=browser=page=undefined;
    await launch(true);
    await inspectDesktop(page,32);
    await reusable(port);
    assert.equal(await readFile(join(profiles,'current'),'utf8'),hash(text));
    assert.deepEqual(calls,['a']);
    console.log('restarted without injection, profile intact, no listener or client');
  }
  console.log('passed');
} catch (error) {
  if(page && !flash) console.error((await page.locator('body').innerText({timeout:1000}).catch(()=>'' )).slice(-560));
  throw error;
} finally {
  await browser?.close().catch(()=>{});
  if(app && app.exitCode===null) { const end=once(app,'exit'); app.kill(); await end; }
  meter?.close();
  if (!flash) upstream.close();
  assert.equal(dirname(data),process.env.APPDATA);
  await rename(data,join(dir,'appdata'));
}
