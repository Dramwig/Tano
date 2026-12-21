// SPDX-License-Identifier: Apache-2.0
// Appended to the native profile store in a disposable Linux guest build.
// The parent stops the VM at the selected boundary, without a guest shutdown.
const DISTRO: &str = "tano.document-workbench";
static PHASE: std::sync::OnceLock<usize> = std::sync::OnceLock::new();

fn checkpoint(path: &Path, step: usize) {
    let index = match path.file_name().unwrap().to_str().unwrap() {
        "current" => 1,
        "composition.json" if !path.parent().unwrap().ends_with("second") => 2,
        "composition.json" => 3,
        _ => 0,
    };
    let phase = index * 4 + step;
    if PHASE.get() == Some(&phase) {
        println!("TANO_CUT {phase}");
        io::stdout().flush().unwrap();
        loop {
            std::thread::park();
        }
    }
}

fn fixture(previous: Option<&str>) -> String {
    let profiles: Vec<_> = ["default","second"].into_iter().map(|id| json!({
        "id":id, "name":format!("{id}-{}", if previous.is_some() { "新版" } else { "旧版" }),
        "selection":{"version":1, "distroId":DISTRO, "suites":["writing"],
            "modules":{"tano.models":false},"home":"view:home"},
        "upgradeSnapshot":{"tano.editor.markdown":true, "tano.mail":false, "tano.models":true}
    })).collect();
    json!({"version":1, "distroId":DISTRO, "revision":if previous.is_some(){2}else{1},
        "previousHash":previous, "currentId":if previous.is_some(){"second"}else{"default"},
        "profiles":profiles})
    .to_string()
}

fn apply(store: &Store, base: Option<String>, text: &str) {
    let hash = digest(text);
    store
        .run(Operation::Stage {
            hash: hash.clone(),
            text: text.into(),
        })
        .unwrap();
    assert_eq!(
        store.run(Operation::Read { hash: hash.clone() }).unwrap(),
        text
    );
    assert_eq!(
        store
            .run(Operation::Publish {
                base_hash: base,
                hash
            })
            .unwrap(),
        true
    );
}

fn verify(store: &Store, expected: &str) {
    let hash = digest(expected);
    assert_eq!(store.run(Operation::Head).unwrap(), hash);
    assert_eq!(store.revision(&hash).unwrap().as_deref(), Some(expected));
    let doc = store.document(&hash).unwrap();
    if doc.current_id == "upgrade" {
        assert_eq!(doc.profiles.len(), 1);
        let states = doc.profiles[0].upgrade_snapshot.as_ref().unwrap();
        assert_eq!(states.len(), 43);
        for (id, enabled) in states {
            assert_eq!(doc.enabled(id, &[]), *enabled);
        }
    } else {
        assert!(doc.enabled("tano.editor.markdown", &[]));
        assert!(!doc.enabled("tano.mail", &[]));
        assert!(!doc.enabled("tano.models", &[]));
    }
    for p in &doc.profiles {
        let mirror = store.root.join(&p.id).join("composition.json");
        assert_eq!(
            read(&mirror).unwrap().unwrap(),
            serde_json::to_string(p).unwrap()
        );
    }
}

fn main() {
    let mode = std::env::args().nth(1).unwrap();
    let case: usize = std::env::args().nth(2).unwrap().parse().unwrap();
    let inputs: Value = serde_json::from_str(include_str!("profiles.json")).unwrap();
    let legacy = inputs["profiles"].as_array().unwrap();
    let step = case % if legacy.is_empty() { 16 } else { 12 };
    let old = (legacy.is_empty() && case >= 16).then(|| fixture(None));
    let base = old.as_deref().map(digest);
    let next = if legacy.is_empty() {
        assert!(case < 32);
        fixture(base.as_deref())
    } else {
        let row = &legacy[case / 12];
        let text = row["text"].as_str().unwrap();
        assert_eq!(digest(text), row["digest"]);
        assert_eq!(decode(text, DISTRO).unwrap().current_id, "upgrade");
        text.to_owned()
    };
    let hash = digest(&next);
    let root = Path::new("/data");
    let guard = root.join("control");
    if mode == "writer" {
        fs::write(&guard, format!("case-{case}")).unwrap();
        if let Some(text) = &old {
            let initial = Store::open(root, DISTRO).unwrap();
            apply(&initial, None, text);
            verify(&initial, text);
        }
        assert!(std::process::Command::new("/bin/sync")
            .status()
            .unwrap()
            .success());
        PHASE.set(step).unwrap();
        apply(&Store::open(root, DISTRO).unwrap(), base, &next);
        panic!("missing checkpoint");
    }
    assert_eq!(mode, "reader");
    assert_eq!(fs::read_to_string(&guard).unwrap(), format!("case-{case}"));
    let s = Store::open(root, DISTRO).unwrap();
    let recovered = s.head().unwrap();
    let committed = recovered.as_ref() == Some(&hash);
    // Before the pointer rename only the prior version is possible. Between
    // rename and directory fsync either complete state is legitimate.
    if step < 6 {
        assert!(!committed);
    }
    if step >= 7 {
        assert!(committed);
    }
    if let Some(before) = &base {
        assert_eq!(s.revision(before).unwrap(), old);
    }
    if committed {
        verify(&s, &next);
    } else {
        assert_eq!(recovered, base);
        if let Some(text) = old.as_deref() {
            verify(&s, text);
        } else {
            assert_eq!(s.run(Operation::Head).unwrap(), Value::Null);
        }
        apply(&s, base.clone(), &next);
    }
    verify(&s, &next);
    // Replaying the original CAS after a lost reply must never commit twice.
    assert!(!s.publish(base.as_deref(), &hash).unwrap());
    drop(s);
    verify(&Store::open(root, DISTRO).unwrap(), &next);
    println!("TANO_OK {case} {committed} {hash}");
}
