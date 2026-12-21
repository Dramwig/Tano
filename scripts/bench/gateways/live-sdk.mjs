// SPDX-License-Identifier: Apache-2.0
// The child only receives a short-lived local client token.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(new URL('../../../artifacts/adr5-sdk/package.json',import.meta.url));
const [protocol,port] = process.argv.slice(2);
assert.ok(['messages','responses'].includes(protocol) && /^\d+$/.test(port) && Number(port)<=65535);
const config={baseURL:'http://127.0.0.1:'+port,apiKey:process.env.TANO_GATEWAY_TOKEN,maxRetries:0,timeout:90000};
const responses=protocol==='responses';
const client=responses ? new (require('openai').OpenAI)({...config,baseURL:config.baseURL+'/v1'})
  : new (require('@anthropic-ai/sdk').Anthropic)(config);
const model='coding',input='Reply with only the word BLUE.';
for (const stream of [false,true]) {
  try {
    const result=responses
      ? await client.responses.create({model,input,max_output_tokens:512,stream,store:false})
      : await client.messages.create({model,messages:[{role:'user',content:input}],max_tokens:512,stream});
    let text='',alias,done=false;
    if (stream) {
      for await (const e of result) {
        alias ??= e.response?.model ?? e.message?.model;
        if (responses && e.type==='response.output_text.delta') text+=e.delta;
        if (!responses && e.type==='content_block_delta') text+=e.delta?.text ?? '';
        if (e.type===(responses?'response.completed':'message_stop')) done=true;
      }
    } else {
      alias=result.model;
      text=responses ? result.output_text : result.content.find(item=>item.type==='text')?.text;
      done=responses ? result.status==='completed' : result.stop_reason==='end_turn';
    }
    const ok=alias===model && done && text?.trim()==='BLUE';
    console.log(JSON.stringify({protocol,stream,alias:alias===model,done,ok}));
    if (!ok) process.exitCode=1;
  } catch (error) {
    console.log(JSON.stringify({protocol,stream,ok:false,status:Number(error.status)||null}));
    process.exitCode=1;
  }
}
