use super::scan::walk;
use super::*;
use rusqlite::Connection;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[cfg(test)]
mod empty_folder_tests {
    use super::*;

    #[test]
    fn empty_folder_removal_preserves_hidden_children_and_checks_workspace() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let id = workspace_identity(&root).unwrap();
        fs::create_dir(root.join("folder")).unwrap();
        fs::write(root.join("folder/.hidden"), "keep").unwrap();
        assert!(remove_empty_folder(&root, &id, "folder").is_err());
        assert_eq!(
            fs::read_to_string(root.join("folder/.hidden")).unwrap(),
            "keep"
        );
        fs::remove_file(root.join("folder/.hidden")).unwrap();
        assert!(remove_empty_folder(&root, "wrong-workspace", "folder").is_err());
        assert!(remove_empty_folder(&root, &id, "../outside").is_err());
        assert!(remove_empty_folder(&root, &id, "").is_err());
        assert!(remove_empty_folder(&root, &id, ".tano").is_err());
        remove_empty_folder(&root, &id, "folder").unwrap();
        assert!(!root.join("folder").exists());
    }
}

#[cfg(test)]
mod protocol_vector_tests {
    use super::*;

    #[test]
    fn matches_shared_protocol_vectors() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/protocol/protocol-vectors.json");
        if !path.exists() {
            return;
        }
        let vectors: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(
            tano_protocol::WORKSPACE_DATA_DIRECTORY,
            vectors["constants"]["WORKSPACE_DATA_DIRECTORY"]
                .as_str()
                .unwrap()
        );
        assert_eq!(
            tano_protocol::OBJECT_DIRECTORY,
            vectors["constants"]["OBJECT_DIRECTORY"].as_str().unwrap()
        );
        assert_eq!(
            tano_protocol::WORKSPACE_CAPABILITY_PATH,
            vectors["constants"]["WORKSPACE_CAPABILITY_PATH"]
                .as_str()
                .unwrap()
        );
        assert_eq!(
            tano_protocol::WORKSPACE_SETTINGS_PATH,
            vectors["constants"]["WORKSPACE_SETTINGS_PATH"]
                .as_str()
                .unwrap()
        );
        assert_eq!(
            tano_protocol::WORKSPACE_RELATION_PATH,
            vectors["constants"]["WORKSPACE_RELATION_PATH"]
                .as_str()
                .unwrap()
        );
        for item in vectors["hashes"].as_array().unwrap() {
            let input = item["input"].as_str().unwrap().as_bytes();
            let expected = item["sha256"].as_str().unwrap();
            assert_eq!(hash(input), expected);
            assert_eq!(tano_protocol::content_hash(input), expected);
        }
        for id in vectors["shortIds"]["valid"].as_array().unwrap() {
            let s = id.as_str().unwrap();
            assert!(is_short_id(s), "{s}");
        }
        for id in vectors["shortIds"]["invalid"].as_array().unwrap() {
            let s = id.as_str().unwrap();
            assert!(!is_short_id(s), "{s}");
        }
        for p in vectors["workspaceInternalPaths"]["valid"]
            .as_array()
            .unwrap()
        {
            let s = p.as_str().unwrap();
            assert!(tano_protocol::is_workspace_internal_path(s), "{s}");
        }
        for p in vectors["workspaceInternalPaths"]["invalid"]
            .as_array()
            .unwrap()
        {
            let s = p.as_str().unwrap();
            assert!(!tano_protocol::is_workspace_internal_path(s), "{s}");
        }
        for p in vectors["workspaceDataPaths"]["valid"].as_array().unwrap() {
            let s = p.as_str().unwrap();
            assert!(tano_protocol::is_workspace_data_path(s), "{s}");
            assert!(is_workspace_data_path(s), "{s}");
        }
        for p in vectors["workspaceDataPaths"]["invalid"].as_array().unwrap() {
            let s = p.as_str().unwrap();
            assert!(!tano_protocol::is_workspace_data_path(s), "{s}");
            assert!(!is_workspace_data_path(s), "{s}");
        }
    }
}

#[test]
fn file_core_portable_views_metadata_and_binary_revisions_survive_index_rebuild() {
    let temp = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("first.sqlite");
    let id = workspace_identity(temp.path()).unwrap();
    fs::write(temp.path().join("paper.pdf"), b"%PDF-1.7 first").unwrap();
    let first = scan(temp.path(), &id, &db).unwrap();
    let file_id = first.files[0].id.clone();
    assert_eq!(first.files[0].content_hash, Some(hash(b"%PDF-1.7 first")));
    fs::create_dir_all(temp.path().join(".tano/views")).unwrap();
    fs::create_dir_all(temp.path().join(".tano/files")).unwrap();
    let metadata = format!(".tano/files/{file_id}.tano.json");
    let view = ".tano/views/research.tano.json";
    create(
        &resolve_storage(&fs::canonicalize(temp.path()).unwrap(), &metadata, false).unwrap(),
        "{\"tags\":[\"paper\"]}",
    )
    .unwrap();
    create(
        &resolve_storage(&fs::canonicalize(temp.path()).unwrap(), view, false).unwrap(),
        "{\"sources\":[]}",
    )
    .unwrap();
    let base = read(&temp.path().join(&metadata)).unwrap();
    fs::write(temp.path().join(&metadata), "{\"tags\":[\"external\"]}").unwrap();
    assert!(matches!(
        write(&temp.path().join(&metadata), "{}", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    fs::rename(
        temp.path().join("paper.pdf"),
        temp.path().join("renamed.pdf"),
    )
    .unwrap();
    fs::write(temp.path().join("renamed.pdf"), b"%PDF-1.7 changed").unwrap();
    let next = scan(temp.path(), &id, &db).unwrap();
    let file = next.files.iter().find(|file| file.id == file_id).unwrap();
    assert_eq!(file.path, "renamed.pdf");
    assert_eq!(file.content_hash, Some(hash(b"%PDF-1.7 changed")));
    let rebuilt = scan(temp.path(), &id, &cache.path().join("rebuilt.sqlite")).unwrap();
    assert_eq!(
        rebuilt
            .files
            .iter()
            .find(|file| file.path == "renamed.pdf")
            .unwrap()
            .id,
        file_id
    );
    assert!(rebuilt.files.iter().any(|file| file.path == metadata));
    assert!(rebuilt.files.iter().any(|file| file.path == view));
    assert!(!is_workspace_data_path(".tano/views/../escape.tano.json"));
    assert!(!is_workspace_data_path(".tano/files/not-an-id.tano.json"));
}

#[test]
fn large_binary_has_a_streamed_revision_and_content_move_identity() {
    let temp = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("cache.sqlite");
    fs::File::create(temp.path().join("large.bin"))
        .unwrap()
        .set_len(51 * 1024 * 1024)
        .unwrap();
    let first = scan(temp.path(), "workspace", &db).unwrap();
    assert_eq!(first.files[0].content_hash.as_ref().unwrap().len(), 64);
    database(&db)
        .unwrap()
        .execute("UPDATE files SET native_key=''", [])
        .unwrap();
    fs::rename(temp.path().join("large.bin"), temp.path().join("moved.bin")).unwrap();
    let after = scan(temp.path(), "workspace", &db).unwrap();
    assert_eq!(first.files[0].id, after.files[0].id);
    assert_eq!(first.files[0].content_hash, after.files[0].content_hash);
}

#[test]
fn display_path_handles_windows_local_and_unc_prefixes() {
    assert_eq!(display_path(Path::new(r"\\?\C:\Notes")), r"C:\Notes");
    assert_eq!(
        display_path(Path::new(r"\\?\UNC\server\share\Notes")),
        r"\\server\share\Notes"
    );
}

#[test]
fn duplicate_entry_preserves_contents_and_chooses_unused_sibling_names() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    fs::write(root.join("note.md"), "原文").unwrap();
    fs::write(root.join("note 副本.md"), "原有副本").unwrap();
    assert_eq!(duplicate_entry(&root, "note.md").unwrap(), "note 副本 2.md");
    assert_eq!(
        fs::read_to_string(root.join("note 副本.md")).unwrap(),
        "原有副本"
    );
    assert_eq!(
        fs::read_to_string(root.join("note 副本 2.md")).unwrap(),
        "原文"
    );

    fs::create_dir_all(root.join("资料/子目录")).unwrap();
    fs::write(root.join("资料/子目录/image.bin"), [0, 1, 255]).unwrap();
    assert_eq!(duplicate_entry(&root, "资料").unwrap(), "资料 副本");
    assert_eq!(
        fs::read(root.join("资料 副本/子目录/image.bin")).unwrap(),
        [0, 1, 255]
    );
    assert_eq!(duplicate_entry(&root, "资料").unwrap(), "资料 副本 2");
    assert!(duplicate_entry(&root, "../outside").is_err());
}

#[cfg(unix)]
#[test]
fn duplicate_entry_rejects_nested_symlinks_before_creating_a_destination() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    fs::create_dir(root.join("资料")).unwrap();
    std::os::unix::fs::symlink(temp.path(), root.join("资料/shortcut")).unwrap();
    assert!(duplicate_entry(&root, "资料").is_err());
    assert!(!root.join("资料 副本").exists());
}

#[test]
fn walk_stops_at_entry_limit_even_in_one_directory() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    for name in ["one.md", "two.md", "three.md"] {
        fs::write(root.join(name), name).unwrap();
    }
    let mut entries = Vec::new();
    let error = walk(
        &root,
        &root,
        &mut entries,
        2,
        &mut 0,
        crate::SessionMode::Managed,
    )
    .unwrap_err();
    assert!(error.contains("超过 2 个文件或文件夹"));
    assert_eq!(entries.len(), 2);
}

#[test]
fn reject_escape_and_hidden_paths() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    for path in [
        "../outside.md",
        "/outside.md",
        "C:/outside.md",
        ".tano/config.json",
        "a\\b.md",
    ] {
        assert!(resolve(&root, path, false).is_err(), "{path}");
    }
    assert!(resolve(&root, "note.md", false).is_ok());
}

#[test]
fn stale_save_preserves_external_file() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("note.md");
    create(&path, "base").unwrap();
    let base = read(&path).unwrap();
    fs::write(&path, "agent").unwrap();
    assert!(matches!(
        write(&path, "human", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(read(&path).unwrap().content, "agent");
}

#[test]
fn atomic_save_create_and_deleted_file() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("note.md");
    create(&path, "同页").unwrap();
    assert!(create(&path, "overwrite").is_err());
    let base = read(&path).unwrap();
    assert!(matches!(
        write(&path, "hello", &base.hash).unwrap(),
        WriteResult::Saved { .. }
    ));
    assert_eq!(read(&path).unwrap().content, "hello");
    fs::remove_file(&path).unwrap();
    assert!(matches!(
        write(&path, "resurrect", &base.hash).unwrap(),
        WriteResult::Missing
    ));
}

#[test]
fn identity_survives_rename_and_external_rename() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache_dir = tempfile::tempdir().unwrap();
    let db = cache_dir.path().join("cache.sqlite");
    let workspace_id = workspace_identity(&root).unwrap();
    assert_eq!(workspace_id, workspace_identity(&root).unwrap());
    create(&root.join("first.md"), "content").unwrap();
    let first = scan(&root, &workspace_id, &db).unwrap();
    rename(&root, &workspace_id, "first.md", "next.md", &db).unwrap();
    let next = scan(&root, &workspace_id, &db).unwrap();
    assert_eq!(first.files[0].id, next.files[0].id);
    fs::rename(root.join("next.md"), root.join("external.md")).unwrap();
    let external = scan(&root, &workspace_id, &db).unwrap();
    assert_eq!(first.files[0].id, external.files[0].id);
}

#[cfg(any(windows, target_os = "linux", target_os = "android"))]
#[test]
fn moving_a_folder_keeps_descendant_identities_and_never_overwrites() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache_dir = tempfile::tempdir().unwrap();
    let db = cache_dir.path().join("cache.sqlite");
    let workspace_id = workspace_identity(&root).unwrap();
    fs::create_dir(root.join("source")).unwrap();
    fs::create_dir(root.join("source/nested")).unwrap();
    fs::create_dir(root.join("archive")).unwrap();
    create(&root.join("source/nested/note.md"), "content").unwrap();
    fs::write(root.join("source/image.png"), b"image").unwrap();
    let before = scan(&root, &workspace_id, &db).unwrap();
    let note_id = before
        .files
        .iter()
        .find(|entry| entry.path == "source/nested/note.md")
        .unwrap()
        .id
        .clone();
    let image_id = before
        .files
        .iter()
        .find(|entry| entry.path == "source/image.png")
        .unwrap()
        .id
        .clone();

    move_entry(&root, &workspace_id, "source", "archive/source", &db).unwrap();
    let after = scan(&root, &workspace_id, &db).unwrap();
    assert_eq!(
        after
            .files
            .iter()
            .find(|entry| entry.path == "archive/source/nested/note.md")
            .unwrap()
            .id,
        note_id
    );
    assert_eq!(
        after
            .files
            .iter()
            .find(|entry| entry.path == "archive/source/image.png")
            .unwrap()
            .id,
        image_id
    );
    assert!(!root.join("source").exists());
    assert!(move_entry(
        &root,
        &workspace_id,
        "archive/source",
        "archive/source/nested/copy",
        &db
    )
    .is_err());
    fs::create_dir(root.join("source")).unwrap();
    assert!(move_entry(&root, &workspace_id, "archive/source", "source", &db).is_err());
    assert_eq!(
        fs::read(root.join("archive/source/image.png")).unwrap(),
        b"image"
    );
}

#[test]
fn binary_identity_survives_rename_and_in_place_edit() {
    let temp = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("cache.sqlite");
    let source = temp.path().join("image.bin");
    let target = temp.path().join("renamed.bin");
    fs::write(&source, [0, 255, 128, 1]).unwrap();
    let first = scan(temp.path(), "workspace", &db).unwrap();
    fs::rename(&source, &target).unwrap();
    fs::write(&target, [2, 254, 129, 3]).unwrap();
    let next = scan(temp.path(), "workspace", &db).unwrap();
    assert_eq!(first.files[0].id, next.files[0].id);
    assert_eq!(next.files[0].path, "renamed.bin");
    let version: i64 = database(&db)
        .unwrap()
        .query_row(
            "SELECT version FROM files WHERE path='renamed.bin'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(version, 2);
    // Identical content in two different files must not collapse their identities.
    fs::copy(&target, &source).unwrap();
    let copied = scan(temp.path(), "workspace", &db).unwrap();
    assert_ne!(copied.files[0].id, copied.files[1].id);
}

#[test]
fn identity_follows_exchanged_files_and_does_not_transfer_to_a_replacement() {
    let temp = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("cache.sqlite");
    let root = temp.path();
    fs::write(root.join("first.md"), "first document marker").unwrap();
    fs::write(root.join("second.md"), "second document marker").unwrap();
    let ids = |snapshot: Workspace| -> HashMap<String, String> {
        snapshot
            .files
            .into_iter()
            .map(|entry| (entry.path, entry.id))
            .collect()
    };
    let before = ids(scan(root, "workspace", &db).unwrap());
    fs::rename(root.join("first.md"), root.join("temporary.md")).unwrap();
    fs::rename(root.join("second.md"), root.join("first.md")).unwrap();
    fs::rename(root.join("temporary.md"), root.join("second.md")).unwrap();
    fs::write(
        root.join("second.md"),
        "first document edited during exchange",
    )
    .unwrap();
    let exchanged = ids(scan(root, "workspace", &db).unwrap());
    assert_eq!(exchanged["first.md"], before["second.md"]);
    assert_eq!(exchanged["second.md"], before["first.md"]);
    let hits = crate::search::query(&db, "workspace", "edited during exchange").unwrap();
    assert_eq!(hits[0].id, before["first.md"]);
    assert_eq!(hits[0].path, "second.md");
    fs::rename(root.join("first.md"), root.join("moved.md")).unwrap();
    fs::write(root.join("first.md"), "new document occupies old path").unwrap();
    let replaced = ids(scan(root, "workspace", &db).unwrap());
    assert_eq!(replaced["moved.md"], before["second.md"]);
    assert_ne!(replaced["first.md"], before["second.md"]);
    assert_ne!(replaced["first.md"], before["first.md"]);
    assert_eq!(replaced.values().collect::<HashSet<_>>().len(), 3);
    // Atomic-save tools replace an inode without moving the original file
    // elsewhere. That remains an edit of the same path/UUID.
    let saved = read(&root.join("first.md")).unwrap();
    assert!(matches!(
        write(&root.join("first.md"), "atomic editor update", &saved.hash).unwrap(),
        WriteResult::Saved { .. }
    ));
    let atomic = ids(scan(root, "workspace", &db).unwrap());
    assert_eq!(atomic["first.md"], replaced["first.md"]);
}

#[cfg(not(target_os = "android"))]
#[test]
fn a_new_hardlink_does_not_steal_the_existing_paths_identity() {
    let temp = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("cache.sqlite");
    fs::write(temp.path().join("original.md"), "shared bytes").unwrap();
    let before = scan(temp.path(), "workspace", &db).unwrap();
    fs::hard_link(
        temp.path().join("original.md"),
        temp.path().join("alias.md"),
    )
    .unwrap();
    let after = scan(temp.path(), "workspace", &db).unwrap();
    assert_eq!(
        after
            .files
            .iter()
            .find(|entry| entry.path == "original.md")
            .unwrap()
            .id,
        before.files[0].id
    );
    assert_ne!(after.files[0].id, after.files[1].id);
    // If both hardlink paths move, their shared native key is ambiguous.
    // A new equal-content file at the old path cannot claim either UUID.
    fs::rename(
        temp.path().join("original.md"),
        temp.path().join("moved-original.md"),
    )
    .unwrap();
    fs::rename(
        temp.path().join("alias.md"),
        temp.path().join("moved-alias.md"),
    )
    .unwrap();
    fs::write(temp.path().join("original.md"), "shared bytes").unwrap();
    let moved = scan(temp.path(), "workspace", &db).unwrap();
    for entry in &moved.files {
        assert!(after.files.iter().all(|old| old.id != entry.id));
    }
    assert_eq!(
        moved
            .files
            .iter()
            .map(|entry| &entry.id)
            .collect::<HashSet<_>>()
            .len(),
        3
    );
}

#[test]
fn replaces_non_short_cached_identities_without_rewriting_content() {
    let temp = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("cache.sqlite");
    fs::write(temp.path().join("note.md"), "old").unwrap();
    let connection = Connection::open(&db).unwrap();
    connection.execute_batch("CREATE TABLE files (workspace_id TEXT NOT NULL, path TEXT NOT NULL, id TEXT NOT NULL, hash TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id,path));").unwrap();
    connection
        .execute(
            "INSERT INTO files VALUES ('workspace','note.md','retained-id',?1,7,0)",
            [hash(b"old")],
        )
        .unwrap();
    drop(connection);
    let migrated = scan(temp.path(), "workspace", &db).unwrap();
    assert!(is_short_id(&migrated.files[0].id));
    assert_eq!(
        fs::read_to_string(temp.path().join("note.md")).unwrap(),
        "old"
    );
    assert_eq!(
        scan(temp.path(), "workspace", &db).unwrap().files[0].id,
        migrated.files[0].id
    );
    let connection = database(&db).unwrap();
    let (version, key): (i64, String) = connection
        .query_row(
            "SELECT version,native_key FROM files WHERE path='note.md'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(version, 7);
    assert!(!key.is_empty());
}

#[test]
fn rename_candidates_keep_ambiguous_hashes_separate() {
    let temp = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("cache.sqlite");
    for name in ["one.md", "two.md"] {
        fs::write(temp.path().join(name), "identical content").unwrap();
    }
    let first = scan(temp.path(), "workspace", &db).unwrap();
    // Simulate a legacy/cross-volume cache with no native identity: two
    // vanished equal-content files must not be assigned by iteration order.
    database(&db)
        .unwrap()
        .execute("UPDATE files SET native_key=''", [])
        .unwrap();
    fs::rename(temp.path().join("one.md"), temp.path().join("new-one.md")).unwrap();
    fs::rename(temp.path().join("two.md"), temp.path().join("new-two.md")).unwrap();
    let next = scan(temp.path(), "workspace", &db).unwrap();
    assert_ne!(next.files[0].id, next.files[1].id);
    for file in &next.files {
        assert!(first.files.iter().all(|old| old.id != file.id));
    }

    // Native identities distinguish identical content, including a source
    // renamed and edited while another equal-content source also moves.
    fs::rename(
        temp.path().join("new-one.md"),
        temp.path().join("final-one.md"),
    )
    .unwrap();
    fs::write(temp.path().join("final-one.md"), "changed while renamed").unwrap();
    fs::rename(
        temp.path().join("new-two.md"),
        temp.path().join("final-two.md"),
    )
    .unwrap();
    let final_scan = scan(temp.path(), "workspace", &db).unwrap();
    assert_eq!(next.files[0].id, final_scan.files[0].id);
    assert_eq!(next.files[1].id, final_scan.files[1].id);
}

#[test]
fn one_missing_identity_is_not_assigned_to_either_equal_content_copy() {
    let directory = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(directory.path()).unwrap();
    let id = workspace_identity(&root).unwrap();
    let cache = data.path().join("index.sqlite");
    fs::write(root.join("old.md"), "same bytes").unwrap();
    let original = scan(&root, &id, &cache).unwrap().files[0].id.clone();
    fs::rename(root.join("old.md"), root.join("copy-a.md")).unwrap();
    fs::write(root.join("copy-b.md"), "same bytes").unwrap();
    fs::remove_file(&cache).unwrap();
    let restored = scan(&root, &id, &cache).unwrap();
    assert_eq!(restored.files.len(), 2);
    assert!(restored.files.iter().all(|file| file.id != original));
    assert_ne!(restored.files[0].id, restored.files[1].id);
    assert!(crate::identity_manifest::read(&root, &id)
        .unwrap()
        .unwrap()
        .reserved_ids
        .contains(&original));
}

#[test]
fn rename_never_overwrites_an_existing_document() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache_dir = tempfile::tempdir().unwrap();
    let db = cache_dir.path().join("cache.sqlite");
    create(&root.join("source.md"), "human").unwrap();
    create(&root.join("destination.md"), "agent").unwrap();
    assert!(rename(&root, "workspace", "source.md", "destination.md", &db).is_err());
    assert_eq!(read(&root.join("source.md")).unwrap().content, "human");
    assert_eq!(read(&root.join("destination.md")).unwrap().content, "agent");
}

#[test]
fn rejects_non_utf8_without_modifying_the_file() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("legacy.md");
    let original = [0xff, 0xfe, 0x61, 0x00];
    fs::write(&path, original).unwrap();
    assert!(read(&path).is_err());
    assert!(write(&path, "new", &hash(&original)).is_err());
    assert_eq!(fs::read(&path).unwrap(), original);
}

#[test]
fn invalid_workspace_configuration_is_not_replaced() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join(".tano");
    fs::create_dir(&dir).unwrap();
    let path = dir.join("config.json");
    fs::write(&path, "invalid JSON").unwrap();
    assert!(workspace_identity(temp.path()).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "invalid JSON");
}

#[test]
fn unsupported_workspace_formats_stop_open_and_active_session_writes() {
    let temp = tempfile::tempdir().unwrap();
    let id = workspace_identity(temp.path()).unwrap();
    let config = temp.path().join(".tano/config.json");
    let note = temp.path().join("note.md");
    fs::write(&note, "external content").unwrap();
    for format in [
        serde_json::json!(2),
        serde_json::json!(0),
        serde_json::json!(-1),
        serde_json::json!(1.5),
        serde_json::json!("1"),
        serde_json::Value::Null,
    ] {
        let bytes = serde_json::to_vec(&serde_json::json!({"id": id, "format": format})).unwrap();
        fs::write(&config, &bytes).unwrap();
        assert!(workspace_identity(temp.path())
            .unwrap_err()
            .contains("数据格式"));
        assert!(assert_workspace_identity(temp.path(), &id).is_err());
        assert_eq!(fs::read(&config).unwrap(), bytes);
        assert_eq!(fs::read_to_string(&note).unwrap(), "external content");
    }
    fs::write(&config, serde_json::json!({"id": id}).to_string()).unwrap();
    assert_eq!(workspace_identity(temp.path()).unwrap(), id);
}

#[test]
fn old_hidden_data_is_ignored_and_never_migrated() {
    let temp = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache = data.path().join("index.sqlite");
    fs::create_dir_all(root.join(".workspace/objects")).unwrap();
    let old_id = Uuid::new_v4().to_string();
    let config = serde_json::json!({ "id": old_id, "format": 1 }).to_string();
    fs::write(root.join(".workspace/config.json"), &config).unwrap();
    fs::write(
        root.join(".workspace/objects/a00001.tano.json"),
        "original bytes",
    )
    .unwrap();
    fs::write(root.join("note.md"), "# Note").unwrap();

    let id = workspace_identity(&root).unwrap();
    assert_ne!(id, old_id);
    assert_eq!(workspace_identity(&root).unwrap(), id);
    let indexed = scan(&root, &id, &cache).unwrap();
    assert_eq!(indexed.files.len(), 1);
    assert_eq!(indexed.files[0].path, "note.md");
    assert_eq!(
        fs::read_to_string(root.join(".workspace/config.json")).unwrap(),
        config
    );
    assert_eq!(
        fs::read_to_string(root.join(".workspace/objects/a00001.tano.json")).unwrap(),
        "original bytes"
    );
    assert!(!root.join(".tano/objects").exists());

    for path in [
        ".workspace/config.json",
        ".workspace/objects/a00001.tano.json",
        ".workspace/capabilities.json",
        ".workspace/relations.tano-relations.json",
        ".workspace/conflicts/copy.json",
    ] {
        assert!(!is_workspace_data_path(path));
        assert!(resolve_storage(&root, path, false).is_err());
        assert!(ensure_file_parent(&root, path).is_err());
    }
    assert!(!is_workspace_data_directory(".workspace"));
    for path in [
        ".tano/annotations/a0b1c2.tano.json",
        ".tano/discussions/a0b1c2.tano.json",
        ".tano/document-layout/a0b1c2.tano.json",
        ".tano/suggestions/a0b1c2.tano.json",
        ".tano/rules/assistant.md",
        ".tano/templates/a0b1c2.md",
    ] {
        assert!(is_workspace_data_path(path));
        assert!(ensure_file_parent(&root, path).is_ok());
        assert!(resolve_storage(&root, path, false).is_ok());
    }
    assert!(!is_workspace_data_path(
        ".tano/annotations/not-an-id.tano.json"
    ));
    assert!(!is_workspace_data_directory(".workspace/objects"));
}

#[test]
fn unrelated_hidden_configs_do_not_affect_tano_identity() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let id = workspace_identity(&root).unwrap();
    let config = fs::read(root.join(".tano/config.json")).unwrap();
    fs::create_dir(root.join(".workspace")).unwrap();
    let old = root.join(".workspace/config.json");
    fs::write(&old, "invalid JSON").unwrap();
    assert_eq!(workspace_identity(&root).unwrap(), id);
    assert_eq!(fs::read_to_string(&old).unwrap(), "invalid JSON");
    assert_eq!(fs::read(root.join(".tano/config.json")).unwrap(), config);
    assert!(resolve_storage(&root, ".tano/config.json", true).is_err());
}

#[test]
fn data_tables_are_portable_and_use_compared_writes() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache = tempfile::tempdir().unwrap();
    let id = workspace_identity(&root).unwrap();
    let relative = ".tano/tables/a0b1c2.tano.json";
    let path = ensure_file_parent(&root, relative).unwrap();
    create(&path, r#"{"version":1,"id":"a0b1c2","rows":[]}"#).unwrap();
    let base = read(&path).unwrap();
    let scanned = scan(&root, &id, &cache.path().join("index.sqlite")).unwrap();
    assert!(scanned.files.iter().any(|entry| entry.path == relative));
    fs::write(&path, "external table").unwrap();
    assert!(matches!(
        write(&path, "local table", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(read(&path).unwrap().content, "external table");
    for invalid in [
        ".tano/tables/not-an-id.tano.json",
        ".tano/tables/../config.json",
        ".tano/tables/ABCDEF.tano.json",
    ] {
        assert!(resolve_storage(&root, invalid, false).is_err());
    }
}

#[test]
fn visible_data_tables_move_duplicate_and_save_as_ordinary_workspace_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("index.sqlite");
    let workspace_id = workspace_identity(&root).unwrap();
    fs::create_dir(root.join("研究")).unwrap();
    let source = resolve(&root, "研究/候选.table.json", false).unwrap();
    create(&source, r#"{"version":1,"id":"a0b1c2","rows":[]}"#).unwrap();
    let scanned = scan(&root, &workspace_id, &db).unwrap();
    let file_id = scanned
        .files
        .iter()
        .find(|file| file.path == "研究/候选.table.json")
        .unwrap()
        .id
        .clone();
    rename(
        &root,
        &workspace_id,
        "研究/候选.table.json",
        "研究/改名.table.json",
        &db,
    )
    .unwrap();
    move_entry(&root, &workspace_id, "研究", "归档", &db).unwrap();
    let moved = scan(&root, &workspace_id, &db).unwrap();
    assert_eq!(
        moved
            .files
            .iter()
            .find(|file| file.path == "归档/改名.table.json")
            .unwrap()
            .id,
        file_id
    );
    let path = resolve(&root, "归档/改名.table.json", true).unwrap();
    let base = read(&path).unwrap();
    assert!(matches!(
        write(&path, "changed", &base.hash).unwrap(),
        WriteResult::Saved { .. }
    ));
    assert!(matches!(
        write(&path, "stale", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(
        duplicate_entry(&root, "归档/改名.table.json").unwrap(),
        "归档/改名 副本.table.json"
    );
    assert_eq!(
        read(&root.join("归档/改名 副本.table.json"))
            .unwrap()
            .content,
        "changed"
    );
    assert!(!source.exists());
    assert!(resolve(&root, "../outside.table.json", false).is_err());
}

#[test]
fn table_layout_files_are_portable_and_use_compared_writes() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache = tempfile::tempdir().unwrap();
    let id = workspace_identity(&root).unwrap();
    let relative = ".tano/document-layout/a0b1c2.tano.json";
    let path = ensure_file_parent(&root, relative).unwrap();
    create(&path, r#"{"version":1,"fileId":"a0b1c2","tables":[]}"#).unwrap();
    let base = read(&path).unwrap();
    let scanned = scan(&root, &id, &cache.path().join("index.sqlite")).unwrap();
    assert!(scanned.files.iter().any(|entry| entry.path == relative));
    fs::write(&path, "external layout").unwrap();
    assert!(matches!(
        write(&path, "local layout", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(read(&path).unwrap().content, "external layout");
    assert!(resolve_storage(&root, ".tano/document-layout/not-an-id.tano.json", false).is_err());
}

#[test]
fn suggestion_files_are_portable_and_never_overwrite_external_edits() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache = tempfile::tempdir().unwrap();
    let id = workspace_identity(&root).unwrap();
    let relative = ".tano/suggestions/a0b1c2.tano.json";
    let path = ensure_file_parent(&root, relative).unwrap();
    create(&path, r#"{"version":1,"suggestions":[]}"#).unwrap();
    let base = read(&path).unwrap();
    let scanned = scan(&root, &id, &cache.path().join("index.sqlite")).unwrap();
    assert!(scanned.files.iter().any(|entry| entry.path == relative));
    fs::write(&path, "external suggestion review").unwrap();
    assert!(matches!(
        write(&path, "local suggestion review", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(read(&path).unwrap().content, "external suggestion review");
    assert!(resolve_storage(&root, ".tano/suggestions/not-an-id.tano.json", false).is_err());
    assert!(resolve_storage(&root, ".tano/suggestions/../config.json", false).is_err());
}

#[test]
fn portable_capabilities_use_conflict_checked_writes() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let path = ensure_file_parent(&root, ".tano/capabilities.json").unwrap();
    create(&path, "{\"features\":{\"math\":true}}").unwrap();
    let base = read(&path).unwrap();
    assert!(create(&path, "{}").is_err());
    fs::write(&path, "{\"features\":{\"math\":false}}").unwrap();
    assert!(matches!(
        write(&path, "{}", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(
        read(&path).unwrap().content,
        "{\"features\":{\"math\":false}}"
    );
    let latest = read(&path).unwrap();
    assert!(matches!(
        write(&path, "{}", &latest.hash).unwrap(),
        WriteResult::Saved { .. }
    ));
    assert!(create(&temp.path().join("other.json"), "{}").is_err());
}

#[test]
fn workspace_settings_are_portable_and_preserve_external_edits() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let relative = ".tano/settings.tano.json";
    assert!(is_workspace_data_path(relative));
    let path = ensure_file_parent(&root, relative).unwrap();
    create(&path, "{\"version\":1,\"name\":\"A\"}").unwrap();
    let base = read(&path).unwrap();
    fs::write(&path, "{\"version\":1,\"name\":\"B\"}").unwrap();
    assert!(matches!(
        write(&path, "{}", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(
        read(&path).unwrap().content,
        "{\"version\":1,\"name\":\"B\"}"
    );
}
#[test]
fn recommendations_are_bounded_read_only_workspace_inputs() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let relative = ".tano/rules/recommended-modules.json";
    let path = ensure_file_parent(&root, relative).unwrap();
    fs::write(&path, r#"{"modules":["tano.plans"]}"#).unwrap();
    let target = resolve_storage(&root, relative, true).unwrap();
    let rule = read_workspace_input(&target).unwrap();
    assert!(rule.content.contains("tano.plans"));
    assert!(write(&target, "{}", &rule.hash).is_err());
    assert_eq!(read_workspace_input(&target).unwrap().hash, rule.hash);
    let other = root.join("recommended-modules.json");
    fs::write(&other, "{}").unwrap();
    assert!(read_workspace_input(&other).is_err());
    fs::write(&target, vec![b'a'; 16385]).unwrap();
    assert!(read_workspace_input(&target).is_err());
    fs::write(&target, [0]).unwrap();
    assert!(read_workspace_input(&target).is_err());
}

#[test]
fn plugin_rules_are_portable_and_conflict_checked() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let relative = ".tano/plugins.tano.json";
    assert!(is_workspace_data_path(relative));
    assert!(!is_workspace_data_path(".tano/plugins/main.js"));
    let path = ensure_file_parent(&root, relative).unwrap();
    create(&path, "{\"version\":1,\"plugins\":[]}").unwrap();
    let base = read(&path).unwrap();
    fs::write(&path, "external rules").unwrap();
    assert!(matches!(
        write(&path, "new rules", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(read(&path).unwrap().content, "external rules");
}

#[test]
fn workspace_modules_are_portable_and_conflict_checked() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let policy_rel = ".tano/modules/policy.tano.json";
    let pkg_rel = ".tano/modules/team.kpi/package.json";
    let asset_rel = format!(".tano/modules/team.kpi/assets/{}", "a".repeat(64));
    assert!(is_workspace_data_path(policy_rel));
    assert!(is_workspace_data_path(pkg_rel));
    assert!(is_workspace_data_path(&asset_rel));
    assert!(is_workspace_data_directory(".tano/modules"));
    assert!(is_workspace_data_directory(".tano/modules/team.kpi"));
    assert!(is_workspace_data_directory(".tano/modules/team.kpi/assets"));
    assert!(!is_workspace_data_path(".tano/modules/team.kpi/main.js"));
    assert!(!is_workspace_data_path(
        ".tano/modules/../evil/package.json"
    ));
    assert!(!is_workspace_data_path(
        ".tano/modules/team.kpi/assets/not-a-hash"
    ));
    let path = ensure_file_parent(&root, pkg_rel).unwrap();
    create(&path, "{\"manifest\":{\"id\":\"team.kpi\"}}").unwrap();
    let base = read(&path).unwrap();
    fs::write(
        &path,
        "{\"manifest\":{\"id\":\"team.kpi\",\"version\":\"2.0.0\"}}",
    )
    .unwrap();
    assert!(matches!(
        write(&path, "local edit", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
}
#[test]
fn workspace_objects_use_conflict_checked_writes() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let path = ensure_file_parent(&root, ".tano/objects/person.tano.json").unwrap();
    create(&path, "{\"id\":\"a\",\"name\":\"Alice\"}").unwrap();
    let base = read(&path).unwrap();
    assert!(create(&path, "{}").is_err());
    fs::write(&path, "external object edit").unwrap();
    assert!(matches!(
        write(&path, "ours", &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    assert_eq!(read(&path).unwrap().content, "external object edit");
    let latest = read(&path).unwrap();
    assert!(matches!(
        write(&path, "updated", &latest.hash).unwrap(),
        WriteResult::Saved { .. }
    ));
    assert!(create(&temp.path().join("other.json"), "{}").is_err());
}

#[test]
fn relation_files_use_compared_writes_without_opening_arbitrary_json() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let path = ensure_file_parent(&root, ".tano/relations.tano-relations.json").unwrap();
    create(&path, r#"{"version":1,"relations":[]}"#).unwrap();
    let base = read(&path).unwrap();
    fs::write(&path, r#"{"version":1,"relations":[],"external":true}"#).unwrap();
    assert!(matches!(
        write(&path, &base.content, &base.hash).unwrap(),
        WriteResult::Conflict { .. }
    ));
    let latest = read(&path).unwrap();
    assert!(matches!(
        write(&path, &base.content, &latest.hash).unwrap(),
        WriteResult::Saved { .. }
    ));
    assert!(create(&temp.path().join("plugin.json"), "{}").is_err());
}

#[test]
fn scanner_indexes_changes_without_putting_cache_in_workspace() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache_dir = tempfile::tempdir().unwrap();
    let db = cache_dir.path().join("cache.sqlite");
    let id = workspace_identity(&root).unwrap();
    create(&root.join("note.md"), "first").unwrap();
    let first = scan(&root, &id, &db).unwrap();
    fs::write(root.join("note.md"), "second").unwrap();
    let second = scan(&root, &id, &db).unwrap();
    assert_eq!(first.files[0].id, second.files[0].id);
    let connection = database(&db).unwrap();
    let version: i64 = connection
        .query_row(
            "SELECT version FROM files WHERE workspace_id=? AND path='note.md'",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(version, 2);
    assert!(!root.join("index.sqlite").exists());
    let names = fs::read_dir(root.join(".tano"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect::<HashSet<_>>();
    assert_eq!(
        names,
        HashSet::from(["config.json".into(), "identities.json".into()])
    );
}
#[test]
fn short_ids_are_reserved_across_restarts_and_concurrent_allocations() {
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("cache.sqlite");
    let connection = database(&db).unwrap();
    assert!(claim_reference_id(&connection, "workspace", "a82f91").unwrap());
    drop(connection);
    let connection = database(&db).unwrap();
    assert!(!claim_reference_id(&connection, "workspace", "a82f91").unwrap());
    assert!(claim_reference_id(&connection, "other", "a82f91").unwrap());
    drop(connection);
    let threads: Vec<_> = (0..4)
        .map(|_| {
            let db = db.clone();
            std::thread::spawn(move || {
                (0..10)
                    .map(|_| reserve_reference_id(&db, "workspace", &[]).unwrap())
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    let ids: Vec<_> = threads
        .into_iter()
        .flat_map(|thread| thread.join().unwrap())
        .collect();
    assert!(ids.iter().all(|id| is_short_id(id)));
    assert_eq!(
        ids.iter().collect::<std::collections::HashSet<_>>().len(),
        40
    );
    assert!(!ids.iter().any(|id| id == "a82f91"));
}

#[test]
fn deletion_keeps_document_and_imported_object_ids_reserved() {
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let db = cache.path().join("cache.sqlite");
    fs::write(root.path().join("note.md"), "first").unwrap();
    fs::write(root.path().join("person.tano.json"), r#"{"id":"a82f91"}"#).unwrap();
    let first = scan(root.path(), "workspace", &db).unwrap();
    let old = first
        .files
        .iter()
        .find(|file| file.path == "note.md")
        .unwrap()
        .id
        .clone();
    assert!(is_short_id(&old));
    fs::remove_file(root.path().join("note.md")).unwrap();
    fs::remove_file(root.path().join("person.tano.json")).unwrap();
    scan(root.path(), "workspace", &db).unwrap();
    fs::write(root.path().join("note.md"), "new").unwrap();
    let next = scan(root.path(), "workspace", &db).unwrap();
    assert_ne!(old, next.files[0].id);
    let connection = database(&db).unwrap();
    assert!(!claim_reference_id(&connection, "workspace", &old).unwrap());
    assert!(!claim_reference_id(&connection, "workspace", "a82f91").unwrap());
}

#[test]
fn create_local_document_supports_create_parents_and_enforces_safety_invariants() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let cache_dir = tempfile::tempdir().unwrap();
    let cache = cache_dir.path().join("index.sqlite");
    let ws_id = workspace_identity(&root).unwrap();
    scan(&root, &ws_id, &cache).unwrap();

    // 1. Default (create_parents = false) still rejects missing parent directory
    let err = crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        "日记/2026/12/2026-12-11.md",
        "# 今日\n",
        false,
    )
    .unwrap_err();
    assert!(err.contains("目标文件夹不存在"), "unexpected err: {err}");
    assert!(!root.join("日记").exists());

    // 2. create_parents = true creates multi-level parent directories + file in one operation
    crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        "日记/2026/12/2026-12-11.md",
        "# 今日\n",
        true,
    )
    .unwrap();
    assert!(root.join("日记/2026/12").is_dir());
    assert_eq!(
        fs::read_to_string(root.join("日记/2026/12/2026-12-11.md")).unwrap(),
        "# 今日\n"
    );

    // 3. Already-existing parent directories succeed cleanly
    crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        "日记/2026/12/2026-12-12.md",
        "# 明日\n",
        true,
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(root.join("日记/2026/12/2026-12-12.md")).unwrap(),
        "# 明日\n"
    );

    // 4. Rejects .tano/ paths (both allowlisted and non-allowlisted) when create_parents = true
    assert!(crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        ".tano/sub/evil.md",
        "# bad",
        true,
    )
    .is_err());
    assert!(crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        ".tano/rules/assistant.md",
        "# bad",
        true,
    )
    .is_err());
    assert!(!root.join(".tano/sub").exists());

    // 5. Rejects workspace escape and depth > MAX_DOCUMENT_PARENT_DEPTH
    assert!(crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        "../outside/evil.md",
        "# bad",
        true,
    )
    .is_err());
    let deep = format!(
        "{}/note.md",
        (0..=MAX_DOCUMENT_PARENT_DEPTH)
            .map(|i| format!("d{i}"))
            .collect::<Vec<_>>()
            .join("/")
    );
    let deep_err = crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        &deep,
        "# deep",
        true,
    )
    .unwrap_err();
    assert!(
        deep_err.contains("层级超过上限"),
        "unexpected err: {deep_err}"
    );
    assert!(!root.join("d0").exists());

    // 6. Rejects ancestor occupied by an existing file without creating partial dirs
    fs::write(root.join("已有文件.md"), "# file").unwrap();
    let non_dir_err = crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        "已有文件.md/子目录/child.md",
        "# child",
        true,
    )
    .unwrap_err();
    assert!(
        non_dir_err.contains("不是文件夹"),
        "unexpected err: {non_dir_err}"
    );

    // 7. Rejects invalid extension before creating any parent directory
    assert!(crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        "不应创建的目录/bad.exe",
        "bad",
        true,
    )
    .is_err());
    assert!(!root.join("不应创建的目录").exists());
}

#[test]
fn create_local_document_with_create_parents_rejects_symlinks() {
    let temp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let outside_root = fs::canonicalize(outside.path()).unwrap();
    let cache_dir = tempfile::tempdir().unwrap();
    let cache = cache_dir.path().join("index.sqlite");
    let ws_id = workspace_identity(&root).unwrap();
    scan(&root, &ws_id, &cache).unwrap();

    fs::create_dir(root.join("safe")).unwrap();
    let link_path = root.join("safe/link");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_root, &link_path).unwrap();
    #[cfg(windows)]
    {
        let status = std::process::Command::new("cmd")
            .args([
                "/C",
                "mklink",
                "/J",
                &link_path.to_string_lossy(),
                &outside_root.to_string_lossy(),
            ])
            .output()
            .unwrap();
        assert!(
            status.status.success(),
            "mklink /J failed: {}",
            String::from_utf8_lossy(&status.stderr)
        );
    }

    let err = crate::ipc::documents::create_local_document(
        crate::SessionMode::Managed,
        &root,
        &ws_id,
        &cache,
        "safe/link/sub/escape.md",
        "# escape",
        true,
    )
    .unwrap_err();
    assert!(
        err.contains("符号链接") || err.contains("离开工作空间"),
        "unexpected symlink err: {err}"
    );
    assert!(!outside_root.join("sub").exists());
}
