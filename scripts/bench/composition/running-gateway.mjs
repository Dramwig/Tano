// SPDX-License-Identifier: Apache-2.0
// Isolated desktop build only. Never install the fixture in the product.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { readFile,writeFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';

export async function installGatewayFixture(copy,dir) {
  const native = join(dir,'crates/tano-native');
  for (const part of ['Cargo.toml','src','build.rs']) await copy('crates/tano-native/'+part);
  const edit=async (name,convert)=>{
    const path=join(native,name);
    const source=await readFile(path,'utf8');
    const result=convert(source);
    assert.notEqual(source,result);
    await writeFile(path,result);
  };
  await edit('Cargo.toml',s=>s.replace('../tano-host"',resolve('crates/tano-host').replaceAll('\\','/')+'"')
    .replace('../../packages/rust-protocol"',resolve('packages/rust-protocol').replaceAll('\\','/')+'"'));
  await edit('src/model_gateway/server.rs',s=>s.replaceAll('#[cfg(test)]',''));
  await edit('src/activation.rs',s=>s.replace('crate::live_bridge::start(app.clone())?;',`crate::live_bridge::start(app.clone())?;
        }
        if p.binding.groups.contains(&"native.model-gateway") {
            app.state::<crate::model_gateway::GatewayState>().fixture_start()?;`));
  await edit('src/model_gateway/management.rs',s=>s+`
impl GatewayState {
    pub(crate) fn fixture_start(&self) -> Result<(),String> {
        let mut mgr=self.0.lock().unwrap();
        assert!(mgr.listener.is_none());
        let port:u16=std::env::var("FIXTURE_PORT").unwrap().parse().unwrap();
        let upstream:u16=std::env::var("FIXTURE_UPSTREAM").unwrap().parse().unwrap();
        if mgr.config.is_none() {
            let cfg:GatewayConfig=serde_json::from_value(json!({
              "port":port,"connections":[{"id":"fixture","baseUrl":"https://example.invalid/v1","model":"test","provider":"fixture","pool":"local","context":8000,"tools":true,"paid":false,"budget":100000}],
              "routes":[{"alias":"coding","strategy":"ordered","targets":[{"id":"fixture","priority":0,"weight":1}]}]
            })).unwrap();
            cfg.validate()?;
            mgr.access.lock().unwrap().issue(&cfg,&std::env::var("FIXTURE_TOKEN").unwrap(),"sample".into(),
                Client {alias_list:vec!["coding".into()],remaining:50000,local_only:false})?;
            mgr.config=Some(Arc::new(cfg));
        }
        mgr.listener=Some(Listener::fixture(mgr.config()?,mgr.access.clone(),([127,0,0,1],upstream).into())?);
        Ok(())
    }
}
`);
}

const host='127.0.0.1';
async function bind(server,port=0) {
  server.listen({port,host,exclusive:true});
  await once(server,'listening');
  return server.address().port;
}

export async function gatewayProbe(){
  const token=randomUUID();
  const calls=[];
  let downstreamClosed=false,partial='';
  const upstream=createServer(async (req,res)=>{
    assert.equal(req.url,'/fixture/chat/completions');
    assert.equal(req.headers.authorization,undefined);
    let raw='';
    for await(const chunk of req) raw+=chunk;
    const input=JSON.parse(raw);
    assert.equal(input.model,'test');
    const row={stream:!!input.stream,closed:false};
    calls.push(row);
    res.once('close',()=>{row.closed=true});
    if(row.stream) {
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      if(calls.length===3) {
        // Split the terminal delimiter and intentionally leave HTTP open.
        res.write('data: {"choices":[],"usage":{"prompt_tokens":6,"completion_tokens":2}}\n\ndata: [DONE]\r\n\r');
        setTimeout(()=>{ if(!res.destroyed) res.write('\n'); },75);
        return;
      }
      res.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n');
    } else {
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'after'}}],usage:{prompt_tokens:4,completion_tokens:1}}));
    }
  });
  const remote=await bind(upstream);
  upstream.unref();
  const probe=createServer();
  const port=await bind(probe);
  await new Promise(resolve=>probe.close(resolve));
  const bodyFor=stream=>JSON.stringify({model:'coding',stream,messages:[{role:'user',content:'fixture'}]});
  function post(stream) {
    const body=bodyFor(stream);
    return request({host,port,method:'POST',path:'/v1/chat/completions',agent:false,
      signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,
        'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}});
  }
  function send(req,stream) {
    req.end(bodyFor(stream));
  }
  let failed=false;
  return {
    env:{FIXTURE_PORT:String(port),FIXTURE_UPSTREAM:String(remote),FIXTURE_TOKEN:token},
    async begin(wait){
      const req=post(true);
      req.on('error',()=>{failed=true});
      req.on('response',res=>{
        assert.equal(res.statusCode,200);
        res.on('data',chunk=>{partial+=chunk});
        res.on('error',err=>{if(err.code!=='ECONNRESET') failed=true});
        res.on('close',()=>{downstreamClosed=true});
      });
      send(req,true);
      await wait('stream prefix',()=>partial.includes('first') || failed);
      assert.ok(!failed && !downstreamClosed && partial.includes('first'));
      assert.deepEqual(calls,[{stream:true,closed:false}]);
    },
    async stopped(wait){
      await wait('both TCP connections closed',()=>downstreamClosed && calls[0].closed);
      assert.ok(!failed && !partial.includes('[DONE]'));
      assert.match(partial,/event: error\ndata: .*"code":"interrupted"/);
      assert.deepEqual(calls,[{stream:true,closed:true}]);
      assert.equal(await bind(probe,port),port);
      await new Promise(resolve=>probe.close(resolve));
    },
    async resume(page,dialog){
      async function readBudget(reported){
        await dialog.getByText(new RegExp('已上报 '+reported+' Token · 1 次未报告')).waitFor({timeout:5000});
        const line=dialog.locator('p').filter({hasText:/sample.*剩余/});
        await line.waitFor({timeout:5000});
        const remaining=Number((await line.innerText()).match(/剩余 ([\d,]+) Token/)[1].replaceAll(',',''));
        assert.ok(Number.isSafeInteger(remaining) && remaining>0 && remaining<50000);
        return remaining;
      }
      const afterInterruption=await readBudget(0);
      const req=post(false);
      const received=once(req,'response');
      send(req,false);
      const [res]=await received;
      let text='';
      for await(const chunk of res) text+=chunk;
      assert.equal(res.statusCode,200);
      assert.equal(JSON.parse(text).choices[0].message.content,'after');
      assert.deepEqual(calls.map(row=>row.stream),[true,false]);
      await dialog.getByRole('button',{name:'关闭',exact:true}).click();
      await page.evaluate(()=>window.__gatewayLauncher()());
      const afterSuccess=await readBudget(5);
      // One message, 1024 default output, input bytes plus envelope allowance.
      // The reported five tokens are usage, not a refund of the reservation.
      const reserved=stream=>Buffer.byteLength(bodyFor(stream))+1024+512+16;
      assert.equal(afterInterruption,50000-reserved(true));
      assert.equal(afterSuccess,afterInterruption-reserved(false));
      const terminal=post(true);
      const response=once(terminal,'response');
      send(terminal,true);
      const [stream]=await response;
      assert.equal(stream.statusCode,200);
      let output='';
      for await (const chunk of stream) output+=chunk;
      assert.ok(output.endsWith('data: [DONE]\n\n'));
      assert.equal(output.split('[DONE]').length,2);
      assert.ok(!output.includes('interrupted'));
      await dialog.getByRole('button',{name:'关闭',exact:true}).click();
      await page.evaluate(()=>window.__gatewayLauncher()());
      const afterTerminal=await readBudget(13);
      assert.equal(afterTerminal,afterSuccess-reserved(true));
      assert.deepEqual(calls.map(row=>row.stream),[true,false,true]);
      assert.ok(calls[2].closed);
      const revoke=dialog.getByRole('button',{name:'撤销客户端密钥',exact:true});
      await revoke.click();
      await revoke.waitFor({state:'detached'});
      const denied=post(false);
      const ready=once(denied,'response');
      send(denied,false);
      const [rejection]=await ready;
      let error='';
      for await (const chunk of rejection) error+=chunk;
      assert.equal(rejection.statusCode,401);
      assert.equal(JSON.parse(error).error.code,'unauthorized');
      assert.equal(calls.length,3);
      return {port,partial:true,downstreamClosed,upstreamClosed:calls[0].closed,
        interruptionError:partial.includes('interrupted'),afterInterruption,afterSuccess,afterTerminal,terminalBeforeEof:true,denied:401,
        rebound:true,sameClient:true,transport:'loopback fixture',loopbackRequests:calls.length};
    },
    close(){upstream.closeAllConnections();upstream.close()},
  };
}
