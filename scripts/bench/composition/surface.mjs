// SPDX-License-Identifier: Apache-2.0
// Withdraw dependents first. --restore re-enables only the 14 known native
// factory bindings in the fresh test process. No sandbox installation.
import { execFileSync } from 'node:child_process';
import { checkExpanded, probeActions } from './expanded-probe.mjs';
import assert from 'node:assert/strict';
import { readFile,readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ids = [
  'browser', 'terminal', 'assistant', 'session', 'agent-harness', 'agent-gateway',
  'model-gateway', 'models-extensions', 'models', 'mail', 'plans', 'graph',
  'templates', 'data-tables', 'attachments', 'git', 'execution', 'ssh', 'import',
  'suggestions', 'ui-tree-inspector', 'objects', 'editor.markdown', 'workspace',
].map(name => 'tano.' + name);
export const selection = Object.fromEntries(ids.map(id => [id, true]));

// Requires resources.mjs to verify the fixture hash and create its profile
// exclusively. Never target an existing product or seed review process.
function enableFixture(pid, id, digest) {
  assert.ok(Number.isSafeInteger(pid) && pid>0);
  assert.ok(ids.includes(id));
  assert.match(digest,/^[0-9a-f]{64}$/);
  const answer = execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
    $ErrorActionPreference='Stop'
    $exe=(Get-Process -Id ${pid}).Path
    $stream=[System.IO.File]::OpenRead($exe)
    try { $hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream)).Replace('-','') }
    finally { $stream.Dispose() }
    if ((Split-Path -Leaf $exe) -notmatch '^a4-[a-f0-9]{12}\\.exe$' -or
        $hash -ne '${digest}') {throw 'fixture identity'}
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class A4Button { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr handle, uint msg, int w, int l); }'
    $root=[Windows.Automation.AutomationElement]::RootElement
    $mine=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,${pid})
    $deadline=[DateTime]::UtcNow.AddSeconds(8)
    while([DateTime]::UtcNow -lt $deadline){
      foreach($win in $root.FindAll([Windows.Automation.TreeScope]::Children,$mine)){
        if ($win.Current.Name -ne '同页 · 原生模块授权'){continue}
        $items=$win.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
        $text=($items|ForEach-Object {$_.Current.Name}) -join ' '
        if(!$text.Contains('作用域：tano.document-workbench:device') -or
          !(($text -split '\\s+') -ccontains '${id}')) {throw 'unexpected module or scope'}
        foreach($part in $items){
          if($part.Current.Name -eq '重新启用' -and $part.Current.ClassName -eq 'CCPushButton'){
            $handle=$part.Current.NativeWindowHandle
            if(!$handle -or $part.Current.ProcessId -ne ${pid}){throw 'unexpected control'}
            if(![A4Button]::PostMessage([IntPtr]$handle,0x00F5,0,0)){throw 'fixture button failed'}
            Write-Output 'enabled'
            exit 0
          }
        }
      }
      Start-Sleep -Milliseconds 100
    }
    throw 'fixture prompt absent'`],{windowsHide:true,encoding:'utf8',timeout:12000});
  assert.equal(answer.trim(),'enabled');
}

export async function checkSurface({ page, profile, digest, errors, wait, data, fixturePid, gateway }) {
  const inspect = () => page.evaluate(async empty => ({
    list: window.__TANO_FACTORY_MODULES__.list(),
    members: window.__activeMembers(),
    expanded: empty || typeof window.__inspectExpanded !== 'function' ? null : await window.__inspectExpanded(),
    tree: empty ? null : await window.__readShell(true),
    leases: window.__releaseResults ?? [],
    commands: window.__retiredCommands ?? [],
  }), restart).then(state => ({ ...state, nodes: state.tree?.ids ?? null }));
  const live = state => state.list.filter(m => m.active || m.deferred).map(m => m.id);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const native = ['browser','terminal','plans','mail','agent-harness','model-gateway','models-extensions',
    'models','agent-gateway','ssh','execution','git','import','workspace'].map(name => 'tano.' + name);
  const withdrawn = [];
  const restore = process.argv.includes('--restore');
  const actions = process.argv.includes('--actions');
  if (actions) assert.ok(restore);
  const history = [];
  if (restore) assert.ok(process.argv.includes('--expanded') && !process.argv.includes('--restart'));
  const expanded = process.argv.includes('--expanded');
  const deniedRefs = [];
  const expandedIds = state => new Set(state.expanded.nodes.map(([id]) => id));
  const check = async (state, count, revision=count+1) => {
    assert.deepEqual(errors, []);
    if (expanded && !restart) checkExpanded(state);
    const visible = expanded && !restart ? expandedIds(state) : new Set();
    const basic = new Set((state.nodes ?? []).map(([key]) => key));
    assert.deepEqual(state.list.filter(m => ['failed','waiting'].includes(m.state)).map(m => m.id), []);
    assert.deepEqual(live(state).filter(id => !['tano.plugins','tano.updates'].includes(id)).sort(), ids.slice(count).sort());
    for (const [point,key] of withdrawn) {
      const ids = point === 'commands' ? ['cmd:'+key] : point === 'navigation' ? ['sidebar:btn:'+key,'sidebar:nav:'+key] : [];
      for (const node of ids) assert.ok(!basic.has(node) && !visible.has(node),node);
      assert.ok(!Object.values(state.members).some(group => group[point]?.includes(key)), point + '/' + key);
    }
    const doc = await profile();
    assert.equal(doc.revision, revision);
    assert.deepEqual(doc.profiles[0].selection.modules, Object.fromEntries(ids.map((id,i) => [id,i >= count])));
    for (const id of ids.slice(0,count)) {
      const group = state.list.find(m => m.id === id).groupId;
      assert.ok(group);
      assert.equal(state.members[group], undefined, id);
      if (!restart) assert.ok(!basic.has('module:' + group) && !visible.has('module:' + group), id);
    }
  };
  const restart = process.argv.includes('--restart');
  await page.locator('.app-shell,.composition-home').first().waitFor();
  if (restart) {
    await page.locator('.composition-home').waitFor();
    await page.getByRole('button', {name:'选择套件与模块'}).waitFor();
    assert.equal(await page.locator('.app-shell').count(),0);
    assert.equal(await page.evaluate(() => typeof window.__readShell),'undefined');
  } else await page.waitForFunction(() => typeof window.__readShell === 'function');
  if (process.argv.includes('--restored-restart')) {
    assert.ok(!restart && !restore && expanded);
    const dir=join(data,'personal/.tano/objects');
    const names=await readdir(dir);
    assert.equal(names.length,1);
    assert.match(names[0],/^[a-f0-9]{6}\.tano\.json$/);
    const file=join(dir,names[0]);
    const raw=await readFile(file);
    const item=JSON.parse(raw);
    assert.match(item.name,/^A4 [\da-f-]{36}$/);
    assert.equal(item.id+'.tano.json',names[0]);
    const revision=['--expire-plans','--git-loss','--gateway-loss'].some(flag=>process.argv.includes(flag)) ? 3 : 1+2*ids.length;
    const result=await page.evaluate(async () => {
      const plans=document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('plans');
      await plans.refreshPersonal();
      return plans.personal.map(p=>[p.object.id,p.object.name]);
    });
    assert.deepEqual(result,[[item.id,item.name]]);
    assert.deepEqual(await readFile(file),raw);
    const state=await inspect();
    await check(state,0,revision);
    assert.deepEqual(state.leases,[]);
    assert.deepEqual(state.commands,[]);
    console.log(JSON.stringify({digest,revision,reopened:live(state).sort(),errors,
      dataHash:createHash('sha256').update(raw).digest('hex'),nodes:state.expanded.total,
      tree:[state.tree.revision,state.expanded.revision],members:Object.keys(state.members).length}));
    return;
  }
  if (restore) await page.evaluate(async () => {
    const stores = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s;
    const plans=stores.get('plans');
    const saved=await plans.createPersonal({name:'A4 '+crypto.randomUUID(),type:'event',
      archived:false,description:'',properties:{checkable:true}});
    window.__checkPlanRestore=async () => {
      const current=stores.get('plans');
      const [old]=await Promise.allSettled([plans.createPersonal({...saved.object,name:'retired'})]);
      await current.refreshPersonal();
      return {fresh:current!==plans,old:old.status,count:current.personal.length,
        intact:current.personal.some(x=>x.object.id===saved.object.id && x.object.name===saved.object.name)};
    };
  });
  const generations=process.argv.includes('--generations');
  const probe = key => page.evaluate(id=>window.__generationChecks[id]('active'),key);
  const initial = {};
  let planFile, dataHash;
  const currentHash = async () => createHash('sha256').update(await readFile(planFile)).digest('hex');
  if (generations) {
    assert.ok(restore);
    const dir=join(data,'personal/.tano/objects');
    const names=await readdir(dir);
    assert.equal(names.length,1);
    assert.match(names[0],/^[a-f0-9]{6}\.tano\.json$/);
    planFile=join(dir,names[0]);
    dataHash=await currentHash();
    for (const key of native) {
      const result=await probe(key);
      assert.equal(result.prior,null);
      assert.ok(Number.isSafeInteger(result.generation));
      initial[key]=result.generation;
    }
    console.log(JSON.stringify({initial,dataHash}));
  }
  let prior = await inspect();
  console.error('initial', live(prior));
  await check(prior, restart ? ids.length : 0);
  if (restart) {
    console.log(JSON.stringify({digest, restart, emptyHome:true, shellMounted:false, treeMounted:false, members:Object.keys(prior.members), live:live(prior), errors}));
    return;
  }
  async function restartModule(id,name) {
    for(const choice of ['off','on']){
      await click('组合');
      await click('单个模块');
      await page.locator('label.module').filter({hasText:name+' ·'}).locator('select').selectOption(choice);
      await click('预览并应用');
      const preview=page.getByRole('dialog',{name:'确认组合变更'});
      assert.ok((await preview.innerText()).includes(id));
      await click('确认应用');
      if(choice==='on') enableFixture(fixturePid,id,digest);
      await page.locator('.composition-backdrop').waitFor({state:'detached',timeout:18000});
      assert.equal((await profile()).revision,choice==='off'?2:3);
    }
    const renewal=await probe(id);
    assert.equal(renewal.prior,initial[id]);
    assert.ok(renewal.generation>renewal.prior);
    return renewal;
  }
  if (process.argv.includes('--gateway-loss')) {
    assert.ok(generations);
    const id='tano.model-gateway';
    const {name,groupId}=prior.list.find(m=>m.id===id);
    const dialog=page.locator('dialog[aria-label="管理模型网关"]');
    await page.evaluate(()=>{
      window.__firstLauncher=window.__gatewayLauncher();
      window.__firstLauncher();
    });
    await dialog.waitFor({state:'visible',timeout:6000});
    await gateway?.begin(wait);
    assert.ok(await page.evaluate(()=>window.__releaseFixture()));
    await dialog.waitFor({state:'detached',timeout:9000});
    await wait('gateway withdrawal',async()=>{
      const state=await inspect();
      return state.list.find(m=>m.id===id)?.state==='disposed' && !state.members[groupId];
    });
    assert.equal((await profile()).revision,1);
    assert.ok(await page.evaluate(()=>!window.__gatewayLauncher()));
    await gateway?.stopped(wait);
    const renewal=await restartModule(id,name);
    assert.equal(await dialog.count(),1);
    await page.evaluate(()=>window.__firstLauncher());
    assert.ok(!await dialog.isVisible());
    await page.evaluate(()=>window.__gatewayLauncher()());
    await dialog.waitFor({state:'visible',timeout:6000});
    const tcp=await gateway?.resume(page,dialog);
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    const restored=await inspect();
    await check(restored,0,3);
    assert.deepEqual(restored.members,prior.members);
    assert.equal(await currentHash(),dataHash);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({digest,renewal,tcp,revoked:true,removed:true,oldIgnored:true,newOpened:true,dataHash,errors}));
    return;
  }
  if (process.argv.includes('--git-loss')) {
    assert.ok(generations);
    const id='tano.git';
    const {name,groupId}=prior.list.find(m=>m.id===id);
    const polls=()=>page.evaluate(()=>window.__gitPolls);
    await page.waitForFunction(()=>window.__gitPolls[0].ticks>0,null,{timeout:42000});
    const before=await polls();
    assert.equal(before.length,1);
    assert.ok(!before[0].cleared);
    assert.ok(await page.evaluate(()=>window.__releaseFixture()));
    const off=await wait('git withdrawal',async()=>{
      const state=await inspect();
      return !live(state).includes(id) && !state.members[groupId] && state;
    });
    assert.equal(off.list.find(m=>m.id===id).state,'disposed');
    assert.equal((await profile()).revision,1);
    const stopped=await polls();
    assert.equal(stopped.length,1);
    assert.ok(stopped[0].cleared && stopped[0].ticks>=before[0].ticks);
    console.log(JSON.stringify({before,stopped}));
    await page.waitForTimeout(31000);
    assert.deepEqual(await polls(),stopped);
    const renewal=await restartModule(id,name);
    await page.waitForFunction(()=>window.__gitPolls[1]?.ticks>0,null,{timeout:42000});
    const resumed=await polls();
    assert.equal(resumed.length,2);
    assert.deepEqual(resumed[0],stopped[0]);
    assert.ok(!resumed[1].cleared);
    const restored=await inspect();
    await check(restored,0,3);
    assert.deepEqual(restored.members,prior.members);
    assert.equal(await currentHash(),dataHash);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({digest,renewal,resumed,dataHash,errors}));
    return;
  }
  if (process.argv.includes('--mail-loss')) {
    assert.ok(generations);
    await page.locator('button.sidebar-navigation-button[aria-label="邮箱"]').click({timeout:8000});
    await page.evaluate(()=>{
      const mail=document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('mail');
      if(!mail.available || mail.accounts.length || mail.composerOpen) throw Error('Expected empty mailbox');
      mail.openComposer();
    });
    const dialog=page.getByRole('dialog',{name:'撰写邮件'});
    const subject=dialog.locator('.mail-composer-subject');
    const body=dialog.locator('textarea');
    await subject.fill('A4 fixture',{timeout:8000});
    await body.fill('Unsent fixture');
    await dialog.locator('input[type=file]').setInputFiles({
      name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('A4')
    });
    const attachment=dialog.getByText('fixture.txt',{exact:true});
    await attachment.waitFor({timeout:5000});
    await page.evaluate(()=>{
      const mail=document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('mail');
      const original=mail.composeSeed;
      mail.openComposer({subject:'Must not replace the open composer'});
      if(!original || original!==mail.composeSeed) throw Error('Editor replaced');
    });
    assert.ok(await page.evaluate(()=>window.__releaseFixture()));
    await dialog.getByText(/邮箱连接已失效/).waitFor({timeout:9000});
    const oldBody=await body.elementHandle();
    await page.evaluate(()=>window.__remountMail());
    await page.waitForFunction(previous=>!previous.isConnected,oldBody,{timeout:8000});
    await oldBody.dispose();
    await dialog.getByText(/邮箱连接已失效/).waitFor({timeout:8000});
    const stale=await inspect();
    const mail=stale.list.find(m=>m.id==='tano.mail');
    assert.equal(mail.state,'failed');
    assert.ok(!live(stale).includes(mail.id));
    assert.deepEqual(stale.members[mail.groupId].buffers,['mail.composer']);
    assert.equal(await subject.inputValue(),'A4 fixture');
    assert.equal(await body.inputValue(),'Unsent fixture');
    assert.ok(await attachment.isVisible());
    for(const name of ['发送邮件','存为本机草稿']) assert.ok(await dialog.getByRole('button',{name}).isDisabled());
    await dialog.getByRole('button',{name:'关闭'}).click();
    await dialog.waitFor({state:'detached'});
    const id='tano.mail';
    const {name}=prior.list.find(m=>m.id===id);
    await click('组合');
    await click('单个模块');
    await page.locator('label.module').filter({hasText:name+' ·'}).locator('select').selectOption('off');
    await click('预览并应用');
    const preview=page.getByRole('dialog',{name:'确认组合变更'});
    assert.ok((await preview.innerText()).includes(id));
    await click('确认应用');
    await page.locator('.composition-backdrop').waitFor({state:'detached',timeout:15000});
    const stopped=await inspect();
    assert.ok(!live(stopped).includes(id));
    assert.equal(stopped.members[mail.groupId],undefined);
    assert.equal(stopped.list.find(m=>m.id===id).state,'disposed');
    assert.equal((await profile()).revision,2);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({digest,generation:initial[id],revoked:true,editorRetained:true,
      sameEditor:true,viewRemounted:true,attachmentVisible:true,saveAndSendDisabled:true,offAfterClose:true,errors}));
    return;
  }
  if (process.argv.includes('--expire-plans')) {
    assert.ok(generations);
    const id='tano.plans';
    const {name,groupId}=prior.list.find(m=>m.id===id);
    const timing=await page.evaluate(()=>{
      window.__oldPlanProbe=window.__generationChecks['tano.plans'];
      return window.__planDelay;
    });
    assert.equal(timing.ttl,300000);
    assert.equal(timing.generation,initial[id]);
    const sample=()=>page.evaluate(()=>({
      elapsed:Math.round(performance.now()-window.__planDelay.start),
      clocks:window.__planClocks,
      denied:window.__expiredRenewal,
      release:window.__expiredRelease,
      active:window.__TANO_FACTORY_MODULES__.list().find(m=>m.id==='tano.plans')?.active,
    }));
    const initialSample=await sample();
    assert.equal(initialSample.clocks.length,3);
    console.log(JSON.stringify({digest,timing,initialSample}));
    // The initial positive check renewed the lease once. Make sure it ran
    // well before the ten-second grace period at the end of the test.
    assert.ok(initialSample.elapsed<5000);
    for(let i=0;i<5;i++){
      await page.waitForTimeout(60000);
      const current=await sample();
      console.log(JSON.stringify({minute:i+1,sample:current}));
      if(i<4) {
        assert.equal(current.active,true);
        assert.equal(current.clocks.length,3);
        assert.ok(current.clocks.every(t=>!t.cleared && t.ticks>0));
        assert.equal(current.denied,undefined);
      }
    }
    const lost=await wait('native plan expiry',async()=>{
      const state=await inspect();
      return !live(state).includes(id) && !state.members[groupId] && state;
    });
    const expiry=await sample();
    const former=()=>page.evaluate(()=>window.__oldPlanProbe('expired'));
    const stale=await former();
    console.log(JSON.stringify({expiry,stale,state:lost.list.find(m=>m.id===id)?.state,errors}));
    assert.ok(expiry.denied.absent && expiry.denied.elapsed>=timing.ttl);
    assert.ok(['absent','success'].includes(expiry.release));
    assert.ok(expiry.elapsed>=timing.ttl && expiry.clocks.every(t=>t.cleared && t.ticks>0));
    assert.deepEqual(stale,{generation:timing.generation,renew:true,ipc:true});
    assert.ok(!expandedIds(lost).has('module:'+groupId));
    assert.equal((await profile()).revision,1);
    assert.equal(await currentHash(),dataHash);
    for (const choice of ['off','on']) {
      await click('组合');
      await click('单个模块');
      await page.locator('label.module').filter({hasText:name+' ·'}).locator('select').selectOption(choice);
      await click('预览并应用');
      const preview=page.getByRole('dialog',{name:'确认组合变更'});
      assert.ok((await preview.innerText()).includes(id));
      await click('确认应用');
      if(choice==='on') enableFixture(fixturePid,id,digest);
      await page.locator('.composition-backdrop').waitFor({state:'detached',timeout:18000});
      const saved=await profile();
      assert.equal(saved.revision,choice==='off'?2:3);
      assert.equal(saved.profiles[0].selection.modules[id],choice==='on');
    }
    const renewal=await probe(id);
    assert.equal(renewal.prior,timing.generation);
    assert.ok(renewal.generation>renewal.prior);
    assert.deepEqual(await former(),stale);
    const plan=await page.evaluate(()=>window.__checkPlanRestore());
    assert.deepEqual(plan,{fresh:true,old:'rejected',count:1,intact:true});
    const restored=await inspect();
    await check(restored,0,3);
    assert.deepEqual(restored.members,prior.members);
    const after=await sample();
    assert.equal(after.clocks.length,6);
    assert.deepEqual(after.clocks.slice(0,3),expiry.clocks);
    assert.ok(after.clocks.slice(3).every(t=>!t.cleared));
    assert.equal(await currentHash(),dataHash);
    console.log(JSON.stringify({after,renewal,plan,dataHash,errors}));
    return;
  }
  const dialogs = new Map([
    ['tano.models','models.connection'], ['tano.agent-harness','agent-harness.gateway'],
  ]);
  const checkDialogs = process.argv.includes('--models-command');
  const checkTools = process.argv.includes('--tools');
  if (checkTools) {
    assert.ok(actions);
    const inventory = await page.evaluate(() => window.__retainTools());
    assert.deepEqual(inventory, ['browser.close','browser.list','browser.navigate','browser.open',
      'execution','terminal.create','terminal.list','terminal.read','terminal.write']);
  }
  const verifyTools = async (keys, restored) => {
    if (!checkTools || !keys?.length) return;
    const rejected = await page.evaluate(([ids, active]) => window.__verifyTools(ids, active), [keys, restored]);
    assert.deepEqual(rejected, keys);
    return rejected;
  };
  if (checkDialogs) {
    assert.ok(restore);
    await page.evaluate(keys => {
      window.__oldLaunchers = Object.fromEntries(keys.map(key => [key,window.__modelLauncher(key)]));
      if (keys.some(key => typeof window.__oldLaunchers[key] !== 'function')) throw Error('Missing command');
    }, [...dialogs.values()]);
  }
  for (const [index,id] of ids.entries()) {
    const { name, groupId } = prior.list.find(m => m.id === id);
    const registered = prior.members[groupId] ?? {};
    if (restore) history.push({prior,name,withdrawnCount:withdrawn.length,tools:registered.agentTools});
    if (prior.members[groupId]) assert.ok(prior.nodes.some(([key]) => key === 'module:' + groupId), id);
    console.error('stopping', id);
    await click(await page.locator('.composition-home').isVisible() ? '选择套件与模块' : '组合');
    await click('单个模块');
    await page.locator('label.module').filter({hasText:name+' ·'}).locator('select').selectOption('off');
    await click('预览并应用');
    const dialog = page.getByRole('dialog',{name:'确认组合变更'});
    assert.ok((await dialog.innerText()).includes(id));
    await click('确认应用');
    if (process.argv.includes('--mirror-conflict')) {
      await page.locator('.composition-backdrop [role=alert]').filter({hasText:'档案镜像存在外部修改'}).waitFor();
      const state = await inspect();
      await check(state,0);
      assert.deepEqual(state.members,prior.members);
      assert.deepEqual(state.leases,[]);
      assert.deepEqual(state.commands,[]);
      const dir = join(data,'profiles');
      const mirror = await readFile(join(dir,'cold-start/composition.json'),'utf8');
      assert.equal(mirror,JSON.stringify((await profile()).profiles[0])+' ');
      const conflicts = await readdir(join(dir,'.conflicts'));
      assert.equal(conflicts.length,1);
      const [hash] = conflicts;
      assert.match(hash,/^[a-f0-9]{64}$/);
      const bytes = await readFile(join(dir,'.revisions',hash+'.json'));
      assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
      assert.equal(JSON.parse(bytes).profiles[0].selection.modules[id],false);
      console.log(JSON.stringify({digest,conflict:hash,id,retained:live(state),leases:state.leases,errors}));
      return;
    }
    await page.locator('.composition-backdrop').waitFor({state:'detached',timeout:18000}).catch(async error => {
      console.error('Reason',await page.evaluate(() => window.__profileFailure));
      console.error('Dialog', (await page.locator('body').innerText()).slice(-640), errors);
      throw error;
    });
    const expected = ids.slice(0,index+1).filter(key => native.includes(key));
    const off = await wait('release ' + id, async () => {
      const state = await inspect();
      return state.leases.length >= expected.length && state.commands.length >= Math.min(index+1,2) && state;
    });
    assert.deepEqual(off.leases,expected.map(key => [key,'absent']));
    const commands = [['browser_list',true],['terminal_list',true]].slice(0,index+1);
    assert.deepEqual(off.commands, commands);
    for (const [point,items] of Object.entries(registered)) {
      for (const key of items) withdrawn.push([point,key]);
    }
    await check(off,index+1);
    if (generations) assert.equal(await currentHash(),dataHash);
    const remaining = new Set(off.nodes.map(([key]) => key));
    let coverage;
    if (expanded) {
      const current = expandedIds(off);
      const retired = prior.expanded.nodes.filter(([key]) => !current.has(key));
      for (const [key,ref] of retired) {
        const code = await page.evaluate(([token,revision]) => window.__checkOldRef(token,revision),
          [ref,prior.expanded.revision]);
        assert.equal(code,'stale_revision',key);
        deniedRefs.push([ref,prior.expanded.revision]);
      }
      coverage = { revisions:[prior,off].map(s => [s.tree.revision,s.expanded.revision]), expandedCounts:[prior.expanded.total,off.expanded.total], stale:retired.length };
      if (actions) {
        history[index].retired = retired;
        coverage.retired = retired;
        coverage.before = prior.expanded.nodes.map(([key]) => key);
        coverage.during = off.expanded.nodes.map(([key]) => key);
        coverage.duringOff = await probeActions(page, retired, prior.expanded.revision);
      }
    }
    const removed = prior.nodes.filter(([key]) => !remaining.has(key));
    const retiredTools = await verifyTools(registered.agentTools, false);
    console.log(JSON.stringify({id,registered,removed,coverage,retiredTools,released:off.leases.length,counts:[prior.nodes.length,off.nodes.length]}));
    prior = off;
  }
  assert.ok(withdrawn.some(([point,key])=>point==='buffers' && key==='mail.composer'));
  assert.equal(withdrawn.length,142);
  const final = await wait('lease checks', async () => {
    const state = await inspect();
    return state.commands.length === 2 && state.leases.length >= native.length && state;
  });
  assert.deepEqual(final.leases.map(([id]) => id).sort(),native.sort());
  assert.ok(final.leases.every(([,result]) => result === 'absent'));
  assert.deepEqual(final.commands.sort(), [['browser_list',true],['terminal_list',true]]);
  await check(final,ids.length);
  for (const [ref, revision] of deniedRefs) {
    assert.equal(await page.evaluate(([token,rev]) => window.__checkOldRef(token,rev),[ref,revision]),'stale_revision');
  }
  if (restore) {
    const canonical = state => state.expanded.nodes.map(([key,,...actions]) => JSON.stringify([key,...actions])).sort();
    for (let i=ids.length-1;i>=0;i--) {
      const id=ids[i];
      const {prior:before,name,withdrawnCount}=history[i];
      console.error('restoring',id);
      await click(await page.locator('.composition-home').isVisible() ? '选择套件与模块' : '组合');
      await click('单个模块');
      await page.locator('label.module').filter({hasText:name+' ·'}).locator('select').selectOption('on');
      await click('预览并应用');
      assert.ok((await page.getByRole('dialog',{name:'确认组合变更'}).innerText()).includes(id));
      await click('确认应用');
      if (native.includes(id)) {
        try { enableFixture(fixturePid,id,digest); }
        catch (error) {
          const alerts = await page.locator('.composition-backdrop [role=alert]').allTextContents();
          console.error('Restore failed',id,alerts,await page.evaluate(() => window.__profileFailure),errors);
          throw error;
        }
      }
      await page.locator('.composition-backdrop').waitFor({state:'detached',timeout:18000});
      const restored=await inspect();
      withdrawn.length=withdrawnCount;
      const revision=1+2*ids.length-i;
      await check(restored,i,revision);
      assert.deepEqual(restored.members,before.members);
      assert.deepEqual(canonical(restored),canonical(before));
      const afterRestore = actions ? await probeActions(page, history[i].retired, before.expanded.revision) : undefined;
      const oldLease = native.includes(id) ? await page.evaluate(key=>window.__retiredProbe[key](),id) : null;
      if (native.includes(id)) assert.equal(oldLease,'absent');
      let renewal;
      if (generations) {
        assert.equal(await currentHash(),dataHash);
        if(native.includes(id)){
          renewal=await probe(id);
          assert.equal(renewal.prior,initial[id]);
          assert.ok(renewal.generation>renewal.prior);
          assert.equal(renewal.sessions,['tano.terminal','tano.browser'].includes(id)?0:null);
        }
      }
      if (checkDialogs && dialogs.has(id)) {
        const key=dialogs.get(id);
        const dialog=page.locator('dialog[open]');
        await page.evaluate(key=>window.__oldLaunchers[key](),key);
        assert.equal(await dialog.count(),0);
        await page.evaluate(key=>window.__modelLauncher(key)(),key);
        await dialog.waitFor({timeout:5000});
        await dialog.getByRole('button',{name:'关闭',exact:true}).click({timeout:5000});
        await dialog.waitFor({state:'hidden',timeout:5000});
        console.log(JSON.stringify({key,oldOpened:false,currentOpened:true}));
      }
      const plan=id==='tano.plans'?await page.evaluate(()=>window.__checkPlanRestore()):undefined;
      if (plan) assert.deepEqual(plan,{fresh:true,old:'rejected',count:1,intact:true});
      const retiredTools = await verifyTools(history[i].tools, true);
      console.log(JSON.stringify({restored:id,revision,oldLease,plan,renewal,afterRestore,retiredTools,nodes:restored.expanded.total,
        tree:[restored.tree.revision,restored.expanded.revision],members:Object.keys(restored.members).length}));
    }
    for (const [ref,revision] of deniedRefs) {
      assert.equal(await page.evaluate(([token,rev])=>window.__checkOldRef(token,rev),[ref,revision]),'stale_revision');
    }
  }
  assert.deepEqual(errors, []);
  if (generations) assert.equal(await currentHash(),dataHash);
  console.log(JSON.stringify({digest,dataHash,leases:final.leases,commands:final.commands,errors,staleAtEnd:deniedRefs.length}));
}
