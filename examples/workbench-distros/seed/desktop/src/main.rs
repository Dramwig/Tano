// SPDX-License-Identifier: Apache-2.0
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use tauri::Manager;

fn main() {
    let mode = std::env::args().nth(1).unwrap_or_else(|| "board".into());
    let title = match mode.as_str() {
        "board" => "看板与日报",
        "mail" => "只读邮件",
        "agent" => "工具链",
        _ => panic!("Unknown review target"),
    };
    if mode != "mail" {
        std::env::remove_var("TANO_Q7_IMAP_ENABLE");
        std::env::remove_var("TANO_Q7_IMAP_ACCOUNT");
    }
    let builder = tauri::Builder::default().setup(move |app| {
        let data = app.path().app_local_data_dir()?.join(&mode);
        std::fs::create_dir_all(&data)?;
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
            .data_directory(data)
            .title(format!("同页 · 独立种子验收 · {title}"))
            .inner_size(1180., 840.)
            .build()?;
        Ok(())
    });
    // No factory feature policies or probe commands. All approvals use the normal trusted UI.
    tano_native::configure_with_activations(builder, &[], |_| false, &[])
        .run(tauri::generate_context!())
        .expect("cannot start seed review");
}
