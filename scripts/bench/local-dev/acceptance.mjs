// SPDX-License-Identifier: Apache-2.0
// Offline preflight only. Never print input, load evaluator code or start work.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { reviewExperiment } from '../seed/experiment.mjs';

const root = realpathSync(fileURLToPath(new URL('../../../',import.meta.url)));
const template = parseEnv(readFileSync(new URL('acceptance.example.env',import.meta.url),'utf8'));
function check(ok) {
  if (!ok) throw Error('检查未通过');
}
export function parseSettings(text) {
  const settings = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    check(match && Object.hasOwn(template,match[1]) && !Object.hasOwn(settings,match[1]));
    settings[match[1]]=match[2].trim();
  }
  check(Object.keys(settings).length===Object.keys(template).length);
  check(/^(?:0|[1-9]\d{0,3})(?:\.\d{1,6})?$/.test(settings.C9_CAP_USD));
  for (const [key,value] of Object.entries(settings)) {
    if (!value || !key.endsWith('_URL')) continue;
    const url = URL.parse(value);
    check(url?.protocol==='https:' && !url.username && !url.password);
  }
  return settings;
}

function external(path,kind) {
  check(isAbsolute(path));
  const actual=realpathSync.native(path);
  const rel=relative(root,actual);
  check(isAbsolute(rel) || rel==='..' || rel.startsWith('..'+sep));
  const stat=lstatSync(path);
  check(kind==='directory' ? stat.isDirectory() : stat.isFile() && stat.size<=16*1024*1024);
  return actual;
}

export function preflight(settings) {
  // Reference URLs are optional. The independent registration binds the
  // version lock, tariff and reconciliation digests even for private invoices.
  const missing=Object.keys(settings).filter(key=>key.startsWith('C9_') && !key.endsWith('_URL') && !settings[key]);
  if (Number(settings.C9_CAP_USD)===0) missing.push('C9_CAP_USD');
  if (missing.length) return {status:'incomplete',missing};
  const {C9_INPUT,C9_ENTRY,C9_WORK_DIR,C9_LEDGER,C9_REGISTERED}=settings;
  const input=JSON.parse(readFileSync(external(C9_INPUT),'utf8'));
  const entry=external(C9_ENTRY);
  external(C9_WORK_DIR,'directory');
  const dir=external(dirname(C9_LEDGER),'directory');
  const ledger=join(dir,basename(C9_LEDGER));
  check(entry.endsWith('.mjs') && !existsSync(ledger));
  const review=reviewExperiment(input,ledger);
  check(review.lock.model===settings.C9_MODEL_VERSION && review.frozen===C9_REGISTERED &&
    review.budget.capMicroUSD<=Math.round(Number(settings.C9_CAP_USD)*1e6) &&
    createHash('sha256').update(readFileSync(entry)).digest('hex')===review.entryDigest &&
    !existsSync(join(dir,review.frozen+'.started')) && !existsSync(join(dir,review.frozen+'.settled')));
  return {status:'consistent',tasks:review.tasks.length};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const settings=parseSettings(readFileSync(new URL('.env.acceptance.local',import.meta.url),'utf8'));
    const result=preflight(settings);
    console.log(JSON.stringify({offline:true,studyStarted:false,C9:result}));
    if (result.status!=='consistent') process.exitCode=2;
  } catch {
    console.error('本机配置或独立登记材料检查失败。未启动实验。');
    process.exitCode=1;
  }
}
