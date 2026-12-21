// SPDX-License-Identifier: Apache-2.0
import { checkExpanded, probeActions } from './expanded-probe.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

// Persist through the production editor and plans store. Keep the bytes in
// the disposable page and compare across withdrawal, restoration and reload.
async function retentionProbe(page) {
  const marker='retention'+randomUUID().replaceAll('-','');
  const editor=page.locator('.ProseMirror:visible').first();
  const content=()=>page.evaluate(()=>{
    const root=document.querySelector('#app[data-v-app], #app > [data-v-app]');
    const store=root.__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.documents.find(doc=>doc.id===store.activeId).content;
  });
  await page.waitForFunction(()=>Object.keys(localStorage).some(key=>
    key.startsWith('tano.demo.markdown.') && localStorage.getItem(key).includes('浏览器模拟')));
  const beforeEdit=await content();
  const headings=()=>editor.locator('h1,h2,h3,h4,h5,h6').allTextContents();
  const outline=await headings();
  await editor.locator(':scope > p').last().click();
  // Allow deferred focus and scroll restoration to settle before moving.
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  await page.keyboard.press('Control+End');
  await page.waitForFunction(async ()=>{
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
    const selection=window.getSelection();
    if (!selection?.isCollapsed || !selection.focusNode) return false;
    const last=document.activeElement?.querySelector(':scope > p:last-child');
    if (!last?.contains(selection.focusNode)) return false;
    const range=document.createRange();
    range.selectNodeContents(last);
    range.setStart(selection.focusNode,selection.focusOffset);
    return !range.toString().length;
  },undefined,{timeout:5000});
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(marker);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(value=>Object.keys(localStorage).some(k=>
    /^tano\.demo\.(v2|markdown\.[a-z-]+\.v1)$/.test(k) && localStorage.getItem(k).includes(value)),marker);
  const savedText=await content();
  assert.deepEqual(await headings(),outline);
  // Initial ProseMirror save aligns Markdown tables and normalizes empty
  // separator lines. After this point every comparison includes all bytes.
  const lines=text=>text.split('\n').filter(line=>line!=='').map(line=>line.startsWith('|')
    ? line.split('|').map(cell=>cell.trim().replace(/^-{3,}$/,'---')).join('|') : line);
  assert.deepEqual(lines(savedText),[...lines(beforeEdit),marker]);
  const event=await page.evaluate(async name=>{
    const store=window.__planStore();
    const result=await store.createPersonal({type:'event',archived:false,description:'',properties:{checkable:true},name});
    return result.object.id;
  },marker);
  const conversation=process.argv.includes('--sessions');
  const ready=()=>page.waitForFunction(()=>{
    const runner=window.__assistantStore();
    return runner?.demo && !runner.loading && runner.connectionId;
  },undefined,{timeout:12000});
  let session;
  if (conversation) {
    await ready();
    session=await page.evaluate(async marker=>{
      const runner=window.__assistantStore();
      runner.newSession();
      runner.open();
      await runner.reloadModels();
      await runner.selectModel(runner.models[0]);
      runner.prompt='仅分析，不要修改文档。'+marker;
      await runner.send();
      await runner.settle();
      if (runner.session?.messages.at(-1)?.state!=='completed') {
        throw Error('demo assistant did not finish: '+runner.error);
      }
      runner.opened=false;
      return runner.session.id;
    },marker);
    assert.ok(session);
  }
  const snapshot=()=>page.evaluate(({marker,conversation})=>{
    const keys=Object.keys(localStorage).filter(k=>k==='tano.personal-plans.v1' ||
      (conversation && k==='tano.assistant-demo.v1') ||
      /^tano\.demo\.(v2|markdown\.[a-z-]+\.v1)$/.test(k)).sort();
    return Object.fromEntries(keys.map(key=>{
      const value=localStorage.getItem(key);
      if (!value.includes(marker)) throw Error('missing marker in '+key);
      return [key,JSON.parse(value)];
    }));
  },{marker,conversation});
  const original=await snapshot();
  assert.equal(Object.keys(original).length,conversation ? 3 : 2);
  return async (phase,active,currentPage=page)=>{
    page=currentPage;
    const saved=await snapshot();
    assert.deepEqual(saved,original,phase);
    if (active) {
      if (conversation) {
        await ready();
        const actual=await page.evaluate(id=>window.__assistantStore().sessions.find(s=>s.id===id),session);
        assert.ok(actual,phase);
        assert.deepEqual(JSON.parse(JSON.stringify(actual)),
          original['tano.assistant-demo.v1'].find(s=>s.id===session),phase);
      }
      await page.waitForFunction(value=>Array.from(document.querySelectorAll('.ProseMirror')).some(el=>
        el.getClientRects().length && el.textContent.includes(value)),marker,{timeout:10000});
      assert.equal(await content(),savedText,phase);
      assert.ok(await page.evaluate(async ({event,marker})=>{
        const store=window.__planStore();
        await store.refreshPersonal();
        return store.personal.some(p=>p.object.id===event && p.object.name===marker);
      },{event,marker}),phase);
    }
    const digests=conversation ? Object.fromEntries(Object.entries(saved).map(([key,value])=>
      [key,createHash('sha256').update(JSON.stringify(value)).digest('hex')])) : undefined;
    console.log(JSON.stringify({phase,unchanged:Object.keys(original).length,active,digests}));
  };
}

export async function inspectModules(page, click, restart) {
  const retain=process.argv.includes('--preserve') ? await retentionProbe(page) : undefined;
  const inspect = () => page.evaluate(async () => ({
    intervals: window.__activeIntervals?.(),
    modules: window.__TANO_FACTORY_MODULES__.list(),
    members: window.__activeMembers(),
    tree: await window.__readShell(true),
    expanded: await window.__inspectExpanded(),
  }));
  const observe=process.argv.includes('--ticks');
  if (observe) assert.ok(process.argv.includes('--intervals'));
  const ticks=()=>page.evaluate(()=>window.__intervalTicks());
  async function measure(id,stage,active,stopped) {
    const ms=Math.max(...active.concat(stopped).map(t=>t.delay))+1000;
    const start=Date.now();
    const before=await ticks();
    await new Promise(resolve=>setTimeout(resolve,ms));
    const after=await ticks();
    const observed=active.concat(stopped).map(t=>({...t,active:active.includes(t),
      before:before[t.handle],after:after[t.handle]}));
    console.log(JSON.stringify({id,stage,elapsed:Date.now()-start,observed}));
    for (const row of observed) {
      assert.ok(Number.isSafeInteger(row.before) && Number.isSafeInteger(row.after));
      assert.ok(row.active ? row.after>row.before : row.after===row.before, row.source);
    }
    return after;
  }
  const baseline = await inspect();
  checkExpanded(baseline);
  if (process.argv.includes('--intervals')) {
    for (const id of ['tano.plans', 'tano.agent-harness', 'tano.models']) {
      assert.ok(baseline.modules.some(m => m.id === id && m.active), id);
    }
  }
  const cases = baseline.modules.filter(m =>
    (m.active || m.deferred) && m.domain === 'trusted' && m.id !== 'tano.plugins');
  assert.ok(cases.length >= 15);
  cases.sort((a, b) => Number(a.id === 'tano.workspace') - Number(b.id === 'tano.workspace'));
  const ids = state => state.tree.ids.map(([name]) => name);
  const tree = state => state.tree.ids.map(item => JSON.stringify(item)).sort();
  const delta = (a,b) => ids(a).filter(id => !ids(b).includes(id));
  for (const entry of cases) {
    const { id, groupId, name } = entry;
    console.error('checking', id);
    const prior = await inspect();
    const registered = prior.members[groupId] ?? {};
    const change = async choice => {
      await click('组合');
      await click('单个模块');
      const select = page.locator('label.module').filter({ hasText: name + ' ·' }).locator('select');
      const previous = await select.inputValue({ timeout: 6000 });
      await select.selectOption(choice, {timeout: 6000});
      await click('预览并应用');
      await click('确认应用');
      await page.locator('.composition-backdrop').waitFor({ state: 'detached', timeout: 12000 });
      return previous;
    };
    checkExpanded(prior);
    const timed = observe && ['tano.plans','tano.agent-harness','tano.models'].includes(id);
    const affected=state=>state.intervals.filter(t=>t.source.startsWith(id==='tano.plans'?'plans/':'assistant/'));
    const old=timed ? affected(prior) : [];
    if (timed) await measure(id,'before',old,[]);
    const previous = await change('off');
    const off = await inspect();
    await retain?.(id+'.off',false);
    checkExpanded(off);
    const status = state => state.modules.find(item => item.id === id);
    assert.ok(!status(off).active && !status(off).deferred, id);
    assert.equal(off.members[groupId], undefined, id);
    assert.ok(!ids(off).includes('module:' + groupId), id);
    if (prior.members[groupId]) assert.ok(ids(prior).includes('module:' + groupId), id);
    for (const key of registered.commands ?? []) assert.ok(!ids(off).includes('cmd:' + key), key);
    for (const key of registered.navigation ?? []) {
      assert.ok(!ids(off).includes('sidebar:nav:' + key), key);
      assert.ok(!ids(off).includes('sidebar:btn:' + key), key);
    }
    const remaining = new Set(off.expanded.nodes.map(([key]) => key));
    const retired = prior.expanded.nodes.filter(([key]) => !remaining.has(key));
    const actions = process.argv.includes('--actions');
    const duringOff = actions ? await probeActions(page, retired, prior.expanded.revision) : undefined;
    const stopped=timed ? await measure(id,'off',[],old) : null;
    await change(previous);
    const restored = await inspect();
    await retain?.(id+'.restored',true);
    assert.ok(status(restored).active || status(restored).deferred, id);
    assert.deepEqual(restored.members[groupId] ?? {}, registered, id);
    assert.deepEqual(restored.modules.filter(m => ['waiting','failed'].includes(m.state)).map(m => m.id), []);
    checkExpanded(restored);
    if (process.argv.includes('--intervals')) checkIntervals(id, prior, off, restored);
    if (timed) {
      const after=await measure(id,'restored',affected(restored),old);
      for (const timer of old) assert.equal(after[timer.handle],stopped[timer.handle]);
    }
    const expanded = state => state.expanded.nodes.map(([id,,...actions]) => [id,...actions]).sort();
    const afterRestore = actions ? await probeActions(page, retired, prior.expanded.revision) : undefined;
    const moduleId = 'module:' + groupId;
    assert.ok(!remaining.has(moduleId));
    for (const key of registered.commands ?? []) assert.ok(!remaining.has('cmd:' + key), key);
    for (const key of registered.navigation ?? []) {
      assert.ok(!remaining.has('sidebar:nav:' + key), key);
      assert.ok(!remaining.has('sidebar:btn:' + key), key);
    }
    const receipts=[];
    for (const [key,ref] of retired) {
      const code=await page.evaluate(([ref,rev])=>window.__checkOldRef(ref,rev),[ref,prior.expanded.revision]);
      assert.equal(code,'stale_revision',key);
      receipts.push({key,ref,code});
    }
    assert.deepEqual(expanded(restored), expanded(prior),id);
    const removed = delta(prior, off);
    const missing = delta(prior, restored);
    console.log(JSON.stringify({id, previous, registered, removed, missing,
      ...(actions && {retired, duringOff, afterRestore}),
      ...(process.argv.includes('--receipts') && {
        before:prior.expanded.nodes.map(([key])=>key),during:off.expanded.nodes.map(([key])=>key),
        after:restored.expanded.nodes.map(([key])=>key),receipts,
      }),
      revisions:[prior,off,restored].map(s => [s.tree.revision,s.expanded.revision]),
      intervals:prior.intervals && [prior,off,restored].map(s => s.intervals),
      expandedCounts:[prior,off,restored].map(state => state.expanded.total), staleAfterRestore:retired.length,
      counts:[prior,off,restored].map(state => state.tree.ids.length)}));
    assert.deepEqual(tree(restored), tree(prior), id);
    assert.deepEqual(restored.members, prior.members, id);
  }
  if (retain) {
    await page.reload();
    await page.locator('.ProseMirror:visible').first().waitFor({timeout:60000});
    await retain('reopened',true);
    if (restart) {
      const next=await restart();
      await next.locator('.ProseMirror:visible').first().waitFor({timeout:60000});
      await retain('processRestart',true,next);
    }
  }
}

// Agent inbox polling belongs to the harness, even when the chat view is off.
function checkIntervals(id, prior, off, restored) {
  const plans = ['plans/state/store.ts:15000','plans/sync/store.ts:60000','plans/distro/contribution.ts:60000'];
  const inbox = ['assistant/agents/agent-controller.ts:2000'];
  const all = [...plans, ...inbox].sort();
  const retired = id === 'tano.plans' ? plans :
    ['tano.agent-harness', 'tano.models'].includes(id) ? inbox : [];
  const key = task => task.source + ':' + task.delay;
  assert.deepEqual(prior.intervals.map(key).sort(), all, id);
  assert.deepEqual(restored.intervals.map(key).sort(), all, id);
  const kept = prior.intervals.filter(task => !retired.includes(key(task)));
  assert.deepEqual(off.intervals, kept, id);
  assert.deepEqual(restored.intervals.filter(task => !retired.includes(key(task))), kept, id);
  for (const old of prior.intervals.filter(task => retired.includes(key(task)))) {
    assert.ok(!restored.intervals.some(task => task.handle === old.handle), old.source);
  }
}
