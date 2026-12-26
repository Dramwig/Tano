// SPDX-License-Identifier: Apache-2.0
use super::manifest::{build_manifest_from_tx, hydrate_manifest_tx, publish_manifest_if_changed};
use super::*;

struct CachedIdentity {
    id: String,
    hash: String,
    native_key: String,
    version: i64,
    stamp: String,
    indexed: bool,
}

pub async fn remote_scan(
    transport: &dyn RemoteTransport,
    root: &str,
    uri: &str,
    host_id: &str,
    host_label: &str,
    workspace_id: &str,
    cache: &Path,
    latency_ms: Option<u64>,
) -> Result<Workspace, String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    let remote_manifest = read_manifest(transport, root, workspace_id).await?;
    let scanned: Vec<RemoteScannedEntry> = transport
        .scan_tree(root, MAX_WORKSPACE_ENTRIES)
        .await
        .map_err(|e| e.to_string())?;

    // Hydrate cache and read existing rows before doing any remote hashing/reading.
    let old: HashMap<String, CachedIdentity> = {
        let mut connection = database(cache)?;
        let tx = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        if let Some(manifest) = &remote_manifest {
            hydrate_manifest_tx(&tx, manifest, workspace_id)?;
        }
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS scan_fingerprints (
                workspace_id TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, stamp TEXT NOT NULL,
                PRIMARY KEY(workspace_id, path));",
        )
        .map_err(|e| e.to_string())?;
        let map = {
            let mut stmt = tx
                .prepare(
                    "SELECT f.path, f.id, f.hash, f.native_key, f.version, COALESCE(c.stamp, ''), s.rowid IS NOT NULL
                     FROM files f
                     LEFT JOIN scan_fingerprints c
                       ON c.workspace_id=f.workspace_id AND c.path=f.path AND c.hash=f.hash
                     LEFT JOIN search_documents s
                       ON s.workspace=f.workspace_id AND s.file_id=f.id AND s.path=f.path AND s.hash=f.hash
                     WHERE f.workspace_id=?1 AND f.deleted=0",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([workspace_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        CachedIdentity {
                            id: row.get(1)?,
                            hash: row.get(2)?,
                            native_key: row.get(3)?,
                            version: row.get(4)?,
                            stamp: row.get(5)?,
                            indexed: row.get(6)?,
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<HashMap<_, _>, _>>()
                .map_err(|e| e.to_string())?
        };
        tx.commit().map_err(|e| e.to_string())?;
        map
    };

    // Determine which files changed and need remote hashing or Markdown content reads for FTS5.
    let mut need_hash = Vec::new();
    let mut need_markdown_bytes = Vec::new();
    let mut need_object_id_bytes = Vec::new();
    for item in &scanned {
        if item.is_dir {
            continue;
        }
        let searchable = is_markdown(Path::new(&item.path)) && item.size <= MAX_DOCUMENT_BYTES;
        let is_cached = old.get(&item.path).is_some_and(|cached| {
            !item.stamp.is_empty()
                && cached.stamp == item.stamp
                && cached.native_key == item.native_key
                && is_short_id(&cached.id)
                && !cached.hash.is_empty()
                && (!searchable || cached.indexed)
        });
        if !is_cached {
            if searchable {
                need_markdown_bytes.push(item.path.clone());
            } else {
                need_hash.push(item.path.clone());
            }
        }
        if item.path.ends_with(".tano.json") && item.size <= MAX_DOCUMENT_BYTES {
            need_object_id_bytes.push(item.path.clone());
        }
    }

    let mut fetched_markdown: HashMap<String, Vec<u8>> = HashMap::new();
    for rel in &need_markdown_bytes {
        let full = join_remote_posix(root, rel).map_err(|e| e.to_string())?;
        if let Ok((bytes, _)) = transport.read_bytes(&full, MAX_DOCUMENT_BYTES).await {
            fetched_markdown.insert(rel.clone(), bytes);
        }
    }
    let batched_hashes = transport
        .batch_hash(root, &need_hash)
        .await
        .map_err(|e| e.to_string())?;

    let mut claimed_object_ids = Vec::new();
    for rel in &need_object_id_bytes {
        let full = join_remote_posix(root, rel).map_err(|e| e.to_string())?;
        if let Ok((bytes, _)) = transport.read_bytes(&full, MAX_DOCUMENT_BYTES).await {
            if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                if let Some(obj_id) = value
                    .get("id")
                    .and_then(|v| v.as_str())
                    .filter(|id| is_short_id(id))
                {
                    claimed_object_ids.push(obj_id.to_owned());
                }
            }
        }
    }

    // Reconcile identities in a single SQLite transaction.
    let mut current_paths = HashSet::new();
    let mut current_native_counts: HashMap<&str, usize> = HashMap::new();
    for item in scanned.iter().filter(|e| !e.is_dir) {
        current_paths.insert(item.path.as_str());
        if !item.native_key.is_empty() {
            *current_native_counts
                .entry(item.native_key.as_str())
                .or_default() += 1;
        }
    }

    let mut old_by_native: HashMap<&str, Vec<&CachedIdentity>> = HashMap::new();
    for cached in old.values() {
        if !cached.native_key.is_empty() {
            old_by_native
                .entry(&cached.native_key)
                .or_default()
                .push(cached);
        }
    }

    let mut identities: HashMap<String, &CachedIdentity> = HashMap::new();
    let mut claimed = HashSet::new();
    // 1. Match by inode/native_key
    for item in scanned
        .iter()
        .filter(|e| !e.is_dir && !e.native_key.is_empty())
    {
        let prev = old
            .get(&item.path)
            .filter(|c| c.native_key == item.native_key);
        let relocated = || {
            let candidates = old_by_native.get(item.native_key.as_str())?;
            (candidates.len() == 1
                && current_native_counts.get(item.native_key.as_str()) == Some(&1))
            .then_some(candidates[0])
        };
        if let Some(cached) = prev.or_else(relocated) {
            if claimed.insert(cached.id.clone()) {
                identities.insert(item.path.clone(), cached);
            }
        }
    }
    // 2. Match unchanged paths (covers atomic-save inode replacement and SFTP-only empty native_key)
    for item in scanned.iter().filter(|e| !e.is_dir) {
        if identities.contains_key(&item.path) {
            continue;
        }
        if let Some(cached) = old.get(&item.path) {
            let survives_elsewhere = !cached.native_key.is_empty()
                && cached.native_key != item.native_key
                && current_native_counts.contains_key(cached.native_key.as_str());
            if !survives_elsewhere && claimed.insert(cached.id.clone()) {
                identities.insert(item.path.clone(), cached);
            }
        }
    }

    // 3. Content-hash rename matching for unresolved entries
    let mut missing_by_hash: HashMap<&str, Vec<&CachedIdentity>> = HashMap::new();
    for cached in old.values().filter(|c| {
        !claimed.contains(&c.id)
            && (c.native_key.is_empty()
                || !current_native_counts.contains_key(c.native_key.as_str()))
    }) {
        if !cached.hash.is_empty() {
            missing_by_hash
                .entry(&cached.hash)
                .or_default()
                .push(cached);
        }
    }

    let mut digests: HashMap<String, String> = HashMap::new();
    let mut unresolved_hash_counts: HashMap<String, usize> = HashMap::new();
    for item in scanned.iter().filter(|e| !e.is_dir) {
        let digest = if let Some(bytes) = fetched_markdown.get(&item.path) {
            hash(bytes)
        } else if let Some(d) = batched_hashes.get(&item.path) {
            d.clone()
        } else if let Some(cached) = old.get(&item.path) {
            cached.hash.clone()
        } else {
            String::new()
        };
        if !identities.contains_key(&item.path) && !digest.is_empty() {
            *unresolved_hash_counts.entry(digest.clone()).or_default() += 1;
        }
        digests.insert(item.path.clone(), digest);
    }

    let mut entries = Vec::with_capacity(scanned.len());
    let next_manifest = {
        let mut connection = database(cache)?;
        let tx = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        for obj_id in &claimed_object_ids {
            claim_reference_id(&tx, workspace_id, obj_id)?;
        }
        for old_path in old.keys().filter(|p| !current_paths.contains(p.as_str())) {
            tx.execute(
                "UPDATE files SET deleted=1 WHERE workspace_id=?1 AND path=?2",
                params![workspace_id, old_path],
            )
            .map_err(|e| e.to_string())?;
        }

        for item in &scanned {
            if item.is_dir {
                entries.push(Entry::new(
                    format!("folder:{}", item.path),
                    item.path.clone(),
                    item.name.clone(),
                    "directory".into(),
                    0,
                    item.modified_ms,
                    None,
                ));
                continue;
            }
            let digest = digests.get(&item.path).cloned().unwrap_or_default();
            let identity = identities.get(&item.path).copied().or_else(|| {
                (unresolved_hash_counts.get(digest.as_str()) == Some(&1))
                    .then(|| {
                        let candidates = missing_by_hash.get(digest.as_str())?;
                        let mut avail = candidates
                            .iter()
                            .copied()
                            .filter(|c| !claimed.contains(&c.id));
                        let one = avail.next()?;
                        avail.next().is_none().then_some(one)
                    })
                    .flatten()
            });
            let file_id = match identity.filter(|c| is_short_id(&c.id)) {
                Some(cached) => cached.id.clone(),
                None => allocate_reference_id(&tx, workspace_id)?,
            };
            let version = identity
                .map(|c| c.version + i64::from(c.hash != digest))
                .unwrap_or(1);
            claimed.insert(file_id.clone());

            if let Some(bytes) = fetched_markdown.get(&item.path) {
                crate::search::update(
                    &tx,
                    workspace_id,
                    &file_id,
                    &item.path,
                    &digest,
                    Some(bytes.as_slice()),
                )?;
            }

            tx.prepare_cached(
                "INSERT INTO files (workspace_id, path, id, hash, version, deleted, native_key)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)
                 ON CONFLICT(workspace_id, path) DO UPDATE SET
                   id=excluded.id, version=excluded.version, hash=excluded.hash,
                   deleted=0, native_key=excluded.native_key",
            )
            .map_err(|e| e.to_string())?
            .execute(params![
                workspace_id,
                item.path,
                file_id,
                digest,
                version,
                item.native_key
            ])
            .map_err(|e| e.to_string())?;

            tx.prepare_cached(
                "INSERT INTO scan_fingerprints VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(workspace_id, path) DO UPDATE SET hash=excluded.hash, stamp=excluded.stamp",
            )
            .map_err(|e| e.to_string())?
            .execute(params![workspace_id, item.path, digest, item.stamp])
            .map_err(|e| e.to_string())?;

            entries.push(Entry::new(
                file_id,
                item.path.clone(),
                item.name.clone(),
                "file".into(),
                item.size,
                item.modified_ms,
                (!digest.is_empty()).then_some(digest),
            ));
        }

        tx.execute(
            "DELETE FROM scan_fingerprints WHERE workspace_id=?1 AND NOT EXISTS (
                SELECT 1 FROM files f WHERE f.workspace_id=scan_fingerprints.workspace_id
                AND f.path=scan_fingerprints.path AND f.deleted=0)",
            [workspace_id],
        )
        .map_err(|e| e.to_string())?;
        crate::search::prune(&tx, workspace_id)?;
        let manifest = build_manifest_from_tx(&tx, workspace_id, remote_manifest.as_ref())?;
        tx.commit().map_err(|e| e.to_string())?;
        manifest
    };

    publish_manifest_if_changed(
        transport,
        root,
        workspace_id,
        remote_manifest.as_ref(),
        &next_manifest,
    )
    .await?;

    let has_git_dir = match join_remote_posix(root, ".git") {
        Ok(git_path) => transport
            .lstat(&git_path)
            .await
            .ok()
            .flatten()
            .is_some_and(|s| s.is_dir && !s.is_symlink),
        Err(_) => false,
    };

    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Workspace {
        id: workspace_id.into(),
        name: remote_display_name(root),
        path: uri.into(),
        files: entries,
        newly_created: None,
        reinitialized: None,
        remote: Some(RemoteWorkspaceInfo {
            kind: "ssh".into(),
            host_id: host_id.into(),
            host_label: host_label.into(),
            remote_path: root.into(),
            transport: transport.transport_kind().into(),
            status: RemoteConnectionPhase::Connected,
            latency_ms,
            capabilities: Some(transport.capabilities()),
            git_repo: has_git_dir.then_some(true),
        }),
    })
}
