#[cfg(desktop)]
mod shell_open;

// Native command ownership is part of the trusted desktop product. Neither
// workspace rules nor imported profiles can alter these bindings.
#[cfg(desktop)]
pub const FACTORY_ACTIVATIONS: &[tano_native::activation::FactoryActivation] = &[
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.models",
            groups: &["native.document-models"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &[],
        scope: "tano.document-workbench:device",
        description: "模型连接可在用户授权后通过指定模型和地址发起补全请求。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.updates",
            groups: &["host.updater"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &[],
        scope: "tano.document-workbench:device",
        description: "更新模块可检查版本、下载经签名的软件包并由用户确认安装。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.workspace",
            groups: &["native.storage"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &[
            "tano.suite.writing",
            "tano.suite.knowledge",
            "tano.suite.developer",
        ],
        scope: "tano.document-workbench:device",
        description: "文件工作区可打开选定目录，读写文件与附件、管理本机最近使用记录。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.plugins",
            groups: &["native.plugins"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &[],
        scope: "tano.document-workbench:device",
        description: "插件可在工作区授权范围内访问已配置的连接及原生命令。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.import",
            groups: &["native.import"],
        },
        requires: &["tano.workspace"],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.knowledge"],
        scope: "tano.document-workbench:device",
        description: "导入可读取经授权的第三方账号，临时连接在停用时清除。",
    },
    #[cfg(feature = "dev-execution")]
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.execution",
            groups: &["native.execution"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.developer"],
        scope: "tano.document-workbench:device",
        description: "执行服务可提交本地任务，须另行确认执行命令。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.model-gateway",
            groups: &["native.model-gateway"],
        },
        requires: &["tano.models"],
        legacy_enabled: false,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.model-gateway"],
        scope: "tano.document-workbench:device",
        description: "模型网关允许经授权的本机客户端使用指定模型和预算。监听端口需另行确认。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.git",
            groups: &["native.git"],
        },
        requires: &["tano.workspace"],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.developer"],
        scope: "tano.document-workbench:device",
        description: "Git 可查询工作区历史、按已有配置同步并创建本地提交。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.ssh",
            groups: &["native.ssh"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.developer"],
        scope: "tano.document-workbench:device",
        description: "SSH 可连接已配置的远程主机、管理远程工作区及打开终端。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.plans",
            groups: &["native.plans.personal", "native.plans.sync"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.personal"],
        scope: "tano.document-workbench:device",
        description: "计划可读写个人事项，按已配置的连接同步日历和任务。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.mail",
            groups: &["native.mail"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.personal"],
        scope: "tano.document-workbench:device",
        description: "邮箱可使用已连接的账户收发和管理邮件、同步本地缓存。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.models-extensions",
            groups: &["native.models-extensions"],
        },
        requires: &["tano.models"],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.agent"],
        scope: "tano.document-workbench:device",
        description: "模型扩展可管理已保存的连接和凭据、读取服务商目录、查询额度和转录音频。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.agent-harness",
            groups: &["native.agent-harness"],
        },
        requires: &["tano.models"],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.agent"],
        scope: "tano.document-workbench:device",
        description: "Agent 运行环境可使用任务收件箱、CLI、编码工具和 MCP 客户端。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.agent-gateway",
            groups: &["native.live-bridge"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.agent"],
        scope: "tano.document-workbench:device",
        description: "外部 Agent 网关将在本机监听回环端口，允许经授权的 MCP 客户端访问当前工作台。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.terminal",
            groups: &["native.terminal"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.developer"],
        scope: "tano.document-workbench:device",
        description: "集成终端可在桌面端标签页中启动本地交互式命令行会话。",
    },
    tano_native::activation::FactoryActivation {
        binding: tano_native::CommandBinding {
            module_id: "tano.browser",
            groups: &["native.browser"],
        },
        requires: &[],
        legacy_enabled: true,
        window: "main",
        distro_id: "tano.document-workbench",
        suites: &["tano.suite.developer"],
        scope: "tano.document-workbench:device",
        description: "内置浏览器可在桌面端标签页中以独立子 Webview 打开外部网页。",
    },
];

pub const DESKTOP_APP_COMMANDS: &[&str] = &[
    "startup_ready",
    "shell_take_workspace",
    "standalone_read",
    "standalone_write",
    "standalone_copy",
];

/// Returns the native command registry snapshot for this desktop host binary,
/// used by release verification and automated feature-gate tests.
pub fn desktop_capabilities_snapshot() -> tano_native::HostCapabilitiesSnapshot {
    #[allow(unused_mut)]
    let mut host = tano_native::registered_host_builder();
    #[cfg(desktop)]
    tano_native::activation::NativeActivations::bind(&mut host, FACTORY_ACTIVATIONS)
        .expect("invalid native activation bindings");
    host.snapshot(DESKTOP_APP_COMMANDS)
}

#[cfg(desktop)]
fn main_window_config() -> tauri::utils::config::WindowConfig {
    serde_json::from_value(serde_json::json!({
        "label": "main", "title": "Tano / 同页", "width": 1440,
        "height": 940, "minWidth": 800, "minHeight": 580,
        "decorations": false, "dragDropEnabled": false, "backgroundColor": "#f7f7f2"
    }))
    .expect("valid main window configuration")
}

#[tauri::command]
fn startup_ready(webview: tauri::Webview) -> Result<(), String> {
    #[cfg(debug_assertions)]
    eprintln!("[startup] frontend ready: {}", webview.label());
    #[cfg(desktop)]
    if webview.label() == "main" || webview.label().starts_with("file-") {
        webview.window().show().map_err(|error| error.to_string())?;
    }
    #[cfg(mobile)]
    let _ = webview;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(desktop)]
    let shell = shell_open::prepare();
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .manage(shell)
        .setup(|app| {
            shell_open::create_initial(app.handle())?;
            Ok(())
        })
        .plugin(tauri_plugin_single_instance::init(shell_open::receive));
    #[cfg(desktop)]
    let builder = tano_native::configure_with_activations(
        builder,
        DESKTOP_APP_COMMANDS,
        tauri::generate_handler![
            startup_ready,
            shell_open::shell_take_workspace,
            shell_open::standalone_read,
            shell_open::standalone_write,
            shell_open::standalone_copy
        ],
        FACTORY_ACTIVATIONS,
    );
    #[cfg(mobile)]
    let builder = tano_native::configure_with_commands(
        builder,
        &["startup_ready"],
        tauri::generate_handler![startup_ready],
    );
    builder
        .on_page_load(|webview, payload| {
            #[cfg(debug_assertions)]
            eprintln!(
                "[startup] page load: {} {:?}",
                webview.label(),
                payload.event()
            );
            #[cfg(desktop)]
            if (webview.label() == "main" || webview.label().starts_with("file-"))
                && payload.event() == tauri::webview::PageLoadEvent::Started
            {
                // Vite dependency discovery and retry can reload an already visible
                // WebView. Keep the same readiness boundary on every navigation.
                // This hook receives a Webview, not a WebviewWindow. Hiding the
                // child WebView would leave it invisible when the host is shown.
                if let Err(error) = webview.window().hide() {
                    eprintln!("Unable to hide the loading main window: {error}");
                }
                #[cfg(debug_assertions)]
                eprintln!("[startup] navigation hidden");
            }
            #[cfg(mobile)]
            let _ = (webview, payload);
        })
        .run(context)
        .expect("error while running Tano Local");
}
