// SPDX-License-Identifier: Apache-2.0
#![cfg(windows)]
//! Opt-in WebView2 smoke test. Real Wry runtime and native dispatch, a tiny
//! isolated asset fixture, no product UI, external service or real mailbox.
#[path = "activation_smoke/retention.rs"]
mod retention;

use std::{
    borrow::Cow,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    time::Duration,
};
use tauri::{
    utils::assets::{AssetKey, AssetsIter, CspHash},
    Assets, Wry,
};

struct Fixture;
impl Assets<Wry> for Fixture {
    fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
        Some(Cow::Borrowed(b"<!doctype html><title>IPC test</title>"))
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

#[tauri::command(async)]
fn probe_listener(
    app: tauri::AppHandle,
    port: u16,
    expected: bool,
    workspace: bool,
) -> Result<(), String> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let present = TcpStream::connect_timeout(&address, Duration::from_millis(400)).is_ok();
    if present != expected {
        return Err("listener state mismatch".into());
    }
    let path = tano_native::app_data(&app)?.join("live-bridge.json");
    if !expected {
        return if path.exists() {
            Err("discovery file retained".into())
        } else {
            Ok(())
        };
    }
    let info: serde_json::Value =
        serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?)
            .map_err(|_| "invalid discovery data")?;
    if info["port"] != port {
        return Err("discovery port mismatch".into());
    }
    let token = info["token"].as_str().ok_or("missing discovery token")?;
    // Test an actual authenticated RPC without exposing the fixture token to
    // the WebView. A workspace request must stop before frontend dispatch.
    let body = r#"{"method":"workspace.read","workspaceId":"absent"}"#;
    for (auth, status, code) in [
        ("invalid", 401, "unauthorized"),
        (
            token,
            409,
            if workspace {
                "workspace_mismatch"
            } else {
                "no_active_workspace"
            },
        ),
    ] {
        let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
            .map_err(|e| e.to_string())?;
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .map_err(|e| e.to_string())?;
        write!(stream,"POST /rpc HTTP/1.1\r\nAuthorization: Bearer {auth}\r\nContent-Length: {}\r\n\r\n{body}",body.len()).map_err(|e|e.to_string())?;
        let mut reply = String::new();
        stream
            .read_to_string(&mut reply)
            .map_err(|e| e.to_string())?;
        if !reply.starts_with(&format!("HTTP/1.1 {status} ")) || !reply.contains(code) {
            return Err(format!("missing expected RPC rejection {code}"));
        }
    }
    Ok(())
}

// In-memory handoff inside this single disposable test process. Never write
// lease tokens to a profile, URL, Web storage or the test report.
#[tauri::command]
fn reload_fixture(value: Option<serde_json::Value>) -> Option<serde_json::Value> {
    static BEFORE: std::sync::Mutex<Option<serde_json::Value>> = std::sync::Mutex::new(None);
    std::mem::replace(&mut *BEFORE.lock().unwrap(), value)
}

static LAST_STEP: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(99);
#[tauri::command]
fn record_result(app: tauri::AppHandle, step: u8, error: String) {
    LAST_STEP.store(step, std::sync::atomic::Ordering::SeqCst);
    if step == 0 {
        eprintln!("retired command coverage {error}");
    } else {
        eprintln!("activation step {step}: {error}");
    }
    app.exit(i32::from(step));
}

// Keep the native prompt queue occupied with a test-only denial. No process
// can be approved by this fixture. The two jobs behind it use real IPC.
#[tauri::command]
fn execution_fixture(app: tauri::AppHandle, op: String) -> Result<usize, String> {
    #[cfg(not(feature = "dev-execution"))]
    {
        let _ = (app, op);
        Err("execution unavailable".into())
    }
    #[cfg(feature = "dev-execution")]
    {
        use std::sync::{mpsc, Arc, Mutex};
        use tano_native::execution::{confirm::NativeConfirmationDecision, ExecutionState};
        use tauri::Manager;
        let state = app.state::<ExecutionState>();
        let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
        match op.as_str() {
            "hold" => {
                let (ready, arrived) = mpsc::channel();
                let (release, wait) = mpsc::channel::<()>();
                let wait = Mutex::new(wait);
                let watchdog = app.clone();
                if !app.manage(release) {
                    return Err("duplicate hold".into());
                }
                let req = serde_json::from_value(serde_json::json!({
                    "jobId":"hold","backendId":"local-process","backendKind":"local-process",
                    "command":"fixture-do-not-run","args":[],"inputs":[],"workspaceAccess":"none",
                    "limits":{"timeoutMs":1000,"maxMemoryMb":256,"maxCpuCores":1.0,
                        "networkPolicy":"none","maxArtifactBytes":1024,"maxLogBytes":4096}
                }))
                .map_err(|e| e.to_string())?;
                state.submit_with_prompter(
                    base,
                    req,
                    Arc::new(move |_| {
                        let _ = ready.send(());
                        if wait
                            .lock()
                            .unwrap()
                            .recv_timeout(Duration::from_secs(90))
                            .is_err()
                        {
                            // Keep the prompt gate until pending work is retired,
                            // including when the outer WebView watchdog stalls.
                            watchdog.state::<ExecutionState>().cancel_all();
                        }
                        Some(NativeConfirmationDecision::Deny)
                    }),
                )?;
                arrived
                    .recv_timeout(Duration::from_secs(5))
                    .map_err(|e| e.to_string())?;
                Ok(0)
            }
            "count" => std::fs::read_dir(base.join("execution/submissions"))
                .map(|entries| entries.count())
                .map_err(|e| e.to_string()),
            "retired" => {
                for id in ["hold", "shared", "withdraw"] {
                    if state.job_status(id)?.state != "cancelled" {
                        return Err(format!("still active: {id}"));
                    }
                }
                let _ = app.state::<mpsc::Sender<()>>().send(());
                Ok(3)
            }
            _ => Err("unknown probe".into()),
        }
    }
}

const SCRIPT: &str = r#"
window.addEventListener('DOMContentLoaded',async()=>{
  const invoke=window.__TAURI_INTERNALS__.invoke;
  const guarded=(cmd,lease)=>invoke(cmd,{}, {headers:{'x-tano-activation':lease.token}});
  const denied=async request=>{
    try { await request; } catch (e) { if(String(e).includes('[tano-host:capability-absent]'))return; throw e; }
    throw Error('unexpected grant');
  };
  let step=1,error='',reloading=false;
  try {
    await denied(invoke('mail_presets_list'));
    await denied(invoke('host_claim_activation',{moduleId:'unknown'}));
    await denied(invoke('open_workspace',{path:'ssh://absent/'}));
    await denied(invoke('host_claim_activation',{moduleId:'tano.agent-harness'}));
    await denied(invoke('host_claim_activation',{moduleId:'tano.git'}));
    const extra=[];
    let executionLoss=null, checkRetirement;
    const owners = new Map();
    const claim = async moduleId => {
      const lease=await invoke('host_claim_activation',{moduleId});
      if(!window.fixtureModules.includes(moduleId)||owners.has(moduleId)||!lease.commands.length)
        throw Error('unexpected module claim');
      owners.set(moduleId,lease);
      return lease;
    };
    // A fresh local profile selects the gateway module without configuring a
    // connection, authorizing a port, issuing a client key or starting a listener.
    const distroId='tano.document-workbench';
    const profile=operation=>invoke('host_profile_store',{distroId,operation});
    const hashOf=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),
      b=>b.toString(16).padStart(2,'0')).join('');
    const modules=Object.fromEntries(window.fixtureModules.map(id=>[id,true]));
    const initial=JSON.stringify({version:1,distroId,revision:1,previousHash:null,currentId:'test',
      profiles:[{id:'test',name:'测试',selection:{version:1,distroId,suites:[],modules}}]});
    const first=await hashOf(initial);
    const publishInitial=async()=>{
      await profile({op:'stage',hash:first,text:initial});
      if(await profile({op:'head'})!==null)throw Error('initial stage became active');
      if(!await profile({op:'publish',baseHash:null,hash:first}))throw Error('initial publish failed');
    };
    const idleRouter=async lease=>{
      const observed=await guarded('model_gateway_status',lease);
      if(observed.running||observed.port!==null||observed.connections.length||observed.clients.length)
        throw Error('gateway gained an unrequested configuration');
    };
    step=16;
    const previous=await invoke('reload_fixture',{value:null});
    if(previous===null) {
      for(const id of window.fixtureModules) {
        if(id!=='tano.model-gateway')await claim(id);
      }
      if(window.reloadRouter) {
        await publishInitial();
        await idleRouter(await claim('tano.model-gateway'));
      }
      await invoke('reload_fixture',{value:[...owners]});
      location.reload();
      reloading=true;
      return;
    }
    if(previous.length!==window.fixtureModules.length-(window.reloadRouter?0:1))throw Error('incomplete previous generation');
    step=1;
    let asset,workspaceId,workspaceOptions;
    const readable=()=>new Promise(resolve=>{
      const image=new Image();
      image.onload=()=>resolve(image.naturalWidth===1 && image.naturalHeight===1);
      image.onerror=()=>resolve(false);
      image.src=asset+'?v='+crypto.randomUUID();
    });
    const capabilities=await invoke('host_capabilities');
    // Compare the real Wry registry with the product build. Only these two
    // explicitly declared sets of app-local commands differ.
    const fixtureOnly=['probe_listener','record_result','reload_fixture','execution_fixture'];
    const productOnly=['startup_ready','shell_take_workspace','standalone_read','standalone_write','standalone_copy'];
    const expected=[...window.productCommands.filter(cmd=>!productOnly.includes(cmd)),...fixtureOnly].sort();
    if(!productOnly.every(cmd=>window.productCommands.includes(cmd)) ||
       JSON.stringify(expected)!==JSON.stringify([...capabilities.commands].sort()))
      throw Error('fixture and product command inventories differ');
    const independent=[
      'host_capabilities','runtime_platform','tab_drag_release','open_external_url',
      'document_print_printers','document_print_preview','document_print_submit',
      'main_webview_heartbeat','open_devtools','window_list_descriptors','window_capture_snapshot',
      'window_set_minimize_to_tray','window_hide_to_tray',
      'host_claim_activation','host_release_activation','host_renew_activation','host_profile_store',
      'models_authorize','models_forget','models_cancel','models_complete',
    ];
    if(window.hasReadOnly)independent.push('readonly_configured','readonly_authorize','readonly_request','readonly_revoke');
    if(capabilities.commands.includes('execution_submit')) {
      await denied(invoke('execution_list_backends'));
      const lease=await claim('tano.execution');
      await guarded('execution_list_backends',lease);
      extra.push(['execution_list_backends',lease]);
      step=19;
      const probe=op=>invoke('execution_fixture',{op});
      await probe('hold');
      const options={headers:{'x-tano-activation':lease.token}};
      const request={jobId:'shared',backendId:'local-process',backendKind:'local-process',
        command:'fixture-do-not-run',args:[],inputs:[],workspaceAccess:'none',
        limits:{timeoutMs:1000,maxMemoryMb:256,maxCpuCores:1,networkPolicy:'none',maxArtifactBytes:1024,maxLogBytes:4096}};
      const owner={jobId:'shared',submissionId:crypto.randomUUID()};
      const other={jobId:'shared',submissionId:crypto.randomUUID()};
      const call=(cmd,args)=>invoke('execution_'+cmd,args,options);
      await call('submit',{request,submissionId:owner.submissionId});
      if((await call('status',owner)).state!=='pending'||await probe('count')!==1)throw Error('original absent');
      // Remove both WebView callbacks before dispatch. A fresh per-submission
      // directory independently witnesses native delivery, even with no reply.
      const api=window.__TAURI_INTERNALS__;
      let replies=0;
      const drop=()=>{
        const id=api.transformCallback(()=>replies++,true);
        api.unregisterCallback(id);
        return id;
      };
      const submitWithoutReply=async({jobId,submissionId},count)=>{
        api.ipc({cmd:'execution_submit',payload:{request:{...request,jobId},submissionId},
          options,callback:drop(),error:drop()});
        for(let i=0;i<100;i++) {
          if(await probe('count')===count)return;
          await new Promise(r=>setTimeout(r,20));
        }
        throw Error('lost request did not reach native staging');
      };
      await submitWithoutReply(other,2);
      // A separate intact control checks the exact native refusal reason.
      // No claim about the contents of the discarded response.
      let duplicateControl=false;
      try { await call('submit',{request,submissionId:crypto.randomUUID()}); }
      catch(e) {
        if(String(e)!=='[tano-execution:not-accepted] Duplicate native execution jobId: shared')throw e;
        duplicateControl=true;
      }
      if(!duplicateControl||await probe('count')!==3)throw Error('duplicate control failed');
      let mismatches=0;
      for(const args of [other,{jobId:'shared'}]) {
        for(const cmd of ['cancel','status','logs','read_artifact']) {
          try {await call(cmd,{...args,afterCursor:0,relativePath:'out'});}
          catch(e){if(String(e).includes('Execution submission does not match')){mismatches++;continue;}throw e;}
          throw Error('unowned job access: '+cmd);
        }
      }
      if((await call('status',owner)).state!=='pending')throw Error('owner lost');
      await call('logs',{...owner,afterCursor:0});
      await call('cancel',owner);
      if((await call('status',owner)).state!=='cancelled')throw Error('cancel failed');
      const pending={jobId:'withdraw',submissionId:crypto.randomUUID()};
      await submitWithoutReply(pending,4);
      if((await call('status',pending)).state!=='pending')throw Error('retirement fixture absent');
      checkRetirement=async()=>{
        await denied(call('status',pending));
        const retired=await probe('retired');
        if(replies!==0||retired!==3||mismatches!==8)throw Error('execution coverage');
        executionLoss={dropped:['duplicate','accepted'],duplicateControl,replies,mismatches,retired};
      };
      step=1;
    }
    for(const [moduleId,command] of [
      ['tano.models','document_models_cancel'],['tano.updates','update_status'],['tano.workspace','recent_workspaces'],['tano.plugins','plugin_native_cancel'],['tano.import','import_accounts'],['tano.ssh','ssh_open_workspace'],['tano.git','workspace_git_query'],['tano.plans','personal_plans_list'],
      ['tano.terminal','terminal_list'],['tano.browser','browser_list'],
      ['tano.agent-harness','assistant_harness_protocol_version'],['tano.models-extensions','assistant_protocol_version']
    ]) {
      await denied(invoke(command));
      const lease=await claim(moduleId);
      if(!lease.commands.includes(command))throw Error('missing command');
      await denied(guarded('mail_presets_list',lease));
      if(moduleId==='tano.agent-harness' || moduleId==='tano.models-extensions') {
        if(await guarded(command,lease)!==15)throw Error('protocol mismatch');
        await denied(guarded(moduleId==='tano.agent-harness'?'assistant_connection_key':'assistant_pty_spawn',lease));
      }
      if(moduleId==='tano.models') {
        await invoke(command,{token:crypto.randomUUID(),requestId:null},{headers:{'x-tano-activation':lease.token}});
        if(lease.commands.includes('models_complete'))throw Error('seed command leaked');
      }
      if(moduleId==='tano.terminal'||moduleId==='tano.browser') {
        const resources=await guarded(command,lease);
        if(!Array.isArray(resources)||resources.length)throw Error('unexpected existing resource');
        await denied(guarded(moduleId==='tano.terminal'?'browser_list':'terminal_list',lease));
      }
      if(moduleId==='tano.browser') {
        const options={headers:{'x-tano-activation':lease.token}};
        const id='edge-test';
        const bounds={id,x:0,y:0,width:320,height:200,visible:true};
        const {instanceId}=await invoke('browser_open',{...bounds,url:window.edgeFixture},options);
        const read=()=>invoke('browser_sample_edge',{id,instanceId},options);
        try {
          await denied(invoke('browser_sample_edge',{id,instanceId}));
          let samples;
          for(let i=0;i<60;i++){
            samples=await read();
            if(samples?.[2]?.[0]===250)break;
            await new Promise(resolve=>setTimeout(resolve,50));
          }
          const expected=[[23,26,33],...[1,2,3,4].map(()=>[250,250,250])];
          if(JSON.stringify(samples)!==JSON.stringify(expected))throw Error('webview edge: '+JSON.stringify(samples));
          if(await invoke('browser_sample_edge',{id,instanceId:'stale'},options)!==null)throw Error('stale edge');
          await invoke('browser_set_bounds',{...bounds,visible:false},options);
          if(await read()!==null)throw Error('hidden edge');
        } finally {
          await invoke('browser_close',{id},options);
        }
      }
      if(moduleId==='tano.updates')await guarded(command,lease);
      if(moduleId==='tano.workspace') {
        await guarded(command,lease);
        step=10;
        const options={headers:{'x-tano-activation':lease.token}};
        const ws=await invoke('open_workspace',{path:window.fixtureFolder},options);
        workspaceId=ws.id;
        workspaceOptions=options;
        const file=await invoke('read_document',{path:'fixture.md'},options);
        if(file.content!=='# Fixture') throw Error('workspace read failed');
        step=11;
        asset=window.__TAURI_INTERNALS__.convertFileSrc(ws.id+'/fixture.png','tano-asset');
        if(!await readable())throw Error('cannot load current generation asset');
        await denied(invoke('open_workspace',{path:'ssh://absent/'},{headers:{'x-tano-activation':lease.token}}));
      }
      if(moduleId==='tano.plugins') await invoke(command,{requestId:crypto.randomUUID()},{headers:{'x-tano-activation':lease.token}});
      if(moduleId==='tano.import') {
        const input={provider:'notion',label:'Temporary',context:'',token:'fixture',apiKey:'',oauth:false,flowId:crypto.randomUUID()};
        await invoke('import_connect',{input},{headers:{'x-tano-activation':lease.token}});
        if((await guarded(command,lease)).length!==1)throw Error('missing temporary account');
      }
      if(moduleId==='tano.ssh') {
        await denied(invoke('open_workspace',{path:'ssh://absent/'}));
        await guarded('ssh_settings_load',lease);
      }
      if(moduleId==='tano.plans') await guarded('plan_accounts_list',lease);
      extra.push([command,lease]);
    }
    step=2;
    const mail=await claim('tano.mail');
    await guarded('mail_presets_list',mail);
    await denied(guarded('live_bridge_status',mail));
    step=3;
    await invoke('host_renew_activation',{token:mail.token});
    step=4;
    const gateway=await claim('tano.agent-gateway');
    const status=await guarded('live_bridge_status',gateway);
    if (!status.running || !status.port)throw Error('no port');
    step=5;
    await invoke('probe_listener',{port:status.port,expected:true,workspace:true});
    await invoke('close_workspace',{workspaceId},workspaceOptions);
    await invoke('probe_listener',{port:status.port,expected:true,workspace:false});
    const reopened=await invoke('open_workspace',{path:window.fixtureFolder},workspaceOptions);
    if(reopened.id!==workspaceId || !await readable())throw Error('workspace did not recover');
    step=12;
    const modelLease=extra.find(([cmd])=>cmd==='document_models_cancel')[1];
    const disabled=capabilities.commands.filter(cmd=>cmd.startsWith('model_gateway_'));
    if(!disabled.length)throw Error('missing model gateway command group');
    for(const command of disabled)await denied(guarded(command,modelLease));
    step=14;
    if(window.reloadRouter) {
      if(await profile({op:'head'})!==first)throw Error('profile changed across reload');
    } else await publishInitial();
    const router=await claim('tano.model-gateway');
    await idleRouter(router);
    if(JSON.stringify([...router.commands].sort())!==JSON.stringify([...disabled].sort()))
      throw Error('gateway command coverage mismatch');
    extra.push(['model_gateway_status',router]);
    // All owners must be live together. Bracket the negative checks with
    // renewal to catch expiration or a dependency being withdrawn mid-run.
    const renewAll=async()=>{
      for(const lease of owners.values())await invoke('host_renew_activation',{token:lease.token});
    };
    await renewAll();
    step=17;
    if(new Set(previous.map(([id])=>id)).size!==previous.length)
      throw Error('duplicate previous generation');
    let replaced=0;
    for(const [id,old] of previous) {
      const current=owners.get(id);
      if(!current||old.generation>=current.generation||old.token===current.token||
         JSON.stringify(old.commands)!==JSON.stringify(current.commands))
        throw Error('replacement mismatch for '+id);
      await denied(invoke('host_renew_activation',{token:old.token}));
      await denied(invoke('host_release_activation',{token:old.token}));
      for(const command of old.commands) {
        await denied(guarded(command,old));
        replaced++;
      }
    }
    await renewAll();
    await idleRouter(router);
    step=18;
    let crossGroup=0;
    for(const [id,owner] of owners) {
      for(const command of owner.commands) {
        for(const [other,lease] of owners) {
          if(id===other)continue;
          try {await denied(guarded(command,lease));}
          catch(e) {throw Error(other+' calling '+id+'/'+command+': '+e);}
          crossGroup++;
        }
      }
    }
    await renewAll();
    await guarded('mail_presets_list',mail);
    if(!(await guarded('live_bridge_status',gateway)).running)throw Error('live bridge unexpectedly stopped');
    await invoke('host_release_activation',{token:gateway.token});
    step=6;
    await denied(guarded('live_bridge_status',gateway));
    await invoke('probe_listener',{port:status.port,expected:false,workspace:false});
    step=15;
    await invoke('host_release_activation',{token:modelLease.token});
    for(const command of router.commands)await denied(guarded(command,router));
    await denied(invoke('host_renew_activation',{token:router.token}));
    for(const [cmd,lease] of extra.filter(([cmd])=>cmd==='assistant_harness_protocol_version'||cmd==='assistant_protocol_version')) {
      await denied(guarded(cmd,lease));
      await denied(invoke('host_renew_activation',{token:lease.token}));
    }
    await denied(invoke('host_claim_activation',{moduleId:'tano.agent-harness'}));
    step=7;
    const text=JSON.stringify({version:1,distroId,revision:2,previousHash:first,currentId:'test',
      profiles:[{id:'test',name:'测试',selection:{version:1,distroId,suites:[],modules:{'tano.mail':false,'tano.plugins':false,'tano.updates':false,'tano.models':false}}}]});
    const hash=await hashOf(text);
    if (!navigator.locks) throw Error('Web Locks unavailable');
    await navigator.locks.request('test',async()=>{
      await profile({op:'stage',hash,text});
      if(await profile({op:'head'})!==first)throw Error('stage became active');
      await guarded('mail_presets_list',mail);
      if(!await profile({op:'publish',baseHash:first,hash}))throw Error('publish failed');
    });
    step=8;
    if(await profile({op:'head'})!==hash || await profile({op:'read',hash})!==text)throw Error('published revision mismatch');
    if(await profile({op:'publish',baseHash:first,hash}))throw Error('stale write');
    step=9;
    for(const [command,lease] of extra)await denied(guarded(command,lease));
    if(await readable())throw Error('retired asset remained readable');
    await denied(guarded('mail_presets_list',mail));
    await denied(invoke('host_renew_activation',{token:mail.token}));
    if(checkRetirement)await checkRetirement();
    step=13;
    const retired=[...extra.map(([,lease])=>lease),mail,gateway];
    const commands=new Set();
    for(const lease of retired) {
      await denied(invoke('host_renew_activation',{token:lease.token}));
      for(const command of lease.commands) {
        if(commands.has(command))throw Error('duplicate command ownership: '+command);
        commands.add(command);
        // The dispatcher must reject the old generation before parsing arguments.
        try {await denied(guarded(command,lease));}
        catch(e) {throw Error(command+' did not reject at dispatch: '+e);}
      }
    }
    if(replaced!==commands.size-(window.reloadRouter?0:disabled.length))throw Error('incomplete replacement coverage');
    if(crossGroup!==commands.size*(owners.size-1) || retired.length!==window.fixtureModules.length)
      throw Error('incomplete module coverage');
    const accounted=[...commands,...independent,...productOnly].sort();
    if(JSON.stringify(accounted)!==JSON.stringify([...window.productCommands].sort())) {
      throw Error('missing or unexpected command: '+JSON.stringify({
        missing:window.productCommands.filter(cmd=>!accounted.includes(cmd)),
        unexpected:accounted.filter(cmd=>!window.productCommands.includes(cmd)),
      }));
    }
    error=JSON.stringify({executionLoss,leases:retired.length,retired:commands.size,disabled:disabled.length,crossGroup,
      replaced,previous:previous.length,product:accounted.length,independent,productOnly,
      owners:Object.fromEntries([...owners].map(([id,lease])=>[id,lease.commands.length]))});
    step=0;
  } catch(reason) {error=String(reason);} finally { if(!reloading)await invoke('record_result',{step,error}); }
});
"#;

#[test]
#[ignore = "requires interactive Windows WebView2 desktop"]
fn desktop_activation_and_revocation() {
    let directory = tempfile::tempdir().unwrap();
    let mut context = tauri::test::mock_context::<Wry, _>(Fixture);
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({"pubkey":"","requireSignedVersion":true}),
    );
    context.config_mut().identifier = format!(
        "app.tano.ipctest.{}",
        directory
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .replace('.', "-")
    );
    let folder = directory.path().join("workspace");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("fixture.md"), "# Fixture").unwrap();
    std::fs::write(
        folder.join("fixture.png"),
        [
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
            8, 4, 0, 0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68, 65, 84, 120, 218, 99, 100, 248, 15,
            0, 1, 5, 1, 1, 39, 24, 227, 102, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
        ],
    )
    .unwrap();
    // Load an actual external child WebView without depending on any external site.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut request = [0; 4096];
        assert!(stream.read(&mut request).unwrap() > 0);
        let page = "<!doctype html><style>body{margin:0;background:#fafafa}header{height:20vh;background:#171a21}</style><header></header>";
        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", page.len()).unwrap();
    });
    let script = format!(
        "window.edgeFixture='http://{address}/';window.fixtureFolder={};window.fixtureModules={};window.productCommands={};window.hasReadOnly={};window.reloadRouter={};\n{}",
        serde_json::to_string(&folder).unwrap(),
        serde_json::to_string(
            &tano_lib::FACTORY_ACTIVATIONS
                .iter()
                .map(|p| p.binding.module_id)
                .collect::<Vec<_>>()
        )
        .unwrap(),
        serde_json::to_string(&tano_lib::desktop_capabilities_snapshot().commands).unwrap(),
        cfg!(feature = "dev-readonly"),
        std::env::var("TANO_TEST_RELOAD_ROUTER").as_deref() == Ok("1"),
        SCRIPT
    );
    let browser = directory.path().join("browser");
    let builder = tauri::Builder::default().any_thread().setup(move |app| {
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
            .data_directory(browser)
            .visible(false)
            .initialization_script(&script)
            .build()?;
        let app = app.handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(60));
            app.exit(99);
        });
        Ok(())
    });
    let app = tano_native::configure_with_activations(
        builder,
        &[
            "probe_listener",
            "record_result",
            "reload_fixture",
            "execution_fixture",
        ],
        tauri::generate_handler![
            probe_listener,
            record_result,
            reload_fixture,
            execution_fixture
        ],
        tano_lib::FACTORY_ACTIVATIONS,
    )
    .build(context)
    .unwrap();
    let data = tano_native::app_data(app.handle()).unwrap();
    assert!(!data.join("live-bridge.json").exists());
    let _ = app.run_return(|_, _| {});
    let result = LAST_STEP.load(std::sync::atomic::Ordering::SeqCst);
    assert!(!data.join("live-bridge.json").exists());
    for policy in tano_lib::FACTORY_ACTIVATIONS {
        let id = policy.binding.module_id;
        let marker = data.join("activation").join(format!("{id}.disabled"));
        assert!(marker.is_file() || result != 0);
        let _ = std::fs::remove_file(marker);
    }
    let _ = std::fs::remove_dir(data.join("activation"));
    let profiles = data.join("profiles");
    if result == 0 {
        let mirror = profiles.join("test/composition.json");
        assert!(std::fs::read_to_string(&mirror).unwrap().contains("测试"));
        let head = std::fs::read_to_string(profiles.join("current")).unwrap();
        assert!(head.len() == 64 && head.bytes().all(|b| b.is_ascii_hexdigit()));
        let latest = profiles.join(".revisions").join(format!("{head}.json"));
        let doc: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&latest).unwrap()).unwrap();
        assert_eq!(doc["revision"], 2);
        let first = doc["previousHash"].as_str().unwrap();
        assert!(first.len() == 64 && first.bytes().all(|b| b.is_ascii_hexdigit()));
        std::fs::remove_file(profiles.join(".revisions").join(format!("{first}.json"))).unwrap();
        std::fs::remove_file(latest).unwrap();
        std::fs::remove_file(mirror).unwrap();
        std::fs::remove_file(profiles.join("current")).unwrap();
        for dir in ["test", ".revisions"] {
            let _ = std::fs::remove_dir(profiles.join(dir));
        }
    }
    let _ = std::fs::remove_file(profiles.join(".lock"));
    let _ = std::fs::remove_dir(profiles);
    for name in ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm"] {
        let _ = std::fs::remove_file(data.join(name));
    }
    let registrations = data.join("workspace-registrations");
    if let Ok(files) = std::fs::read_dir(&registrations) {
        for file in files.flatten() {
            if file.file_name().to_string_lossy().ends_with(".json") {
                let _ = std::fs::remove_file(file.path());
            }
        }
        let _ = std::fs::remove_dir(registrations);
    }
    // Only remove empty staging directories from this disposable application.
    #[cfg(feature = "dev-execution")]
    {
        let execution = data.join("execution");
        for group in ["jobs", "submissions"] {
            let parent = execution.join(group);
            if let Ok(dirs) = std::fs::read_dir(&parent) {
                for dir in dirs.flatten() {
                    if dir.file_type().is_ok_and(|t| t.is_dir()) {
                        let _ = std::fs::remove_dir(dir.path().join("staging"));
                        let _ = std::fs::remove_dir(dir.path());
                    }
                }
                let _ = std::fs::remove_dir(parent);
            }
        }
        let _ = std::fs::remove_dir(execution);
    }
    let _ = std::fs::remove_dir(data.join("identity-operations"));
    let _ = std::fs::remove_dir(data);
    assert_eq!(
        result, 0,
        "WebView2 smoke test failed at SCRIPT step {result} (99 = timeout)"
    );
}
