// SPDX-License-Identifier: Apache-2.0
//! Isolated WebView2 exercise of the desktop IPC layer. Use a distinct app-data
//! directory and fresh Git project. No existing user folders are mounted.
use crate::{
    ipc::{attachments, documents, workspace},
    AppState,
};
use std::{borrow::Cow, fs, sync::Mutex};
use tauri::{
    utils::assets::{AssetKey, AssetsIter, CspHash},
    Assets, Manager, Wry,
};

struct Fixture;
impl Assets<Wry> for Fixture {
    fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
        Some(Cow::Borrowed(
            b"<!doctype html><title>Unified space IPC</title>",
        ))
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

static RESULT: Mutex<Option<String>> = Mutex::new(None);
#[tauri::command]
fn finish(app: tauri::AppHandle, error: String) {
    *RESULT.lock().unwrap() = Some(error);
    app.exit(0);
}

#[test]
#[ignore = "requires a Windows desktop with WebView2"]
fn desktop_unified_space_ipc() {
    let tmp = tempfile::tempdir().unwrap();
    let data = tempfile::Builder::new()
        .prefix("app.tano.unifiedtest.")
        .tempdir_in(std::env::var_os("APPDATA").unwrap())
        .unwrap();
    let other = tmp.path().join("other");
    fs::create_dir(&other).unwrap();
    let project = tmp.path().join("project");
    fs::create_dir(&project).unwrap();
    assert!(std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(&project)
        .status()
        .unwrap()
        .success());
    let mut context = tauri::test::mock_context::<Wry, _>(Fixture);
    context.config_mut().identifier = data
        .path()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let script = format!(
        "window.testProject={};window.otherProject={};",
        serde_json::to_string(&project).unwrap(),
        serde_json::to_string(&other).unwrap()
    ) + r#"
window.addEventListener('DOMContentLoaded', async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  let error = '';
  try {
    const space = await invoke('init_unified_space');
    const personal = {workspaceId: space.id};
    check(space.id === 'tano-personal-space' && !space.files.length, 'empty space');
    const id = await invoke('reserve_reference_id', {...personal,occupied:[]});
    const object = '.tano/objects/' + id + '.tano.json';
    await invoke('create_document', {...personal,path:object,content:JSON.stringify({id})});
    const project = await invoke('mount_workspace', {path:window.testProject});
    const mount = {workspaceId:project.id};
    check(!project.files.length, 'mount tree has internal files');
    await invoke('create_document', {...mount,path:'note.md',content:'# old'});
    const snap = await invoke('read_document', {...mount,path:'note.md'});
    const saved = await invoke('write_document', {...mount,path:'note.md',content:'# new',expectedHash:snap.hash});
    check(saved.status === 'saved', 'write');
    const before = await invoke('refresh_workspace',mount);
    const fileId = before.files[0].id;
    check(fileId !== id && /^[0-9a-f]{6}$/.test(fileId), 'file ID');
    await invoke('rename_document', {...mount,from:'note.md',to:'next.md'});
    await invoke('create_folder', {...mount,path:'notes'});
    await invoke('move_entry', {...mount,from:'next.md',to:'notes/next.md'});
    await invoke('import_attachment', {...mount,name:'note.txt',content:btoa('attachment'),requireImage:false});
    for (const dir of ['document-layout','annotations','suggestions','views']) {
      const path = '.tano/' + dir + '/' + fileId + '.tano.json';
      const content = JSON.stringify({version:1,workspaceId:space.id,fileId,tables:[],threads:[],suggestions:[]});
      await invoke('create_document', {...personal,path,content});
      let blocked = false;
      try { await invoke('create_document', {...mount,path,content}); } catch { blocked=true; }
      check(blocked, 'mount metadata write allowed');
    }
    await invoke('unmount_workspace',mount);
    check((await invoke('refresh_workspace',personal)).files.length === 5, 'unmount lost metadata');
    check(JSON.parse((await invoke('read_document',{...personal,path:object})).content).id === id, 'object');
    await invoke('create_document',{...personal,path:'.tano/settings.tano.json',content:'{"version":1}'});
    const remount = await invoke('mount_workspace',{path:window.testProject});
    check(remount.id === project.id && remount.files.find(f=>f.path==='notes/next.md')?.id === fileId, 'remount');
    const other = await invoke('mount_workspace',{path:window.otherProject});
    await invoke('move_entry',{...mount,from:'notes/next.md',to:'moved.md',destinationWorkspaceId:other.id});
    const moved = await invoke('refresh_workspace',{workspaceId:other.id});
    check(moved.files[0].id === fileId, 'cross-mount identity');
    await invoke('remove_document',{workspaceId:other.id,path:'moved.md'});
    await invoke('unmount_workspace',{workspaceId:other.id});
    await invoke('remove_empty_folder',{...mount,path:'notes'});
    check((await invoke('refresh_workspace',mount)).files.every(f=>f.path.startsWith('assets')), 'remove');
    await invoke('unmount_workspace',mount);
    await invoke('close_workspace',personal);
    check((await invoke('init_unified_space')).files.length === 6, 'reopen');
    await invoke('close_workspace',personal);
  } catch (e) { error = String(e); }
  await invoke('finish',{error});
});
"#;
    let browser = tmp.path().join("browser");
    let app = tauri::Builder::default()
        .any_thread()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            finish,
            workspace::init_unified_space,
            workspace::mount_workspace,
            workspace::unmount_workspace,
            workspace::refresh_workspace,
            workspace::close_workspace,
            documents::reserve_reference_id,
            documents::create_document,
            documents::read_document,
            documents::write_document,
            documents::rename_document,
            documents::move_entry,
            documents::create_folder,
            documents::remove_document,
            documents::remove_empty_folder,
            attachments::import_attachment
        ])
        .setup(move |app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .data_directory(browser)
            .visible(false)
            .initialization_script(&script)
            .build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(60));
                if RESULT.lock().unwrap().is_none() {
                    handle.exit(1);
                }
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    assert_eq!(
        app.path().app_data_dir().unwrap().canonicalize().unwrap(),
        data.path().canonicalize().unwrap()
    );
    app.run_return(|_, _| {});
    assert_eq!(RESULT.lock().unwrap().as_deref(), Some(""));
    assert!(!project.join(".tano").exists());
    assert!(!other.join(".tano").exists());
    assert!(data
        .path()
        .join("unified-space/.tano/settings.tano.json")
        .is_file());
    let status = std::process::Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(&project)
        .output()
        .unwrap();
    assert!(status.status.success());
    assert_eq!(
        String::from_utf8(status.stdout).unwrap().trim(),
        "?? assets/"
    );
}
