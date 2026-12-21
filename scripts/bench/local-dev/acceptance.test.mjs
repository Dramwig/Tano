// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseSettings, preflight } from './acceptance.mjs';

const text=readFileSync(new URL('acceptance.example.env',import.meta.url),'utf8');
it('keeps the template offline and incomplete',()=>{
  const result=preflight(parseSettings(text));
  expect(result.status).toBe('incomplete');
  expect(result.missing).toContain('C9_REGISTERED');
  expect(result.missing).toContain('C9_CAP_USD');
  expect(result.missing).not.toContain('C9_BILLING_PROOF_URL');
  expect(result.missing.every(key=>key.startsWith('C9_'))).toBe(true);
});
it.each(['C9_CAP_USD=100','SECRET=value'])('rejects additional or duplicate fields %s',line=>{
  expect(()=>parseSettings(text+'\n'+line)).toThrow();
});
it.each(['-1','1.0000001','Infinity','1e3'])('rejects an ambiguous cap %s',value=>{
  expect(()=>parseSettings(text.replace('C9_CAP_USD=0','C9_CAP_USD='+value))).toThrow();
});
it('does not use a local ledger or evaluator in the repository',()=>{
  const settings=parseSettings(text);
  for(const key of Object.keys(settings)) if(key.startsWith('C9_')) settings[key]='1';
  settings.C9_INPUT=process.cwd()+'/package.json';
  expect(()=>preflight(settings)).toThrow();
});
