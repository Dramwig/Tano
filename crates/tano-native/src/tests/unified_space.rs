// SPDX-License-Identifier: Apache-2.0
use crate::{
    identity_manifest,
    ipc::{documents::create_local_document, workspace::should_notify_mount_change},
    session_storage, storage,
    workspace::space_store,
    workspace_identity, ActiveSession, Session, SessionMode, SessionSlot, PERSONAL_SPACE_ID,
};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn mount(data: &Path, root: &Path) -> storage::Workspace {
    let cache = data.join("index.sqlite");
    let recent = session_storage::known_identity(&cache, root).unwrap();
    let id = workspace_identity::identity_for_mount(data, root, recent.as_deref()).unwrap();
    let ws = storage::scan_mount(root, &id, &cache).unwrap();
    session_storage::record(&cache, &ws).unwrap();
    ws
}

fn session(root: &Path, id: &str, mode: SessionMode) -> Session {
    Session {
        root: root.to_owned(),
        root_key: storage::native_key(root),
        id: id.into(),
        mode,
        _lock: tempfile::tempfile().unwrap(),
        _watcher: notify::recommended_watcher(|_: notify::Result<notify::Event>| {}).unwrap(),
    }
}

fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let data = tempfile::tempdir().unwrap();
    let root = data.path().join("project");
    fs::create_dir(&root).unwrap();
    let cache = data.path().join("index.sqlite");
    (data, root.canonicalize().unwrap(), cache)
}

#[test]
fn mount_workspace_never_creates_dot_tano() {
    let (data, root, cache) = fixture();
    let ws = mount(data.path(), &root);
    assert!(ws.files.is_empty());
    let mode = SessionMode::Mount;
    let id = &ws.id;
    let clean = || assert!(!root.join(".tano").exists());
    clean();
    create_local_document(mode, &root, id, &cache, "note.md", "first", false).unwrap();
    clean();
    let path = root.join("note.md");
    let snap = storage::read(&path).unwrap();
    assert!(matches!(
        storage::write(&path, "second", &snap.hash).unwrap(),
        storage::WriteResult::Saved { .. }
    ));
    clean();
    storage::rename_mode(&root, id, "note.md", "renamed.md", &cache, mode).unwrap();
    clean();
    fs::create_dir(root.join("notes")).unwrap();
    storage::move_entry_mode(&root, id, "renamed.md", "notes/doc.md", &cache, mode).unwrap();
    assert!(storage::move_entry_mode(
        &root,
        id,
        "notes/doc.md",
        ".tano/objects/abcdef.tano.json",
        &cache,
        mode
    )
    .is_err());
    clean();
    storage::assets::import(&root, "file.txt", b"attachment", false, None).unwrap();
    clean();
    let scanned = storage::scan_mount(&root, id, &cache).unwrap();
    let entry = scanned
        .files
        .iter()
        .find(|e| e.path == "notes/doc.md")
        .unwrap();
    let request = crate::assistant_files::FileChangeRequest {
        workspace_id: id.clone(),
        file_id: entry.id.clone(),
        path: entry.path.clone(),
        expected_hash: storage::hash(b"second"),
        destination: None,
    };
    crate::assistant_files::change(mode, &root, id, &cache, &request, |file| {
        fs::rename(file, data.path().join("recycled")).map_err(|e| e.to_string())
    })
    .unwrap();
    storage::remove_user_folder(&root, "notes").unwrap();
    clean();
    assert!(storage::scan_mount(&root, id, &cache)
        .unwrap()
        .files
        .iter()
        .all(|e| e.path.starts_with("assets")));
    clean();
    assert!(!should_notify_mount_change(Path::new(".tano/config.json")));
    assert!(should_notify_mount_change(Path::new("notes/doc.md")));
}

#[test]
fn mount_workspace_preserves_file_ids_in_sqlite_across_remount() {
    let (data, root, cache) = fixture();
    fs::write(root.join("a.md"), "doc").unwrap();
    let before = mount(data.path(), &root);
    let mut slot = SessionSlot::default();
    slot.mount(ActiveSession::Local(session(
        &root,
        &before.id,
        SessionMode::Mount,
    )));
    assert!(slot.get(PERSONAL_SPACE_ID).is_none());
    storage::rename_mode(
        &root,
        &before.id,
        "a.md",
        "b.md",
        &cache,
        SessionMode::Mount,
    )
    .unwrap();
    slot.unmount(&before.id).unwrap();
    fs::write(root.join("b.md"), "edited").unwrap();
    let after = mount(data.path(), &root);
    assert_eq!(before.id, after.id);
    assert_eq!(before.files[0].id, after.files[0].id);
    assert!(storage::is_short_id(&after.files[0].id));
    assert!(!root.join(".tano").exists());
}

#[test]
fn mount_workspace_ignores_existing_legacy_dot_tano() {
    let (data, root, cache) = fixture();
    fs::create_dir_all(root.join(".tano/objects")).unwrap();
    fs::write(root.join(".tano/config.json"), "broken").unwrap();
    fs::write(root.join(".tano/identities.json"), "broken").unwrap();
    let path = ".tano/objects/aabbcc.tano.json";
    fs::write(root.join(path), "legacy").unwrap();
    fs::write(root.join("a.md"), "keep").unwrap();
    let before = mount(data.path(), &root);
    assert_eq!(before.files.len(), 1);
    assert_eq!(before.files[0].path, "a.md");
    let mounted = session(&root, &before.id, SessionMode::Mount);
    crate::validate_local_session(&mounted).unwrap();
    assert!(mounted.mode.check_path(path).is_err());
    assert_eq!(fs::read_to_string(root.join(path)).unwrap(), "legacy");
    fs::rename(root.join(".tano"), data.path().join("archived")).unwrap();
    crate::validate_local_session(&mounted).unwrap();
    assert!(
        create_local_document(mounted.mode, &root, &mounted.id, &cache, path, "{}", false).is_err()
    );
    let original = storage::read(&root.join("a.md")).unwrap();
    storage::write(&root.join("a.md"), "updated", &original.hash).unwrap();
    assert_eq!(mount(data.path(), &root).files[0].id, before.files[0].id);
    assert!(!root.join(".tano").exists());
}

#[test]
fn unified_space_store_works_with_zero_mounts() {
    let (data, project, cache) = fixture();
    let (root, space) = space_store::init_space_store(data.path(), &cache).unwrap();
    assert_eq!(space.id, PERSONAL_SPACE_ID);
    assert!(space.files.is_empty());
    let mut slot = SessionSlot::default();
    slot.set_space_store(session(&root, &space.id, SessionMode::SpaceStore));
    assert!(slot.as_ref().is_none());
    assert_eq!(slot.get(PERSONAL_SPACE_ID).unwrap().id(), PERSONAL_SPACE_ID);
    let id = storage::reserve_reference_id(&cache, &space.id, &[]).unwrap();
    assert!(storage::is_short_id(&id));
    assert!(storage::claim_external_global(&cache, &space.id, &id).is_err());
    for dir in [
        "objects",
        "views",
        "document-layout",
        "annotations",
        "suggestions",
        "files",
    ] {
        let path = format!(".tano/{dir}/{id}.tano.json");
        create_local_document(
            SessionMode::SpaceStore,
            &root,
            &space.id,
            &cache,
            &path,
            "{}",
            false,
        )
        .unwrap();
        let target = storage::resolve_storage(&root, &path, true).unwrap();
        let hash = storage::read(&target).unwrap().hash;
        assert!(matches!(
            storage::write(&target, "{\"a\":1}", &hash).unwrap(),
            storage::WriteResult::Saved { .. }
        ));
    }
    assert!(create_local_document(
        SessionMode::SpaceStore,
        &root,
        &space.id,
        &cache,
        "user.md",
        "",
        false
    )
    .is_err());
    let mounted = mount(data.path(), &project);
    slot.mount(ActiveSession::Local(session(
        &project,
        &mounted.id,
        SessionMode::Mount,
    )));
    slot.unmount(&mounted.id);
    assert_eq!(slot.space_store().unwrap().root, root);
    assert_eq!(
        space_store::init_space_store(data.path(), &cache)
            .unwrap()
            .1
            .files
            .len(),
        6
    );
    assert!(!root.join(".tano/config.json").exists());
    assert!(!project.join(".tano").exists());
}

fn legacy(root: &Path, cache: &Path, file_id: &str) -> String {
    let id = storage::workspace_identity(root).unwrap();
    fs::write(root.join("note.md"), "old").unwrap();
    let manifest = identity_manifest::IdentityManifest {
        format: 1,
        workspace_id: id.clone(),
        revision: 1,
        reserved_ids: vec![file_id.into()],
        files: vec![identity_manifest::IdentityFile {
            path: "note.md".into(),
            id: file_id.into(),
            hash: storage::hash(b"old"),
            version: 1,
            deleted: false,
        }],
    };
    fs::write(
        root.join(".tano/identities.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    fs::create_dir(root.join(".tano/suggestions")).unwrap();
    fs::write(
        root.join(format!(".tano/suggestions/{file_id}.tano.json")),
        serde_json::json!({"version":1,"workspaceId":id,"fileId":file_id,"suggestions":[]})
            .to_string(),
    )
    .unwrap();
    session_storage::record(
        cache,
        &storage::Workspace {
            id: id.clone(),
            name: "legacy".into(),
            path: storage::display_path(root),
            files: vec![],
            newly_created: None,
            reinitialized: None,
            #[cfg(feature = "ssh")]
            remote: None,
        },
    )
    .unwrap();
    id
}

#[test]
fn unified_space_migrates_legacy_dot_tano_non_destructively() {
    let (data, project, cache) = fixture();
    let id = legacy(&project, &cache, "abcdef");
    let path = ".tano/objects/a1b2c3.tano.json";
    fs::create_dir(project.join(".tano/objects")).unwrap();
    fs::write(project.join(path), "{\"id\":\"a1b2c3\"}").unwrap();
    fs::write(project.join(".tano/mcp.json"), "private").unwrap();
    let before = fs::read(project.join(".tano/identities.json")).unwrap();
    let (root, space) = space_store::init_space_store(data.path(), &cache).unwrap();
    assert_eq!(space.files.len(), 2);
    assert_eq!(
        fs::read(project.join(path)).unwrap(),
        fs::read(root.join(path)).unwrap()
    );
    assert!(!root.join(".tano/mcp.json").exists());
    assert!(!root.join(".tano/identities.json").exists());
    let mounted = mount(data.path(), &project);
    assert_eq!(mounted.id, id);
    assert_eq!(mounted.files[0].id, "abcdef");
    assert_eq!(
        fs::read(project.join(".tano/identities.json")).unwrap(),
        before
    );
    fs::write(root.join(path), "newer").unwrap();
    fs::write(project.join(".tano/objects/000000.tano.json"), "late").unwrap();
    space_store::init_space_store(data.path(), &cache).unwrap();
    assert_eq!(fs::read_to_string(root.join(path)).unwrap(), "newer");
    assert!(!root.join(".tano/objects/000000.tano.json").exists());
    assert!(project.join(path).exists());
}

#[test]
fn global_6hex_id_uniqueness_across_mounts() {
    let (data, first, cache) = fixture();
    let second = data.path().join("second");
    fs::create_dir(&second).unwrap();
    let second = second.canonicalize().unwrap();
    for root in [&first, &second] {
        legacy(root, &cache, "112233");
    }
    let (store, _) = space_store::init_space_store(data.path(), &cache).unwrap();
    let mut ids = std::collections::HashSet::new();
    for root in [&first, &second] {
        let ws = mount(data.path(), root);
        let id = &ws.files[0].id;
        assert!(ids.insert(id.clone()));
        assert_eq!(&mount(data.path(), root).files[0].id, id);
        let bytes = fs::read(store.join(format!(".tano/suggestions/{id}.tano.json"))).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(value["fileId"], *id);
        assert_eq!(value["workspaceId"], PERSONAL_SPACE_ID);
        assert!(
            fs::read_to_string(root.join(".tano/suggestions/112233.tano.json"))
                .unwrap()
                .contains(&ws.id)
        );
        for i in 0..50 {
            fs::write(root.join(format!("{i}.md")), b"note").unwrap();
        }
        for entry in mount(data.path(), root)
            .files
            .iter()
            .filter(|e| e.path != "note.md")
        {
            assert!(storage::is_short_id(&entry.id) && ids.insert(entry.id.clone()));
        }
    }
    assert!(ids.contains("112233"));
    let db = storage::database(&cache).unwrap();
    for id in ids {
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM reference_ids WHERE id=?1",
                [id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
    }
}

#[test]
fn moving_between_mounts_preserves_the_global_id_and_does_not_overwrite() {
    let (data, root, cache) = fixture();
    let dst = data.path().join("dst");
    fs::create_dir(&dst).unwrap();
    let dst = dst.canonicalize().unwrap();
    fs::write(root.join("file.md"), "source").unwrap();
    fs::write(dst.join("occupied.md"), "keep").unwrap();
    let first = mount(data.path(), &root);
    let second = mount(data.path(), &dst);
    let source = session(&root, &first.id, SessionMode::Mount);
    let destination = session(&dst, &second.id, SessionMode::Mount);
    assert!(
        storage::move_between_mounts(&source, &destination, "file.md", "occupied.md", &cache)
            .is_err()
    );
    assert_eq!(fs::read_to_string(dst.join("occupied.md")).unwrap(), "keep");
    storage::move_between_mounts(&source, &destination, "file.md", "new/doc.md", &cache).unwrap();
    assert!(mount(data.path(), &root).files.is_empty());
    let after = mount(data.path(), &dst);
    let moved = after.files.iter().find(|f| f.path == "new/doc.md").unwrap();
    assert_eq!(first.files[0].id, moved.id);
    assert!(!root.join(".tano").exists() && !dst.join(".tano").exists());
}
