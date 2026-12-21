// SPDX-License-Identifier: Apache-2.0
// A4: user-facing composition on an isolated release host. Only --restore
// re-enables native factory modules in the new fixture. No personal workspace.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { seedDeviceProfile } from '../composition-desktop.mjs';

const { id, exe, digest, runningGateway } = JSON.parse(await readFile(process.argv[2],'utf8'));
const surface = process.argv.includes('--surface');
const retention = process.argv.includes('--retention');
if (retention) {
  assert.ok(!surface && !runningGateway);
  assert.match(id,/^app\.tano\.cold-start-bench\.c6-retention-[a-f0-9-]{36}$/);
} else if (surface) assert.match(id,/^app\.tano\.cold-start-bench\.c6-surface-[a-f0-9-]{36}$/);
else assert.match(id,/^app\.tano\.cold-start-bench\.c6-resources-[a-f0-9-]{36}$/);
assert.equal(exe,resolve('apps/client/src-tauri/target/release/a4-'+id.slice(-12)+'.exe'));
const sha = data => createHash('sha256').update(data).digest('hex');
assert.equal(sha(await readFile(exe)),digest);
const data = join(process.env.APPDATA,id);
const reactivate = process.argv.includes('--verify-reauthorization');
const disabled = reactivate || process.argv.includes('--verify-disabled');
const dir = await mkdtemp(resolve('artifacts/a4-session-'));
const webviewData = join(process.env.LOCALAPPDATA,id,'a4-webview');
const modules = {'tano.browser':true,'tano.terminal':true};
const profile = async () => {
  const head = await readFile(join(data,'profiles/current'),'utf8');
  assert.match(head,/^[a-f0-9]{64}$/);
  const raw = await readFile(join(data,'profiles/.revisions',head+'.json'));
  assert.equal(sha(raw),head);
  const doc = JSON.parse(raw);
  assert.deepEqual(doc.profiles[0].selection.suites,[]);
  return doc;
};
const settingsRoot = join(data,'fixture-workspace');
const restart = process.argv.includes('--restart');
const note = join(settingsRoot, 'note.md');
if (retention) {
  if (!restart) {
    await seedDeviceProfile(data,0,{'tano.workspace':true,'tano.editor.markdown':true});
    await mkdir(settingsRoot);
    await writeFile(note, '# A4 ' + id, {flag:'wx'});
  }
  assert.equal(await readFile(note,'utf8'), '# A4 ' + id);
  assert.equal((await profile()).revision, restart ? 12 : 1);
} else if (surface) {
  const { selection } = await import('./surface.mjs');
  if (!process.argv.includes('--restart') && !process.argv.includes('--restored-restart')) {
    await seedDeviceProfile(data,0,selection);
    if (process.argv.includes('--mirror-conflict')) {
      // Only alter a new disposable fixture, before the host starts.
      const { appendFile } = await import('node:fs/promises');
      await appendFile(join(data,'profiles/cold-start/composition.json'),' ');
    }
  }
  await profile();
} else if (disabled) {
  const current = await profile();
  assert.equal(current.revision,3);
  assert.deepEqual(current.profiles[0].selection.modules,{'tano.browser':false,'tano.terminal':false});
} else if (process.argv.includes('--retry-initial')) {
  const initial = await profile();
  assert.equal(initial.revision,1);
  assert.deepEqual(initial.profiles[0].selection.modules,modules);
} else await seedDeviceProfile(data,0,modules);
const server = createServer();
server.listen(0,'127.0.0.1');
await once(server,'listening');
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const env = Object.fromEntries(['SystemRoot','WINDIR','PATH','USERPROFILE','TEMP','TMP','LOCALAPPDATA','APPDATA','COMSPEC','USERNAME','PATHEXT','HOMEDRIVE','HOMEPATH']
  .map(key=>[key,process.env[key]]).filter(([,value])=>value));
assert.equal(!!runningGateway,process.argv.includes('--running-gateway'));
if (runningGateway) assert.ok(surface && process.argv.includes('--gateway-loss') && process.argv.includes('--generations'));
const probe=runningGateway ? await (await import('./running-gateway.mjs')).gatewayProbe() : undefined;
const app = spawn(exe,retention ? ['--open-folder',settingsRoot] : [],{cwd:dir,windowsHide:true,stdio:'ignore',env:{...env,...probe?.env,
  WEBVIEW2_USER_DATA_FOLDER:webviewData,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port+' --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling'}});
const running = () => app.exitCode===null && app.signalCode===null;
const wait = async (description, test) => {
  const end = Date.now()+22000;
  do {
    if (!running()) throw Error('Host stopped during '+description);
    const value = await Promise.race([test(),delay(9000,undefined,{ref:false}).then(()=>{throw Error('No response: '+description);})]);
    if(value) return value;
    await delay(150);
  } while(Date.now()<end);
  throw Error('Timeout: '+description);
};
let browser;
scenario: try {
  const address = await wait('WebView2',async()=> {
    const res = await fetch('http://127.0.0.1:'+port+'/json/version').catch(()=>null);
    return res?.ok && (await res.json()).webSocketDebuggerUrl;
  });
  browser = await chromium.connectOverCDP(address);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page',{timeout:15000});
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('dialog', async d=>{console.error('Dismissed dialog',d.type(),d.message().slice(0,80));await d.dismiss()});
  page.on('pageerror', e=>errors.push(e.name));
  await page.waitForFunction(()=>window.__TANO_FACTORY_MODULES__?.list().length>0);
  if (retention) {
    const { inspectSettings, inspectStoredSettings, inspectMirror } = await import('./retention-fields.mjs');
    await inspectSettings(page, restart, id.slice(-12));
    if (process.argv.includes('--mirror')) await inspectMirror(page, restart);
    const current = await profile();
    assert.equal(current.revision,12);
    assert.equal(await readFile(note,'utf8'),'# A4 ' + id);
    assert.deepEqual(errors,[]);
    const stored = await inspectStoredSettings(settingsRoot, id.slice(-12));
    console.log(JSON.stringify({digest,revision:current.revision,unchanged:true,errors,...stored}));
    break scenario;
  }
  if (surface) {
    const { checkSurface } = await import('./surface.mjs');
    await checkSurface({page,profile,digest,errors,wait,data,fixturePid:app.pid,gateway:probe});
    break scenario;
  }
  const inspect = ()=>page.evaluate(()=> {
    const api = window.__TANO_FACTORY_MODULES__;
    const list = api.list();
    return {
      active:list.filter(m=>m.active).map(m=>m.id),
      problems:list.filter(m=>['failed','waiting'].includes(m.state)).map(m=>[m.id,m.state]),
      browser:api.points('browser'),terminal:api.points('terminal'),
      leases:window.__releaseResults??[],
      retiredCommands:window.__retiredCommands??[],
    };
  });
  await page.locator('.composition-home').waitFor();
  const initial = await inspect();
  console.error('Initial',JSON.stringify(initial));
  assert.deepEqual(initial.problems,[]);
  for(const key of Object.keys(modules)) assert.equal(initial.active.includes(key),!disabled,key);
  assert.ok(!initial.active.includes('tano.workspace'));
  const children = ()=>page.evaluate(async()=> (await window.__TAURI_INTERNALS__.invoke('plugin:webview|get_all_webviews'))
    .map(item=>item.label).filter(label=>label.startsWith('tano-browser-')));
  assert.deepEqual(await children(),[]);
  const processes = () => JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop';$ids=@(Get-CimInstance Win32_Process -Filter \"ParentProcessId="+app.pid+" AND Name='cmd.exe'\" | Select-Object -ExpandProperty ProcessId);ConvertTo-Json -Compress -InputObject $ids"],
    {windowsHide:true,encoding:'utf8'}));
  assert.deepEqual(processes(),[]);
  if (disabled) {
    assert.deepEqual(initial.browser,[]);
    assert.deepEqual(initial.terminal,[]);
    assert.deepEqual(errors,[]);
    if (!reactivate) {
      console.log(JSON.stringify({digest,disabledAfterRestart:true,initial,childViews:0,terminalChildren:0,errors}));
      break scenario;
    }
    const button = name=>page.getByRole('button',{name,exact:true}).click();
    await button('选择套件与模块');
    await button('单个模块');
    for (const name of ['集成终端','内置浏览器']) {
      await page.locator('label.module').filter({hasText:name+' ·'}).locator('select').selectOption('on');
    }
    await button('预览并应用');
    const preview=await page.getByRole('dialog',{name:'确认组合变更'}).innerText();
    for(const id of Object.keys(modules)) assert.ok(preview.includes(id));
    await button('确认应用');
    // Observe the OS prompt only. Never send an approval to the trusted host.
    await wait('native reauthorization',async()=>execFileSync('powershell.exe',[
      '-NoProfile','-NonInteractive','-Command',
      `Add-Type -AssemblyName UIAutomationClient
       $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, ${app.pid})
       $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)
       foreach ($w in $windows) { if ($w.Current.Name -eq '同页 · 原生模块授权') { Write-Output 'prompt' } }`
    ],{windowsHide:true,encoding:'utf8'}).trim()==='prompt');
    const unchanged=await profile();
    assert.equal(unchanged.revision,3);
    assert.deepEqual(unchanged.profiles[0].selection.modules,{'tano.browser':false,'tano.terminal':false});
    assert.deepEqual(processes(),[]);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({digest,nativeReauthorization:true,revision:unchanged.revision,terminalChildren:0,errors}));
    break scenario;
  }
  await wait('PTY startup',()=>page.evaluate(async ({dir,shell})=>{
    const pinia = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia;
    const term = pinia._s.get('terminal');
    await term.createSession({id:'a4test',cwd:dir,shell});
    return term.sessions.a4test.running;
  },{dir,shell:join(process.env.SystemRoot,'System32/cmd.exe')}));
  const pids = processes();
  assert.equal(pids.length,1);
  const live = () => {
    try { process.kill(pids[0],0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  };
  assert.ok(live());
  console.error('PTY child observed');
  const races = await wait('close during creation',()=>page.evaluate(async ()=>{
    const pinia = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia;
    const web = pinia._s.get('browser');
    const bounds = {x:0,y:0,width:300,height:240};
    const id = 'a4reuse';
    let rejected = 0;
    for (let i=0;i<3;i++) {
      web.prepareSession({id,url:'about:blank'});
      const stale = web.mountWebview(id,bounds,false).then(()=>false,()=>true);
      const closing = web.closeSession(id);
      web.prepareSession({id,url:'about:blank'});
      const replacement = web.mountWebview(id,bounds,false);
      if (await stale) rejected++;
      await closing;
      if (!(await replacement).mounted) throw Error('Missing replacement');
      const children = async ()=>(await window.__TAURI_INTERNALS__.invoke('plugin:webview|get_all_webviews'))
        .filter(item=>item.label.startsWith('tano-browser-'));
      if ((await children()).length!==1) throw Error('Unexpected child count');
      await web.closeSession(id);
      if ((await children()).length!==0) throw Error('Orphan child after close');
    }
    return {rejected};
  }));
  assert.equal(races.rejected,3);
  await wait('blank child startup',()=>page.evaluate(async ()=>{
    const pinia = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia;
    const web = pinia._s.get('browser');
    web.prepareSession({id:'a4web',url:'about:blank'});
    const current = await web.mountWebview('a4web',{x:0,y:0,width:300,height:240},false);
    return current.mounted && current.url==='about:blank';
  }));
  const labels = await children();
  assert.equal(labels.length,1);
  console.error('Blank child observed');
  const click = name=>page.getByRole('button',{name,exact:true}).click();
  const steps=[];
  const order=[['browser','内置浏览器'],['terminal','集成终端']];
  if(process.argv.includes('--terminal-first')) order.reverse();
  for(const [key,name] of order){
    const moduleId='tano.'+key;
    if (process.argv.includes('--last-holder')) {
      const count = await page.evaluate(id=>window.__lastHolder[id](),moduleId);
      assert.equal(count,1);
      const beforeUI = await inspect();
      assert.ok(beforeUI.active.includes(moduleId));
      assert.deepEqual(beforeUI[key],initial[key]);
      assert.ok(beforeUI.retiredCommands.some(([cmd,denied])=>cmd===key+'_list' && denied));
      if (key==='browser') await wait('forced WebView2 eviction',async()=>!(await children()).length);
      else await wait('forced terminal exit',async()=>!live() && processes().length===0);
      assert.equal((await profile()).revision,steps.length+1);
      console.error('Released before UI',key);
    }
    await click(await page.locator('.composition-home').isVisible() ? '选择套件与模块' : '组合');
    await click('单个模块');
    await page.locator('label.module').filter({hasText:name+' ·'}).locator('select').selectOption('off');
    await click('预览并应用');
    const dialog=page.getByRole('dialog',{name:'确认组合变更'});
    assert.ok((await dialog.innerText()).includes(moduleId));
    await click('确认应用');
    await page.locator('.composition-backdrop').waitFor({state:'detached'});
    const observed = await wait('retired '+key, async()=>{
      const state=await inspect();
      return !state.active.includes(moduleId) && state.leases.some(([id,outcome])=>id===moduleId && outcome==='absent') &&
        state.retiredCommands.some(([cmd])=>cmd===key+'_list') && state;
    });
    assert.deepEqual(observed.problems,[]);
    assert.deepEqual(observed[key],[]);
    assert.deepEqual([...initial[key]].sort(),['agentTools','commands','resources','views']);
    assert.ok(observed.retiredCommands.some(([cmd,denied])=>cmd===key+'_list' && denied===true));
    modules[moduleId]=false;
    if (modules['tano.browser']) {
      assert.deepEqual(await children(),labels);
      assert.ok(observed.active.includes('tano.browser'));
    } else await wait('WebView2 destruction',async()=>!(await children()).length);
    if(modules['tano.terminal']) {
      assert.deepEqual(processes(),pids);
      assert.ok(live() && observed.active.includes('tano.terminal'));
    } else await wait('terminal exit',async()=>!live() && processes().length===0);
    const revision = await profile();
    assert.deepEqual(revision.profiles[0].selection.modules,modules);
    assert.equal(revision.revision,steps.length+2);
    steps.push({moduleId,revision:revision.revision,pointsBefore:initial[key],pointsAfter:observed[key],
      renewal:'absent',deniedCommand:key+'_list',terminalAlive:live(),childViews:(await children()).length,terminalChildren:processes().length});
    console.error('Retired',key);
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({digest,initial,races,releasedBeforeUI:process.argv.includes('--last-holder'),childViews:labels.length,terminalChildren:pids.length,steps,errors}));
} finally {
  probe?.close();
  if(running()) {
    try { execFileSync('taskkill',['/F','/T','/PID',String(app.pid)],{windowsHide:true,stdio:'ignore'}); }
    catch { if(running()) app.kill(); }
  }
  await browser?.close().catch(()=>{});
  if (running()) await Promise.race([
    once(app,'exit'),
    delay(5000,undefined,{ref:false}).then(()=>{ throw Error('Fixture did not exit'); }),
  ]);
}
