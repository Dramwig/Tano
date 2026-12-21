// SPDX-License-Identifier: Apache-2.0
use super::*;
use std::{
    cell::Cell,
    process::{self, Command},
    thread,
    time::{Duration, Instant},
};

// Only the isolated writer thread arms a checkpoint, never another test.
thread_local! {
    static STOP: Cell<Option<usize>> = const { Cell::new(None) };
}
const PHASES: [&str; 6] = [
    "revision synced",
    "revision published",
    "current synced",
    "current published",
    "first mirror synced",
    "first mirror published",
];
const EXIT: i32 = 86;

pub(in crate::profiles) fn checkpoint(path: &Path, persisted: bool) {
    let Some(step) = STOP.get() else { return };
    let file = path.file_name().unwrap();
    let offset = if file == "current" {
        2
    } else if file == "composition.json" {
        4
    } else {
        0
    };
    if step == offset + usize::from(persisted) {
        fs::write("ready", PHASES[step]).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !Path::new("exit").exists() {
            assert!(Instant::now() < deadline, "parent did not probe the lock");
            thread::sleep(Duration::from_millis(5));
        }
        // Skip Rust drops for the temp file, Store and its live file lock.
        process::exit(EXIT);
    }
}

fn revision(n: u64, base: Option<&str>) -> String {
    let mut value: Value = serde_json::from_str(&doc(n, base, &format!("version {n}"))).unwrap();
    let mut second = value["profiles"][0].clone();
    second["id"] = json!("second");
    value["profiles"].as_array_mut().unwrap().push(second);
    value.to_string()
}

fn mirrors(text: &str) -> Vec<Option<String>> {
    decode(text, DISTRO)
        .unwrap()
        .profiles
        .iter()
        .map(|profile| Some(serde_json::to_string(profile).unwrap()))
        .collect()
}

fn run_child(root: &Path, step: usize, update: bool, restart: bool) {
    let old = update.then(|| revision(1, None));
    let base = old.as_deref().map(digest);
    let next = revision(if update { 2 } else { 1 }, base.as_deref());
    let hash = digest(&next);
    let s = Store::open(root, DISTRO).unwrap();
    if !restart {
        STOP.set(Some(step));
        s.stage(&hash, &next).unwrap();
        s.publish(base.as_deref(), &hash).unwrap();
        panic!("checkpoint missed");
    }

    let committed = step >= 3;
    let expected = if committed {
        Some(hash.clone())
    } else {
        base.clone()
    };
    assert_eq!(s.head().unwrap(), expected);
    assert_eq!(
        s.revision(&hash).unwrap(),
        (step >= 1).then(|| next.clone())
    );
    if let Some(previous) = &base {
        assert_eq!(s.revision(previous).unwrap(), old);
    }
    let disk =
        || ["default", "second"].map(|id| read(&s.root.join(id).join("composition.json")).unwrap());
    let mut prior = old
        .as_deref()
        .map(mirrors)
        .unwrap_or_else(|| vec![None, None]);
    let new = mirrors(&next);
    if step == 5 {
        prior[0] = new[0].clone();
    }
    assert_eq!(disk().as_slice(), prior);
    // The ordinary startup operation repairs only mirrors of the committed head.
    assert_eq!(s.run(Operation::Head).unwrap(), json!(expected));
    assert_eq!(disk().as_slice(), if committed { &new } else { &prior });
    s.stage(&hash, &next).unwrap();
    assert_eq!(s.publish(base.as_deref(), &hash).unwrap(), !committed);
    assert!(!s.publish(base.as_deref(), &hash).unwrap());
    assert_eq!(s.run(Operation::Head).unwrap(), hash);
    assert_eq!(s.revision(&hash).unwrap().unwrap(), next);
    assert_eq!(disk().as_slice(), new);
    assert_eq!(s.run(Operation::Conflicts).unwrap(), json!([]));
}

#[test]
fn process_exit_and_restart_at_profile_write_boundaries() {
    const ENV: &str = "TANO_PROFILE_RESTART_CASE";
    if let Ok(spec) = std::env::var(ENV) {
        let root = std::env::current_dir().unwrap();
        assert!(root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("tano-profile-restart-"));
        assert_eq!(fs::read_to_string("case").unwrap(), spec);
        let index: usize = spec.parse().unwrap();
        return run_child(&root, index % 6, index >= 6, Path::new("exit").exists());
    }
    for index in 0..12 {
        let tmp = tempfile::Builder::new()
            .prefix("tano-profile-restart-")
            .tempdir()
            .unwrap();
        let root = tmp.path();
        let spec = index.to_string();
        fs::write(root.join("case"), &spec).unwrap();
        if index >= 6 {
            let s = Store::open(root, DISTRO).unwrap();
            let first = revision(1, None);
            let hash = digest(&first);
            s.stage(&hash, &first).unwrap();
            assert!(s.publish(None, &hash).unwrap());
        }
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "profiles::tests::restart::process_exit_and_restart_at_profile_write_boundaries",
        ])
        .current_dir(root)
        .env(ENV, &spec);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd.spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        let phase = PHASES[index % 6];
        while fs::read_to_string(root.join("ready")).as_deref().ok() != Some(phase) {
            assert!(child.try_wait().unwrap().is_none(), "writer missed {phase}");
            assert!(Instant::now() < deadline, "writer timed out at {phase}");
            thread::sleep(Duration::from_millis(10));
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .open(root.join("profiles/.lock"))
            .unwrap();
        assert!(matches!(lock.try_lock(), Err(fs::TryLockError::WouldBlock)));
        fs::write(root.join("exit"), b"exit").unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(EXIT));
        lock.try_lock().unwrap();
        drop(lock);
        let reboot = cmd.output().unwrap();
        assert!(
            reboot.status.success(),
            "{} {}",
            String::from_utf8_lossy(&reboot.stdout),
            String::from_utf8_lossy(&reboot.stderr)
        );
        assert!(String::from_utf8_lossy(&reboot.stdout).contains("1 passed"));
        eprintln!("profile restart: update={} phase={phase} OK", index >= 6);
    }
}
