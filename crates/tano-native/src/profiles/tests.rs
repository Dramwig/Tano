// SPDX-License-Identifier: Apache-2.0
use super::*;
pub(super) mod restart;
const DISTRO: &str = "tano.document-workbench";

#[test]
fn selection_is_manual_then_upgrade_then_suite() {
    let mut d = decode(&doc(1, None, "profile"), DISTRO).unwrap();
    assert!(!d.enabled("tano.editor", &["writing"]));
    assert!(d.enabled("tano.plugins", &[]));
    assert!(!d.enabled("tano.editor", &[]));
    assert!(d.enabled("tano.mail", &["writing"]));
    assert!(!d.enabled("tano.mail", &["personal"]));
    d.profiles[0].upgrade_snapshot = Some(BTreeMap::from([("tano.mail".into(), false)]));
    assert!(!d.enabled("tano.mail", &["writing"]));
    d.profiles[0]
        .selection
        .modules
        .insert("tano.mail".into(), true);
    assert!(d.enabled("tano.mail", &["writing"]));
}
fn doc(version: u64, base: Option<&str>, name: &str) -> String {
    json!({"version":1,"distroId":DISTRO,"revision":version,"previousHash":base,"currentId":"default",
        "profiles":[{"id":"default","name":name,"selection":{"version":1,"distroId":DISTRO,"suites":["writing"],"modules":{"tano.editor":false},"home":"view:home"}}]}).to_string()
}
#[test]
fn interrupted_stage_never_boots_and_interrupted_mirror_recovers() {
    let tmp = tempfile::tempdir().unwrap();
    let first = doc(1, None, "首个档案");
    let hash = digest(&first);
    {
        let s = Store::open(tmp.path(), DISTRO).unwrap();
        s.stage(&hash, &first).unwrap();
        s.stage(&hash, &first).unwrap();
        assert_eq!(s.head().unwrap(), None);
    }
    let s = Store::open(tmp.path(), DISTRO).unwrap();
    assert!(s.publish(None, &hash).unwrap());
    let path = s.root.join("default/composition.json");
    let original = read(&path).unwrap().unwrap();
    let next = doc(2, Some(&hash), "重命名");
    let second = digest(&next);
    s.stage(&second, &next).unwrap();
    replace(&s.root.join("current"), &second, Some(&hash)).unwrap();
    assert_eq!(s.run(Operation::Head).unwrap(), second);
    let refreshed = read(&path).unwrap().unwrap();
    assert_ne!(original, refreshed);
    assert!(refreshed.contains("重命名"));
    assert_eq!(s.revision(&hash).unwrap().as_deref(), Some(first.as_str()));
}

#[test]
fn two_windows_share_one_head_and_preserve_loser() {
    let tmp = tempfile::tempdir().unwrap();
    let commits = std::thread::scope(|scope| {
        let tasks = ["one", "two"].map(|name| {
            let root = tmp.path();
            scope.spawn(move || {
                let s = Store::open(root, DISTRO).unwrap();
                let text = doc(1, None, name);
                let hash = digest(&text);
                s.stage(&hash, &text).unwrap();
                let ok = s.publish(None, &hash).unwrap();
                if !ok {
                    s.conflict(&hash).unwrap()
                }
                (ok, hash)
            })
        });
        tasks.map(|task| task.join().unwrap())
    });
    let s = Store::open(tmp.path(), DISTRO).unwrap();
    assert_ne!(commits[0].0, commits[1].0);
    for (ok, hash) in commits {
        if ok {
            assert_eq!(s.head().unwrap(), Some(hash))
        } else {
            assert_eq!(s.run(Operation::Conflicts).unwrap(), json!([hash]))
        }
    }
}

#[test]
fn malformed_and_tampered_revisions_cannot_replace_head() {
    let tmp = tempfile::tempdir().unwrap();
    let s = Store::open(tmp.path(), DISTRO).unwrap();
    let text = doc(1, None, "profile");
    for invalid in [
        text.replace("default", "../escape"),
        text.replace("default", "aux"),
        text.replace("\"version\":1", "\"version\":1,\"grants\":[\"admin\"]"),
        text.replace("view:home", "file:///secret"),
    ] {
        assert!(s.stage(&digest(&invalid), &invalid).is_err());
    }
    assert!(s.revision("../escape").is_err());
    assert!(s.stage(&"0".repeat(64), &text).is_err());
    let hash = digest(&text);
    s.stage(&hash, &text).unwrap();
    fs::write(s.revision_path(&hash).unwrap(), "changed").unwrap();
    assert!(s.publish(None, &hash).is_err());
    assert!(s.head().unwrap().is_none());
}

#[test]
fn stage_detects_prior_mirror_edits_before_deactivating_modules() {
    let tmp = tempfile::tempdir().unwrap();
    let s = Store::open(tmp.path(), DISTRO).unwrap();
    let first = doc(1, None, "profile");
    let hash = digest(&first);
    s.stage(&hash, &first).unwrap();
    assert!(s.publish(None, &hash).unwrap());
    let path = s.root.join("default/composition.json");
    let original = fs::read(&path).unwrap();
    fs::write(&path, "outside edit").unwrap();
    let text = doc(2, Some(&hash), "updated");
    let candidate = digest(&text);
    let prepare = || {
        s.run(Operation::Stage {
            hash: candidate.clone(),
            text: text.clone(),
        })
    };
    for _ in 0..2 {
        assert!(prepare().is_err());
        assert_eq!(s.head().unwrap().as_deref(), Some(hash.as_str()));
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside edit");
        assert_eq!(s.run(Operation::Conflicts).unwrap(), json!([candidate]));
    }
    fs::write(&path, original).unwrap();
    prepare().unwrap();
    assert!(s.publish(Some(&hash), &candidate).unwrap());
}

#[test]
fn preflight_checks_first_and_reintroduced_mirrors() {
    let tmp = tempfile::tempdir().unwrap();
    let s = Store::open(tmp.path(), DISTRO).unwrap();
    let first = doc(1, None, "profile");
    let hash = digest(&first);
    let path = directory(&s.root, "default")
        .unwrap()
        .join("composition.json");
    fs::write(&path, "external").unwrap();
    let prepare = |text: &str| {
        s.run(Operation::Stage {
            hash: digest(text),
            text: text.into(),
        })
    };
    assert!(prepare(&first).is_err());
    assert_eq!(s.head().unwrap(), None);
    assert_eq!(fs::read_to_string(&path).unwrap(), "external");
    let original = serde_json::to_string(&decode(&first, DISTRO).unwrap().profiles[0]).unwrap();
    fs::write(&path, original).unwrap();
    prepare(&first).unwrap();
    assert!(s.publish(None, &hash).unwrap());
    let add = |n, base: &str| {
        let mut value: Value = serde_json::from_str(&doc(n, Some(base), "profile")).unwrap();
        let mut second = value["profiles"][0].clone();
        second["id"] = json!("extra");
        value["profiles"].as_array_mut().unwrap().push(second);
        value.to_string()
    };
    let two = add(2, &hash);
    prepare(&two).unwrap();
    assert!(s.publish(Some(&hash), &digest(&two)).unwrap());
    let three = doc(3, Some(&digest(&two)), "profile");
    prepare(&three).unwrap();
    assert!(s.publish(Some(&digest(&two)), &digest(&three)).unwrap());
    let extra = s.root.join("extra/composition.json");
    let prior = fs::read(&extra).unwrap();
    fs::write(&extra, "manual edit").unwrap();
    let four = add(4, &digest(&three));
    assert!(prepare(&four).is_err());
    assert_eq!(s.head().unwrap(), Some(digest(&three)));
    assert_eq!(fs::read_to_string(&extra).unwrap(), "manual edit");
    assert!(s
        .run(Operation::Conflicts)
        .unwrap()
        .as_array()
        .unwrap()
        .contains(&json!(digest(&four))));
    fs::write(&extra, prior).unwrap();
    prepare(&four).unwrap();
    assert!(s.publish(Some(&digest(&three)), &digest(&four)).unwrap());
}

#[test]
fn preserves_external_mirror_edits_and_candidate() {
    let tmp = tempfile::tempdir().unwrap();
    let s = Store::open(tmp.path(), DISTRO).unwrap();
    let first = doc(1, None, "profile");
    let hash = digest(&first);
    s.stage(&hash, &first).unwrap();
    assert!(s.publish(None, &hash).unwrap());
    let second = doc(2, Some(&hash), "updated");
    let candidate = digest(&second);
    s.stage(&candidate, &second).unwrap();
    let path = s.root.join("default/composition.json");
    fs::write(&path, "outside edit").unwrap();
    assert!(s.publish(Some(&hash), &candidate).is_err());
    assert_eq!(s.run(Operation::Head).unwrap(), hash);
    assert_eq!(fs::read_to_string(path).unwrap(), "outside edit");
    assert_eq!(s.run(Operation::Conflicts).unwrap(), json!([candidate]));
}

#[test]
fn standalone_windows_cannot_change_device_profile() {
    for op in [
        Operation::Stage {
            hash: String::new(),
            text: String::new(),
        },
        Operation::Publish {
            hash: String::new(),
            base_hash: None,
        },
        Operation::PreserveConflict {
            hash: String::new(),
        },
    ] {
        assert!(!permitted("file-a", &op));
        assert!(!permitted("other", &op));
        assert!(permitted("main", &op));
    }
    assert!(permitted("file-a", &Operation::Head));
}
