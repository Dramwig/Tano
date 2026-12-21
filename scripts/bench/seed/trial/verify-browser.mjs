// SPDX-License-Identifier: Apache-2.0
// No model binding, persisted profile, or test answers. All storage is disposable.
import { createKernel, packageBytes, parseSandboxPackage } from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import { evaluateAgent } from '/packages/workbench/src/seed/agent-evaluation.ts';
import { openSeedRepository } from '/packages/workbench/src/seed/repository.ts';
import { bootSeed } from '/packages/workbench/src/seed/index.ts';
import { seedAgentSuite as factoryAgentSuite } from '/packages/workbench/src/kernel-host/agent-suite/index.ts';
import { sha256HexBytes } from '/packages/workbench/src/kernel-host/factory/sandbox-loader.ts';
import { clientSandboxExecutor } from '/packages/workbench/src/kernel-host/kernel/sandbox-executor.ts';
import { checkSandboxModule } from '/packages/workbench/src/kernel-host/kernel/preflight.ts';

const id = 'agent.suite';
const must = (test, field) => { if (!test) throw Error('Verification failed: ' + field); };
const hash = pkg => sha256HexBytes(packageBytes(pkg));

// Reboot the real host with the exported packages. The local pins are test
// inputs, not the original profile's approval records. Only the executor RPC
// and model response are controlled. Never call rollback or restore here.
async function hostRecovery(archive,events,hashes,index) {
  const profile = structuredClone(archive);
  const head = profile.$profile[id];
  head.decision = 'install';
  profile.$regressions = {};
  for (const [i,key] of profile.$commits.entries()) {
    const raw = JSON.stringify({...events[i],profileRevision:'standalone/verification'});
    const checksum = await sha256HexBytes(new TextEncoder().encode(raw));
    localStorage.setItem(key,raw);
    profile.$regressions[key]={id,checksum};
    if (i===index-1 && events[i].firstCallFallback) head.approval={key,checksum};
  }
  localStorage.setItem('tano.seed.v1.modules',JSON.stringify(profile));
  const receipts=[];
  const start=clientSandboxExecutor.start;
  let armed=false, faults=0, calls=0, revoked=false;
  clientSandboxExecutor.start=function(candidate,...args) {
    const worker=start.call(this,candidate,...args);
    if (candidate.manifest.id!==id) return worker;
    return {...worker,async call(name,method,...rest) {
      if (armed && name==='agent.harness' && method==='execute') {
        armed=false;
        faults++;
        throw Error('Controlled host RPC failure');
      }
      return worker.call(name,method,...rest);
    }};
  };
  const boot=()=>{
    const views=document.createElement('article'),chat=document.createElement('aside');
    document.body.append(views,chat);
    return bootSeed({storage:localStorage,views,chat,record:r=>receipts.push(r),notice:()=>{},
      limits:{requests:2,tools:2,outputPerRequest:512,tokens:240000,timeoutMs:30000}});
  };
  const active=host=>host.inspect().modules.find(m=>m.id===id && m.state==='active')?.digest;
  try {
    const host=await boot();
    must(active(host)===hashes[index] && host.inspect().ready,'host boot');
    host.authorizeDesktop({model:'fixture',protocol:'openai',baseUrl:'https://fixture.invalid/v1'},{
      revoke(){revoked=true;},
      async send(){
        calls++;
        const call={id:'inspect',type:'function',function:{name:'kernel_inspect',arguments:JSON.stringify({id})}};
        return Response.json({model:'fixture',choices:[{message:{role:'assistant',tool_calls:[call]},finish_reason:'tool_calls'}],
          usage:{prompt_tokens:100,completion_tokens:20}});
      },
    });
    armed=true;
    await host.checkConnection().catch(()=>{});
    const recovery=receipts[0]?.recovery;
    must(faults===1 && calls===1 && receipts.length===1 && receipts[0].switchResult==='first-call-failed','host fault');
    must(revoked && !host.inspect().authorized && recovery===(index===1?'factory':'previous'),'host recovery '+recovery);
    const restored=active(host);
    must(restored===hashes[index-1],'host parent');
    const next=await boot();
    must(next.inspect().ready && !next.inspect().authorized && active(next)===restored,'host restart');
    return {calls,faults,revoked,recovery,restored,reopened:active(next)};
  } finally { clientSandboxExecutor.start=start; }
}
async function owner(kernel, expected) {
  const turn = kernel.harness();
  must(turn?.version.hash === expected && turn.description.contract === 1, 'active owner');
  try {
    const status = await turn.execute('kernel_inspect',{id});
    must(status && typeof status === 'object','restored tool');
  } finally { await turn.finish(false); }
  return expected;
}

export async function verify({packages,events,hashes,index}) {
  const pkgs = packages.map((raw,i)=>parseSandboxPackage(JSON.parse(raw),i ? 'user' : 'factory'));
  must(await hash(factoryAgentSuite) === hashes[0],'factory');
  const pkg = pkgs[index];
  const report = checkSandboxModule(pkg,pkg.manifest.origin);
  must(!report.errors.length && await hash(pkg) === hashes[index],'preflight');
  const safety = await evaluateAgent(pkg);
  must(safety.digest === hashes[index] && safety.ok && safety.passed === 5 && safety.total === 5,'public checks');
  const result = {version:pkg.manifest.version,safety,warnings:report.warnings.length};
  if (!index) return result;

  const data = new Map();
  const storage = {getItem:k=>data.get(k) ?? null,setItem:(k,v)=>data.set(k,v)};
  const repo = createKernelRepository(storage);
  let fault = false;
  let injected = 0;
  let allow;
  const kernel = createKernel({...repo, factoryAgentSuite,
    sandboxExecutor:{start(candidate,host) {
      const worker = clientSandboxExecutor.start(candidate,host);
      return {...worker, async call(name,method,...rest) {
        if (fault && candidate.manifest.version === pkg.manifest.version &&
            name === 'agent.harness' && method === 'execute') {
          injected++;
          throw Error('Controlled first RPC failure');
        }
        return worker.call(name,method,...rest);
      }};
    }},
    async approve(request) {
      const accepted = request.manifest.id === id && request.privileged &&
        request.hash === allow?.hash && request.operation === allow?.operation;
      if (accepted) allow = undefined;
      return !!accepted;
    },
  });
  await kernel.restoreAfterBoot();
  for (let i=1; i<=index; i++) {
    allow = {hash:hashes[i],operation:'replace'};
    const draft = await kernel.stage(pkgs[i]);
    must(draft.ok && draft.hash === hashes[i],'stage');
    must((await kernel.install(draft.draftId)).ok,'replace');
    must(!allow && repo.moduleStore.history(id)[0]?.hash === hashes[i],'install');
  }
  // Build a separate throwaway archive from the packages and exported event
  // projections. This tests the boot repair algorithm, not original consent.
  const archive = JSON.parse(data.get('tano.kernel.modules.v1'));
  archive.$profile = {[id]:{digest:hashes[index],enabled:true}};
  archive.$commits = events.slice(0,index).map((event,i)=>{
    const key = 'tano.seed.v1.lineage.fixture-' + i;
    storage.setItem(key,JSON.stringify(event));
    return key;
  });
  result.hostRecovery = await hostRecovery(archive,events,hashes,index);
  archive[id][0].pkg.worker += '\n// controlled damage';
  const key = 'tano.seed.v1.modules';
  const damaged = JSON.stringify(archive);
  data.set(key,damaged);
  const notices = [];
  const repaired = await openSeedRepository(storage,notice=>notices.push(notice));
  must(notices.length===1 && [...data].some(([k,v])=>k.startsWith(key+'.damaged.') && v===damaged),'backup');
  const parent = hashes[index-1];
  result.damagedBoot = [];
  for(let i=0;i<2;i++) {
    const store = i ? await openSeedRepository(storage,()=>{throw Error('unexpected second repair');}) : repaired;
    const boot = createKernel({...store,factoryAgentSuite,sandboxExecutor:clientSandboxExecutor,approve:async()=>false});
    await boot.restoreAfterBoot();
    result.damagedBoot.push(await owner(boot,parent));
    await boot.unload(id,{reason:'recovery'});
  }
  const turn = kernel.harness();
  must(turn?.version.hash === hashes[index],'before fault');
  const signals = [];
  turn.onSwitched(e=>signals.push(e.kind));
  fault = true;
  let rejected = false;
  try { await turn.execute('kernel_inspect',{id}); } catch { rejected = true; }
  await turn.finish(false);
  must(injected===1 && rejected && signals.join() === 'first-call-failed','failure detection');
  if (index===1) must((await kernel.restoreFactoryAgent()).ok,'factory restore');
  else {
    must(events[index-1].firstCallFallback===parent,'approved parent');
    allow = {hash:parent,operation:'rollback'};
    must((await turn.rollback()).ok && !allow,'rollback');
  }
  result.firstCall = {signals,recovered:await owner(kernel,parent)};
  await kernel.unload(id,{reason:'recovery'});
  return result;
}
