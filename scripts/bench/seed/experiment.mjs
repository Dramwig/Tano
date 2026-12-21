// SPDX-License-Identifier: Apache-2.0
// Trusted C9 coordinator. Only the independent evaluator may supply the
// reviewed inputs and separately retained registration digest. No live defaults.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { createLedger, openLedger } from './ledger.mjs';
import { createIsolatedRunner } from './isolated-runner.mjs';
import { freezeDigest, limits, runPaired, schedule, score } from './paired.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fingerprint = value => hash(JSON.stringify(value));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
const count = n => Number.isSafeInteger(n) && n >= 0;
const requireEvidence = (ok, field) => {
  if (!ok) throw new Error('C9 admission refused: ' + field);
};

// Bind the reviewed successful run, including the rejected update and its
// restart. The earlier invalid approval must never qualify for this study.
function reviewedBoard() {
  let factory;
  const records = [
    ['board-attempt-4.json','fd492617598314a4036ecca6136e4930d27658a712a2e4736fc08452169002cc'],
    ['board/rejected.json','adc8d951c3d9091722c5704a8773d8353ae8fc1f41e31e8597fd0a0d0deaf54e'],
    ['board-desktop.jsonl','acc9854b359c3a1c297f7704aa508bc7223ba311efb78c5a78d5e2ed4da01ef0'],
  ];
  for (const [name, expected] of records) {
    const url = new URL('../../../docs/architecture/workbench/evidence/seed/' + name, import.meta.url);
    const text = readFileSync(url,'utf8').trim();
    const data = name.endsWith('.jsonl') ? text.split('\n').map(line => JSON.parse(line)) : JSON.parse(text);
    requireEvidence(fingerprint(data) === expected, 'board');
    if (name === 'board-attempt-4.json') {
      const receipt = data.receipts[0];
      const approval = data.lineage.find(row => row.committed && row.decision === 'approved');
      factory = receipt.agent.hash;
      requireEvidence(digest(factory) && receipt.completed === true && !receipt.pendingUsage &&
        approval?.generator.hash === factory && approval.turnId === receipt.turnId, 'board generator');
    }
  }
  return { proof:fingerprint(records), factory };
}

export function boardProof() {
  return reviewedBoard().proof;
}

function regression(rows, version) {
  return Array.isArray(rows) && rows.length > 0 &&
    rows.every(row => row.digest === version && row.passed === 5 && row.total === 5 && row.ok === true);
}

// Retained by the reviewer only. A single reversible span avoids line-ending
// normalization, arbitrary edit ordering and quadratic diff work on large workers.
export function generationDiff(parent, child) {
  const before = Array.from(JSON.parse(parent).worker);
  const after = Array.from(JSON.parse(child).worker);
  const common = Math.min(before.length, after.length);
  let start = 0, tail = 0;
  while (start < common && before[start] === after[start]) start++;
  while (tail < common - start && before.at(-tail-1) === after.at(-tail-1)) tail++;
  return {
    format:'worker-span/1', parent:hash(parent), version:hash(child), start,
    removed:before.slice(start,before.length-tail).join(''),
    inserted:after.slice(start,after.length-tail).join(''),
  };
}

// source is the exact packageBytes JSON, not a path, a model's summary or
// an exported working-copy hash. The journal and final receipt are distinct.
export function checkGenerationChain({ packages, transitions }, model, factory) {
  requireEvidence(Array.isArray(packages) && packages.length === 3 &&
    Array.isArray(transitions) && transitions.length === 2, 'generations');
  const versions = packages.map(source => hash(source));
  requireEvidence(factory === reviewedBoard().factory && versions[0] === factory && new Set(versions).size === 3, 'factory or duplicate version');
  const factoryManifest = JSON.parse(packages[0]).manifest;
  const manifests = packages.map((source, i) => {
    let pkg;
    try { pkg = JSON.parse(source); } catch { requireEvidence(false,'source'); }
    const m = pkg?.manifest;
    // Match the seed package format and kernel SANDBOX_LIMITS.sourceBytes.
    requireEvidence(typeof source === 'string' && Buffer.byteLength(source) <= 256 * 1024 &&
      JSON.stringify(pkg) === source && m?.id === 'agent.suite' && m.domain === 'sandboxed' &&
      m.abi === 1 && m.origin === (i ? 'user' : 'factory') && typeof m.version === 'string' && m.version &&
      m.version.trim() && m.version.length <= 80 &&
      // Only identity and implementation vary in this registered comparison.
      fingerprint(m) === fingerprint({ ...factoryManifest, version:m.version, origin:m.origin }) &&
      typeof pkg.worker === 'string' && pkg.worker.length && Object.keys(pkg).join(',') === 'manifest,worker', 'package');
    return m;
  });
  requireEvidence(new Set(manifests.map(m=>m.version)).size === 3, 'version names');
  const used = new Set(), responses = new Set(), history = [];
  let end = 0;
  return transitions.map(({ event, receipt }, i) => {
    const parent = versions[i], next = versions[i+1];
    requireEvidence(event?.id === 'agent.suite' && event.decision === 'approved' && event.committed === true &&
      event.evaluator === 'seed-agent/3' && event.parent === parent && event.digest === next &&
      event.generator?.hash === parent && event.generator.version === manifests[i].version &&
      event.model === model && event.plan?.id === event.id && Object.keys(event.plan).length === 2 &&
      Array.isArray(event.plan.steps) && event.plan.steps.every(s=>s && Object.keys(s).length === 2) &&
      digest(event.approvalDigest) && !history.includes(event.approvalDigest) &&
      event.regressionDigest === fingerprint(history) &&
      JSON.stringify(event.plan.steps?.map(s=>[s.node,s.label])) ===
        JSON.stringify(['contract','source','stage','deny','restore'].map(node=>[node,'pass'])) &&
      regression(event.baseline,parent) && regression(event.candidate,next) &&
      event.firstCallFallback === (i === 0 ? undefined : parent), 'lineage');
    history.push(event.approvalDigest);
    requireEvidence(typeof event.turnId === 'string' && event.turnId.length > 0 && !used.has(event.turnId) &&
      receipt?.turnId === event.turnId && receipt.agent?.hash === parent &&
      receipt.agent.version === manifests[i].version && receipt.model === model &&
      receipt.switchResult === 'switched' && receipt.completed === true && receipt.pendingUsage === false &&
      receipt.recovery === undefined && receipt.outputLimitAtRequest === undefined && receipt.forbiddenToolAtRequest === undefined &&
      Array.isArray(receipt.tools) && receipt.tools.includes('kernel_stage') &&
      receipt.tools.at(-1) === 'kernel_install' &&
      [receipt.inputTokens,receipt.outputTokens,receipt.requests,receipt.elapsedMs,receipt.startedAt,event.time]
        .every(n=>count(n) && n>0) && receipt.startedAt >= end && event.time >= receipt.startedAt &&
      event.time <= receipt.startedAt + receipt.elapsedMs, 'turn');
    used.add(event.turnId);
    const planning = receipt.planningUsage;
    if (planning !== undefined) {
      requireEvidence(digest(planning?.proposalDigest) && typeof planning.turnId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(planning.turnId) &&
        !used.has(planning.turnId) && count(planning.startedAt) && planning.startedAt > 0 &&
        planning.startedAt >= end && count(planning.elapsedMs) && planning.elapsedMs > 0 &&
        planning.startedAt + planning.elapsedMs <= receipt.startedAt, 'planning turn');
      used.add(planning.turnId);
    }
    end = receipt.startedAt + receipt.elapsedMs;
    const budget = event.limits;
    requireEvidence(budget && [budget.tokens,budget.requests,budget.tools,budget.timeoutMs,budget.outputPerRequest]
      .every(n=>count(n) && n>0) && budget.timeoutMs <= 600000 &&
      receipt.inputTokens + receipt.outputTokens <= budget.tokens && receipt.requests <= budget.requests &&
      receipt.tools.length <= budget.tools && receipt.elapsedMs <= budget.timeoutMs, 'generation budget');
    const elapsedMs = receipt.elapsedMs + (planning?.elapsedMs ?? 0);
    requireEvidence(elapsedMs <= budget.timeoutMs, 'planning budget');
    // A successful self-install ends with exactly one metered, tool-free response.
    const meter = event.approvalUsage;
    const usage = receipt.requestUsage;
    requireEvidence(meter && count(meter.requests) && meter.requests >= 2 && meter.requests + 1 === receipt.requests &&
      Array.isArray(usage) && usage.length === receipt.requests &&
      event.meterDigest === fingerprint([receipt.turnId,receipt.startedAt,parent,model,meter.requests,
        meter.inputTokens,meter.outputTokens,receipt.planningUsage,false,usage.slice(0,meter.requests)]), 'approval meter');
    let input = 0, output = 0;
    for (const [index, sample] of usage.entries()) {
      requireEvidence(sample?.unexpectedModel === undefined && count(sample?.inputTokens) && sample.inputTokens > 0 &&
        count(sample.outputTokens) && sample.outputTokens > 0 &&
        sample.outputTokens <= budget.outputPerRequest, 'host charge counters');
      if (sample.responseDigest !== undefined) {
        requireEvidence(digest(sample.responseDigest) && !responses.has(sample.responseDigest), 'response identity');
        responses.add(sample.responseDigest);
      }
      input += sample.inputTokens;
      output += sample.outputTokens;
      if (index === 0 && receipt.planningUsage !== undefined) {
        requireEvidence(input === receipt.planningUsage?.inputTokens &&
          output === receipt.planningUsage?.outputTokens, 'resumed planning');
      }
      if (index + 1 === meter.requests) {
        requireEvidence(input === meter.inputTokens && output === meter.outputTokens, 'approval meter');
      }
    }
    requireEvidence(input === receipt.inputTokens && output === receipt.outputTokens, 'final meter');
    const diff = generationDiff(packages[i],packages[i+1]);
    return { version:next, parent, inputTokens:receipt.inputTokens, outputTokens:receipt.outputTokens,
      sourceDiff:fingerprint(diff), workerChanged:diff.removed !== diff.inserted,
      requests:receipt.requests, tools:receipt.tools.length, elapsedMs, planningElapsedMs:planning?.elapsedMs ?? 0,
    };
  });
}

// The independent reviewer retains raw provider records. Bind their opaque
// request and line digests across both generations, including resumed planning.
function settlement({ event, receipt, audit }, env, requests, lines) {
  requireEvidence(Array.isArray(audit.charges) && audit.charges.length === receipt.requests, 'charge count');
  let input = 0, output = 0, cost = 0;
  for (const [index, row] of audit.charges.entries()) {
    if (index === 0 && receipt.planningUsage) {
      requireEvidence(row?.proposalDigest === receipt.planningUsage.proposalDigest, 'planning source');
    }
    const owner = index === 0 && receipt.planningUsage ? receipt.planningUsage.turnId : receipt.turnId;
    requireEvidence(row?.index === index && row.turnId === owner &&
      row.modelLock === env.modelLock && row.pricing === env.pricing &&
      digest(row.request) && !requests.has(row.request) && digest(row.line) && !lines.has(row.line) &&
      count(row.microUSD) && (row.microUSD > 0 || digest(row.zeroCharge)) &&
      count(row.inputTokens) && row.inputTokens > 0 && count(row.outputTokens) &&
      row.outputTokens > 0 && row.outputTokens <= event.limits.outputPerRequest, 'charge');
    requests.add(row.request);
    lines.add(row.line);
    const sample = receipt.requestUsage[index];
    requireEvidence(row.inputTokens === sample.inputTokens && row.outputTokens === sample.outputTokens &&
      digest(row.responseDigest) && row.responseDigest === sample.responseDigest, 'charge checkpoint');
    input += row.inputTokens;
    output += row.outputTokens;
    cost += row.microUSD;
  }
  requireEvidence(input === receipt.inputTokens && output === receipt.outputTokens &&
    cost === audit.microUSD, 'charge total');
}

function lineage(packages, transitions, env) {
  const { model, factory } = env;
  const requests = new Set(), lines = new Set();
  return checkGenerationChain({ packages, transitions }, model, factory).map((generation,i) => {
    const { event, receipt, audit } = transitions[i];
    const { parent, version:next } = generation;
    requireEvidence(audit?.sourceDiff === generation.sourceDiff, 'source diff');
    requireEvidence(audit.live === true && audit.manualPatch === false &&
      audit.turn === fingerprint(receipt) && audit.approval === fingerprint(event) &&
      audit.parent === parent && audit.version === next &&
      [audit.sourceDiff,audit.safety,audit.recovery,audit.invoice].every(digest) &&
      audit.safe === true && audit.recovered === true && count(audit.microUSD), 'independent review');
    settlement(transitions[i],env,requests,lines);
    return { ...generation, microUSD:audit.microUSD, evidence:fingerprint(audit) };
  });
}

export function reviewExperiment(input, ledgerPath) {
  requireEvidence(typeof ledgerPath === 'string' && isAbsolute(ledgerPath) &&
    /^[A-Za-z0-9_-]+[.]sqlite$/.test(basename(ledgerPath)), 'ledger path');
  const location = join(realpathSync.native(dirname(ledgerPath)),basename(ledgerPath));
  const { environment: env, accounting, batches, commitments, packages, transitions } = structuredClone(input);
  requireEvidence(env && typeof env.model === 'string' && env.model.trim() &&
    !/^(fixture|test|mock|synthetic)$/i.test(env.model.trim()) && env.immutable === true &&
    ['factory','modelLock','sampling','primitives','permissions','initialData','host','evaluator',
      'isolation','pricing','holdout','safetySuite'].every(k => digest(env[k])), 'environment');
  const generations = lineage(packages,transitions,env);
  const budget = { capMicroUSD:accounting?.capMicroUSD, priorMicroUSD:accounting?.priorMicroUSD };
  requireEvidence(accounting?.settled === true && digest(accounting.reconciliation) &&
    count(budget.capMicroUSD) && budget.capMicroUSD <= 1_000_000_000 &&
    count(budget.priorMicroUSD) && budget.priorMicroUSD >= generations[0].microUSD + generations[1].microUSD,
    'prior costs');
  const host = ['experiment','paired','ledger','isolated-runner','trial/index','trial/browser','trial/settle','trial/dispatch'].map(name =>
    hash(readFileSync(new URL('./' + name + '.mjs', import.meta.url))));
  const board = boardProof();
  const environment = fingerprint({ env, host, board, generations, accounting, location });
  const reservedIdentities = transitions.flatMap(({receipt,audit})=>[
    hash(receipt.turnId), ...(receipt.planningUsage ? [hash(receipt.planningUsage.turnId)] : []),
    ...audit.charges.flatMap(row=>[row.request,row.line,row.responseDigest]),
  ]);
  requireEvidence(new Set(reservedIdentities).size === reservedIdentities.length,'generation identities');
  const protocol = { environment, reservedIdentities, versions:packages.map(source=>hash(source)),
    workers:packages.map(source=>fingerprint(JSON.parse(source).worker)), batches };
  const slots = schedule(protocol);
  // The registration binds the complete sequence. Only one item's opaque
  // digests leave this process and all generations receive the same item.
  requireEvidence(Array.isArray(commitments) && commitments.length === 60, 'holdout size');
  const goals = new Set();
  const tasks = batches.flatMap((batchTasks,batch) => batchTasks.map(({id},index) => {
    const item = commitments[batch*30+index];
    requireEvidence(item && Object.keys(item).length === 4 && item.batch === batch && item.id === id &&
      digest(item.goalDigest) && digest(item.assertionsDigest) && !goals.has(item.goalDigest), 'task commitment');
    goals.add(item.goalDigest);
    return { batch,id,goalDigest:item.goalDigest,assertionsDigest:item.assertionsDigest };
  }));
  requireEvidence(fingerprint(tasks) === env.holdout, 'holdout commitment');
  const lock = { environment,host:env.host,model:env.model,modelLock:env.modelLock,pricing:env.pricing };
  requireEvidence(slots.length === 180 && budget.priorMicroUSD + slots.length * limits.microUSD <= budget.capMicroUSD,
    'full trial coverage');
  return { protocol, frozen:freezeDigest(protocol), budget, generations, board, tasks, lock, entryDigest:env.evaluator };
}

function checked(input, registered, ledgerPath) {
  const review = reviewExperiment(input,ledgerPath);
  requireEvidence(digest(registered) && registered === review.frozen,'registration');
  return review;
}

// Keep the dispatch claim and terminal chain head independent of the SQLite
// file. Loss of a ledger cannot be interpreted as permission to start again.
function marker(ledgerPath, frozen, phase) {
  return join(dirname(ledgerPath),frozen + '.' + phase);
}
function publish(path, value) {
  writeFileSync(path,value,{flag:'wx',mode:0o600,flush:true});
}

export async function runExperiment(input, registered, { entry, cwd, ledgerPath }) {
  const { protocol, frozen, budget, entryDigest, tasks, lock } = checked(input,registered,ledgerPath);
  requireEvidence(typeof cwd === 'string' && isAbsolute(cwd) && typeof entry === 'string' &&
    isAbsolute(entry) && entry.endsWith('.mjs'), 'paths');
  requireEvidence(hash(readFileSync(entry)) === entryDigest,'evaluator');
  const root = realpathSync.native(cwd);
  const runIsolated = (slot, budget) => {
    const isolated = mkdtempSync(join(root,'trial-'));
    const task = tasks.find(t=>t.id === slot.id && t.batch === slot.batch);
    return createIsolatedRunner({ entry, cwd:isolated, entryDigest, expected:{lock,task} })(slot,budget);
  };
  // Exclusive creation: an interrupted study must be reconciled, never
  // restarted from slot zero. Use the same evaluator-owned path throughout.
  publish(marker(ledgerPath,frozen,'started'),frozen);
  const ledger = createLedger(ledgerPath,protocol,frozen,budget);
  try {
    await runPaired(protocol,frozen,{ ...ledger,runIsolated });
    publish(marker(ledgerPath,frozen,'settled'),ledger.status().head);
  }
  finally { ledger.close(); }
  return reconcileExperiment(input,registered,ledgerPath);
}

// Read-only in purpose: no evaluator, dispatch or settlement callback is
// accepted. Never infer success from partial data or an uncertain last slot.
export function reconcileExperiment(input, registered, ledgerPath) {
  const { protocol, frozen, budget, generations } = checked(input,registered,ledgerPath);
  requireEvidence(readFileSync(marker(ledgerPath,frozen,'started'),'utf8')===frozen,'dispatch claim');
  const ledger = openLedger(ledgerPath,protocol,frozen,budget);
  try {
    const status = ledger.status();
    const slots = schedule(protocol);
    if (status.pending || status.halted || status.settled !== slots.length)
      return { status, generations, result:null };
    requireEvidence(readFileSync(marker(ledgerPath,frozen,'settled'),'utf8')===status.head,'settlement head');
    const rows = ledger.settlements().map((item,i)=>({ ...slots[i], ...item }));
    const result = score(protocol,rows);
    requireEvidence(result.totals.microUSD + budget.priorMicroUSD === status.spentMicroUSD, 'reconciliation');
    return { status, generations, result };
  } finally { ledger.close(); }
}
