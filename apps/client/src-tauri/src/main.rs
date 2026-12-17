#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args_os().any(|arg| arg == "--print-host-capabilities") {
        let snapshot = tano_lib::desktop_capabilities_snapshot();
        println!(
            "{}",
            serde_json::to_string_pretty(&snapshot).expect("serialize host capabilities")
        );
        return;
    }
    tano_lib::run()
}
