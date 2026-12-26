// SPDX-License-Identifier: Apache-2.0
use super::*;

fn diagnostic_connection() -> (StoredConnection, String) {
    let directory = std::env::var("TANO_ASSISTANT_DIAGNOSTIC_DATA")
        .expect("explicit assistant data directory required");
    let connection_id = std::env::var("TANO_ASSISTANT_DIAGNOSTIC_CONNECTION")
        .expect("explicit connection ID required");
    let model = std::env::var("TANO_ASSISTANT_DIAGNOSTIC_MODEL").expect("explicit model required");
    let config = read_connections(Path::new(&directory))
        .unwrap()
        .into_iter()
        .find(|entry| entry.config.id == connection_id)
        .expect("selected connection not found");
    (config, model)
}

#[tokio::test]
#[ignore = "opt-in authenticated tool round trip; synthetic data, no workspace writes"]
async fn configured_provider_tool_round_trip() {
    let (config, model) = diagnostic_connection();
    let mut request = json!({"model":model, "messages":[
        {"role":"system", "content":"You are the Tano workspace assistant."},
        {"role":"system", "content":"Use the read_document tool before answering any question about a document."},
        {"role":"system", "content":"After the tool receipt, reply with exactly the document content and no other words. Do not repeat tool calls."},
        {"role":"user", "content":"Read document fixture and reply with its content."}
    ], "tools":[{"type":"function", "function":{"name":"read_document", "description":"Read the requested document", "parameters":{"type":"object", "properties":{"fileId":{"type":"string"}}, "required":["fileId"], "additionalProperties":false}}}]});
    let client = http_client(Duration::from_secs(120)).unwrap();
    let mut profile = api::Profile::for_request(&config.config, &request, None);
    let (_sender, mut cancelled) = watch::channel(false);
    for round in 0..2 {
        let response = api::open_stream(
            &client,
            &config,
            &request,
            &mut profile,
            &mut cancelled,
            |kind| {
                println!("Provider adaptation: {kind}");
                Ok(())
            },
        )
        .await
        .unwrap();
        let bytes = response.bytes().await.unwrap();
        assert!(bytes.len() <= 4_000_000);
        let text = std::str::from_utf8(&bytes).unwrap();
        let mut content = String::new();
        let mut calls = std::collections::BTreeMap::<u64, Value>::new();
        let mut done = false;
        let mut finish = String::new();
        for data in text
            .lines()
            .filter_map(|line| line.strip_prefix("data:").map(str::trim))
        {
            if data == "[DONE]" {
                done = true;
                continue;
            }
            let frame: Value = serde_json::from_str(data).unwrap();
            assert!(
                frame.get("error").is_none(),
                "provider returned a stream error"
            );
            let choice = &frame["choices"][0];
            if let Some(reason) = choice["finish_reason"].as_str() {
                finish = reason.into();
            }
            if let Some(delta) = choice["delta"]["content"].as_str() {
                content.push_str(delta);
            }
            for delta in choice["delta"]["tool_calls"]
                .as_array()
                .into_iter()
                .flatten()
            {
                let call = calls.entry(delta["index"].as_u64().unwrap()).or_insert_with(|| json!({"id":"", "type":"function", "function":{"name":"", "arguments":""}}));
                for path in ["/id", "/function/name", "/function/arguments"] {
                    if let Some(part) = delta.pointer(path).and_then(Value::as_str) {
                        let value = call.pointer_mut(path).unwrap();
                        *value = json!(format!("{}{part}", value.as_str().unwrap()));
                    }
                }
            }
        }
        assert!(done, "provider stream did not complete");
        if round == 0 {
            assert_eq!(finish, "tool_calls");
            assert_eq!(calls.len(), 1);
            let call = calls.into_values().next().unwrap();
            assert_eq!(call["function"]["name"], "read_document");
            assert_eq!(
                serde_json::from_str::<Value>(call["function"]["arguments"].as_str().unwrap())
                    .unwrap(),
                json!({"fileId":"fixture"})
            );
            let messages = request["messages"].as_array_mut().unwrap();
            messages
                .push(json!({"role":"assistant", "content":content, "tool_calls":[call.clone()]}));
            messages
                .push(json!({"role":"tool", "tool_call_id":call["id"], "content":"TANO_API_OK"}));
        } else {
            assert_eq!(finish, "stop");
            assert!(calls.is_empty());
            assert!(
                content.contains("TANO_API_OK"),
                "provider did not use the synthetic receipt"
            );
        }
        println!("Provider round {} completed", round + 1);
    }
}

#[tokio::test]
#[ignore = "opt-in authenticated provider diagnostic; sends only a synthetic prompt"]
async fn configured_provider_diagnostic() {
    let (mut config, model) = diagnostic_connection();
    if let Ok(protocol) = std::env::var("TANO_ASSISTANT_DIAGNOSTIC_PROTOCOL") {
        config.config.protocol = serde_json::from_value(json!(protocol)).unwrap();
    }
    let mut request = json!({"model": model, "messages": [
        {"role": "system", "content": "You are the Tano workspace assistant."},
        {"role": "system", "content": "Use only supplied reference snapshots."},
        {"role": "system", "content": "Propose edits for user review; never write directly."},
        {"role": "user", "content": "Reply only OK. This is a connection diagnostic."}
    ]});
    if std::env::var_os("TANO_ASSISTANT_DIAGNOSTIC_TOOLS").is_some() {
        request["tools"] = json!([{"type": "function", "function": {"name": "read_document", "description": "Read a reference document", "parameters": {"type": "object", "properties": {"fileId": {"type": "string"}}, "required": ["fileId"]}}}]);
    }
    let body = request_body(&config.config, request).unwrap();
    let response = authenticate(
        http_client(Duration::from_secs(30))
            .unwrap()
            .post(generation_endpoint(&config.config).unwrap())
            .json(&body),
        &config,
    )
    .unwrap()
    .send()
    .await
    .expect("provider request failed");
    println!("Provider diagnostic HTTP {}", response.status().as_u16());
    if response.status().is_success() {
        return;
    }
    let bytes = response.bytes().await.unwrap();
    assert!(bytes.len() <= 32_768, "diagnostic error body too large");
    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
        println!("Provider returned a non-JSON error body");
        return;
    };
    let secret = config
        .credential
        .as_ref()
        .map(|id| credential(id).unwrap().get_password().unwrap())
        .unwrap_or_default();
    for field in ["type", "code", "param", "message"] {
        if let Some(text) = value
            .get("error")
            .unwrap_or(&value)
            .get(field)
            .and_then(Value::as_str)
        {
            let text = if secret.is_empty() {
                text.to_owned()
            } else {
                text.replace(&secret, "[redacted]")
            };
            println!(
                "{field}: {}",
                text.chars()
                    .filter(|character| !character.is_control())
                    .take(400)
                    .collect::<String>()
            );
        }
    }
}
#[test]
fn external_root_keys_match_node_file_identity() {
    assert_eq!(external_root_key("100:1:5").unwrap(), "100:4294967301");
    assert_eq!(external_root_key("100:1000").unwrap(), "100:1000");
    assert!(external_root_key("").is_err());
}
#[test]
fn cancellation_before_registration_and_between_windows() {
    let mut requests = Requests::default();
    requests.stop("main:one".into()).unwrap();
    assert!(requests.start("main:one").is_err());
    let receiver = requests.start("other:one").unwrap();
    assert!(!*receiver.borrow());
    requests.stop("other:one".into()).unwrap();
    assert!(*receiver.borrow());
    assert!(requests.start("other:one").is_err());
    let main = requests.start("main:two").unwrap();
    let other = requests.start("other:two").unwrap();
    requests.stop_window("main");
    assert!(*main.borrow());
    assert!(!*other.borrow());
}
#[test]
fn rejects_leaking_or_insecure_endpoints() {
    for url in [
        "http://example.com/v1",
        "https://user:secret@example.com",
        "https://example.com?key=secret",
        "file:///notes",
        "https://example.com/#token",
    ] {
        assert!(endpoint(url).is_err(), "{url}");
    }
    assert_eq!(
        endpoint("https://example.com/v1/").unwrap().as_str(),
        "https://example.com/v1/chat/completions"
    );
    assert!(endpoint("http://127.0.0.1:1234/v1").is_ok());
}
#[test]
fn connection_icon_round_trip_and_legacy_compatibility() {
    let mut value = json!({"id": uuid::Uuid::new_v4().to_string(), "name": "test", "endpoint": "https://example.com/v1", "tools": false, "maxOutputTokens": 2048});
    let legacy: Connection = serde_json::from_value(value.clone()).unwrap();
    assert!(legacy.icon.is_none());
    value["icon"] = json!("siliconcloud");
    let config: Connection = serde_json::from_value(value.clone()).unwrap();
    assert!(validate_connection(&config).is_ok());
    assert_eq!(
        serde_json::to_value(config).unwrap()["icon"],
        "siliconcloud"
    );
    value["icon"] = json!("<svg onload=alert(1)>");
    assert!(validate_connection(&serde_json::from_value(value).unwrap()).is_err());
}
#[test]
fn builds_only_authorized_requests_and_scopes_session_identity() {
    let connection = Connection {
        id: uuid::Uuid::new_v4().to_string(),
        name: "test".into(),
        kind: crate::assistant_cli::Kind::Api,
        cli_path: String::new(),
        cli_native_capabilities: false,
        execution_target: ExecutionTarget::Local,
        icon: None,
        quota: None,
        reasoning_effort: None,
        endpoint: "https://example.com/v1".into(),
        protocol: Protocol::ChatCompletions,
        auto_adapt: true,
        _legacy_model: Some("old-default".into()),
        tools: false,
        max_output_tokens: 2048,
        has_key: false,
    };
    assert!(request_body(&connection, json!({"model": "test", "messages": [{"role": "user", "content": "hello"}], "tools": [{"function": {"name": "execute_shell"}}]})).is_err());
    assert!(request_body(
        &connection,
        json!({"messages": [{"role": "user", "content": "hello"}]})
    )
    .is_err());
    let body = request_body(
        &connection,
        json!({"model": "test", "messages": [{"role": "user", "content": "hello"}]}),
    )
    .unwrap();
    assert_eq!(body["model"], "test");
    let session = json!({"version": 1, "id": uuid::Uuid::new_v4().to_string(), "workspaceId": "one", "messages": []});
    assert!(validate_session(&session, "two").is_err());
    assert!(validate_session(&session, "one").is_ok());

    let mut bridged = json!({
        "version": 1,
        "id": uuid::Uuid::new_v4().to_string(),
        "workspaceId": "one",
        "messages": [{
            "sources": [{"workspaceId": "one"}, {"workspaceId": "foreign"}],
            "proposals": [{"workspaceId": "one"}]
        }]
    });
    assert_eq!(accepted_workspace_id(&bridged, "one"), Some("one"));
    assert_eq!(accepted_workspace_id(&bridged, "two"), None);
    rewrite_session_workspace_id(&mut bridged, "one", crate::PERSONAL_SPACE_ID);
    assert_eq!(bridged["workspaceId"], crate::PERSONAL_SPACE_ID);
    assert_eq!(
        bridged["messages"][0]["sources"][0]["workspaceId"],
        crate::PERSONAL_SPACE_ID
    );
    assert_eq!(
        bridged["messages"][0]["sources"][1]["workspaceId"],
        "foreign"
    );
    assert_eq!(
        bridged["messages"][0]["proposals"][0]["workspaceId"],
        crate::PERSONAL_SPACE_ID
    );
    assert_eq!(
        accepted_workspace_id(&bridged, "one"),
        Some(crate::PERSONAL_SPACE_ID)
    );
    let reference_request = json!({"model": "test", "messages": [{"role": "user", "content": "context"}],
        "tools": [{"type": "function", "function": {"name": "read_reference_context", "parameters": {"type": "object"}}}]});
    assert!(request_body(&connection, reference_request.clone()).is_err());
    let mut enabled = connection;
    enabled.tools = true;
    for protocol in [Protocol::ChatCompletions, Protocol::Responses] {
        enabled.protocol = protocol;
        let body = request_body(&enabled, reference_request.clone()).unwrap();
        let name = if matches!(enabled.protocol, Protocol::Responses) {
            &body["tools"][0]["name"]
        } else {
            &body["tools"][0]["function"]["name"]
        };
        assert_eq!(name, "read_reference_context");
    }
}
#[test]
fn only_accepts_bounded_names_in_the_kernel_namespace() {
    for name in ["kernel_", "kernel_1", "kernel_TOOL", "kernel_a.b", "shell"] {
        assert!(!is_kernel_tool_name(name));
    }
    assert!(is_kernel_tool_name("kernel_diff_module"));
    assert!(!is_kernel_tool_name(&format!("kernel_{}", "a".repeat(57))));
}

#[test]
fn kernel_tools_follow_the_connection_tool_permission() {
    let names = [
        "find",
        "grep",
        "read",
        "edit",
        "write",
        "read_skill",
        "load_tools",
        "kernel_inspect",
        "kernel_read_module_source",
        "kernel_stage",
        "kernel_install",
        "kernel_rollback",
        "kernel_exit_takeover",
        "kernel_diff_module",
    ];
    let tools: Vec<_> = names
        .iter()
        .map(|name| json!({"type": "function", "function": {"name": name, "parameters": {"type": "object"}}}))
        .collect();
    let request = json!({
        "model": "test",
        "messages": [{"role": "user", "content": "Open a board"}],
        "tools": tools
    });
    let mut connection: Connection = serde_json::from_value(json!({
        "id": "kernel-smoke", "name": "Kernel", "endpoint": "http://127.0.0.1:43847/v1",
        "tools": false, "maxOutputTokens": 2048
    }))
    .unwrap();
    assert!(request_body(&connection, request.clone()).is_err());

    connection.tools = true;
    for protocol in [Protocol::ChatCompletions, Protocol::Responses] {
        connection.protocol = protocol;
        let body = request_body(&connection, request.clone()).unwrap();
        for (index, name) in names.iter().enumerate() {
            let tool = &body["tools"][index];
            let wire_name = match protocol {
                Protocol::ChatCompletions => &tool["function"]["name"],
                Protocol::Responses => &tool["name"],
            };
            assert_eq!(wire_name, *name);
        }
    }

    let mut unknown = request;
    unknown["tools"][0]["function"]["name"] = json!("unrecognized_tool");
    assert!(request_body(&connection, unknown.clone()).is_err());
    unknown["tools"][0]["function"]["name"] = json!("kernel_invalid-name");
    assert!(request_body(&connection, unknown).is_err());
}

#[test]
fn desktop_coding_deferred_and_namespaced_tools_are_authorized() {
    let names = [
        "find",
        "grep",
        "read",
        "edit",
        "write",
        "shell",
        "load_tools",
        "read_skill",
        "goal_complete",
        "web_fetch",
        "memory_recall",
        "memory_store",
        "memory_trace",
        "memory_forget",
        "inspect_plugins",
        "inspect_plugin_logs",
        "open_plugin_view",
        "ui_inspect",
        "ui_query",
        "ui_act",
        "ui_visual_state",
        "ui_capture",
        "inspect_workbench_overlay",
        "propose_workbench_overlay",
        "forge_inspect_drafts",
        "forge_upsert_draft",
        "forge_trial_draft",
        "plugin__github__list_issues",
        "mcp__filesystem__read_file",
    ];
    let tools: Vec<_> = names
        .iter()
        .map(|name| json!({"type": "function", "function": {"name": name, "parameters": {"type": "object"}}}))
        .collect();
    let request = json!({
        "model": "test",
        "messages": [{"role": "user", "content": "Check workspace"}],
        "tools": tools
    });
    let mut connection: Connection = serde_json::from_value(json!({
        "id": "desktop-tools", "name": "Desktop", "endpoint": "http://127.0.0.1:43847/v1",
        "tools": false, "maxOutputTokens": 2048
    }))
    .unwrap();
    assert!(request_body(&connection, request.clone()).is_err());

    connection.tools = true;
    let body = request_body(&connection, request.clone()).unwrap();
    assert_eq!(body["tools"].as_array().unwrap().len(), names.len());

    for bad in [
        "plugin__",
        "plugin__github",
        "plugin____tool",
        "plugin__github__",
        "plugin__github__bad.name",
        "mcp__server__bad name",
        &format!("plugin__a__{}", "x".repeat(60)),
    ] {
        let mut invalid = request.clone();
        invalid["tools"][0]["function"]["name"] = json!(bad);
        assert!(
            request_body(&connection, invalid).is_err(),
            "expected {bad} to be rejected"
        );
    }
}
#[test]
fn reasoning_override_round_trips_without_changing_legacy_connections() {
    let legacy = json!({"id":"connection-test","name":"Codex","kind":"codex-cli","endpoint":"","tools":false,"maxOutputTokens":4096});
    let connection: Connection = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(connection.reasoning_effort, None);
    assert!(serde_json::to_value(connection)
        .unwrap()
        .get("reasoningEffort")
        .is_none());
    let mut configured = legacy;
    configured["reasoningEffort"] = json!("low");
    configured["cliNativeCapabilities"] = json!(true);
    let connection: Connection = serde_json::from_value(configured.clone()).unwrap();
    assert!(connection.cli_native_capabilities);
    assert_eq!(
        serde_json::to_value(connection).unwrap()["cliNativeCapabilities"],
        true
    );
    configured["reasoningEffort"] = json!("unsupported");
    assert!(serde_json::from_value::<Connection>(configured).is_err());
}

#[test]
fn conversation_reasoning_takes_precedence_and_can_explicitly_inherit_cli() {
    use crate::assistant_cli::{Kind, ReasoningEffort};
    let mut config: Connection = serde_json::from_value(json!({"id":"connection-test","name":"Codex","kind":"codex-cli","endpoint":"","tools":false,"maxOutputTokens":4096,"reasoningEffort":"high"})).unwrap();
    assert_eq!(
        requested_reasoning_effort(&config, &json!({})).unwrap(),
        Some(ReasoningEffort::High)
    );
    assert_eq!(
        requested_reasoning_effort(&config, &json!({"reasoningEffort":"low"})).unwrap(),
        Some(ReasoningEffort::Low)
    );
    assert_eq!(
        requested_reasoning_effort(&config, &json!({"reasoningEffort":"cli-default"})).unwrap(),
        None
    );
    for value in [json!("invalid"), json!(null), json!({}), json!(1)] {
        assert!(requested_reasoning_effort(&config, &json!({"reasoningEffort":value})).is_err());
    }
    config.kind = Kind::ClaudeCli;
    assert!(requested_reasoning_effort(&config, &json!({"reasoningEffort":"low"})).is_err());
}

#[test]
fn atomic_data_replacement_and_corrupt_connections_are_preserved() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("connections.json");
    atomic_json(&path, &Vec::<StoredConnection>::new()).unwrap();
    assert!(read_connections(temp.path()).unwrap().is_empty());
    let stored = StoredConnection {
        quota_credential: None,
        config: Connection {
            id: uuid::Uuid::new_v4().to_string(),
            name: "fixture".into(),
            kind: crate::assistant_cli::Kind::Api,
            cli_path: String::new(),
            cli_native_capabilities: false,
            execution_target: ExecutionTarget::Local,
            icon: None,
            quota: None,
            reasoning_effort: None,
            endpoint: "http://127.0.0.1:1441/v1".into(),
            protocol: Protocol::ChatCompletions,
            auto_adapt: true,
            _legacy_model: None,
            tools: true,
            max_output_tokens: 4096,
            has_key: false,
        },
        credential: None,
    };
    atomic_json(&path, &vec![stored.clone()]).unwrap();
    let loaded = read_connections(temp.path()).unwrap();
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].config.id, stored.config.id);
    assert!(!loaded[0].config.has_key);
    std::fs::write(&path, b"corrupt").unwrap();
    assert!(read_connections(temp.path()).is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"corrupt");
}
#[test]
fn legacy_models_are_read_but_not_saved_as_connection_settings() {
    let value = json!({"id": uuid::Uuid::new_v4().to_string(), "name": "legacy", "endpoint": "https://example.com/v1", "model": "legacy-model", "tools": true, "maxOutputTokens": 2048});
    let connection: Connection = serde_json::from_value(value).unwrap();
    validate_connection(&connection).unwrap();
    assert_eq!(connection._legacy_model.as_deref(), Some("legacy-model"));
    let serialized = serde_json::to_value(connection).unwrap();
    assert!(serialized.get("model").is_none());
    let restored: Connection = serde_json::from_value(serialized).unwrap();
    assert!(restored._legacy_model.is_none());
    assert!(matches!(restored.protocol, Protocol::ChatCompletions));
}
#[test]
fn authorizes_task_follow_up_tools_for_both_api_protocols() {
    let names = [
        "ask_user",
        "propose_edit",
        "propose_create",
        "propose_delete",
        "propose_rename",
        "propose_move",
        "search_documents",
        "read_document",
        "read_workspace_objects",
        "read_reference_context",
        "propose_event",
        "propose_relation",
        "propose_task_update",
        "propose_assignment",
        "propose_relation_change",
        "query_tasks",
        "edit_document",
        "create_document",
        "delete_document",
        "rename_document",
        "move_document",
        "create_event",
        "create_relation",
        "update_task",
        "update_assignment",
        "change_relation",
    ];
    for protocol in ["responses", "chat-completions"] {
        let config: Connection =
            serde_json::from_value(json!({"id": uuid::Uuid::new_v4().to_string(),
            "name": "test", "endpoint": "https://example.com/v1", "protocol": protocol,
            "tools": true, "maxOutputTokens": 2048}))
            .unwrap();
        let tools: Vec<Value> = names
            .iter()
            .map(|name| {
                json!({"type": "function", "function": {
            "name": name, "description": "review", "parameters": {"type": "object"}}})
            })
            .collect();
        let request = json!({"model": "test", "messages": [{"role": "user", "content": "follow up"}], "tools": tools});
        assert_eq!(
            request_body(&config, request.clone()).unwrap()["tools"]
                .as_array()
                .unwrap()
                .len(),
            26
        );
        let mut forbidden = request;
        forbidden["tools"][10]["function"]["name"] = json!("execute_shell");
        assert!(request_body(&config, forbidden).is_err());
    }
    assert_eq!(assistant_protocol_version(), 15);
}
#[test]
fn sends_clipboard_media_in_each_provider_protocol() {
    let mut config: Connection = serde_json::from_value(json!({
        "id":"1735eb4e-b089-42e4-b1e2-1d92d4992063", "name":"fixture",
        "endpoint":"https://example.com/v1", "protocol":"chat-completions",
        "tools":true, "maxOutputTokens":4096
    }))
    .unwrap();
    let request = json!({"model":"test","messages":[{"role":"user","content":"Review these",
        "attachments":[{"name":"image.png","mime":"image/png","data":"UE5H"},
            {"name":"report.pdf","mime":"application/pdf","data":"JVBERi0="}]}]});
    let chat = request_body(&config, request.clone()).unwrap();
    assert_eq!(
        chat["messages"][0]["content"],
        json!([
            {"type":"text","text":"Review these"},
            {"type":"image_url","image_url":{"url":"data:image/png;base64,UE5H"}},
            {"type":"file","file":{"filename":"report.pdf","file_data":"data:application/pdf;base64,JVBERi0="}}
        ])
    );
    assert!(chat["messages"][0].get("attachments").is_none());
    config.protocol = Protocol::Responses;
    let responses = request_body(&config, request.clone()).unwrap();
    assert_eq!(
        responses["input"][0]["content"],
        json!([
            {"type":"input_text","text":"Review these"},
            {"type":"input_image","image_url":"data:image/png;base64,UE5H","detail":"auto"},
            {"type":"input_file","filename":"report.pdf","file_data":"data:application/pdf;base64,JVBERi0="}
        ])
    );
    let mut invalid = request;
    invalid["messages"][0]["attachments"][0]["data"] = json!("https://example.org/image.png");
    assert!(request_body(&config, invalid).is_err());

    let xls_request = json!({"model":"gpt-5.4","messages":[{"role":"user","content":"Read this",
        "attachments":[{"name":"05-Excel旧版-双工作表和分页.xls","mime":"application/vnd.ms-excel","data":"0M8R4Q=="}]}]});
    let mut codex: Connection = serde_json::from_value(json!({
        "id":"1735eb4e-b089-42e4-b1e2-1d92d4992064", "name":"codex", "kind":"codex-cli",
        "endpoint":"", "tools":true, "maxOutputTokens":4096
    }))
    .unwrap();
    assert!(request_body(&codex, xls_request.clone()).is_err());
    codex.cli_native_capabilities = true;
    let staged = request_body(&codex, xls_request.clone()).unwrap();
    assert_eq!(
        staged["messages"][0]["content"][1]["file"]["filename"],
        "05-Excel旧版-双工作表和分页.xls"
    );
    codex.execution_target = ExecutionTarget::RemoteHost {
        host_id: "remote-1".into(),
    };
    assert!(request_body(&codex, xls_request).is_err());
}

#[test]
fn chat_combines_only_leading_system_messages_and_preserves_tool_receipts() {
    let config: Connection = serde_json::from_value(json!({
        "id":"1735eb4e-b089-42e4-b1e2-1d92d4992063", "name":"fixture",
        "endpoint":"https://example.com/v1", "protocol":"chat-completions",
        "tools":true, "maxOutputTokens":4096
    }))
    .unwrap();
    let request = json!({"model":"chosen-model", "messages":[
        {"role":"system", "content":"workspace instructions"},
        {"role":"system", "content":"current time"},
        {"role":"system", "content":"workspace rules"},
        {"role":"user", "content":"document data"},
        {"role":"assistant", "content":null, "tool_calls":[{"id":"call-one", "type":"function", "function":{"name":"read_document", "arguments":"{}"}}]},
        {"role":"tool", "tool_call_id":"call-one", "content":"receipt"},
        {"role":"system", "content":"later instruction"}
    ]});
    let original = request.clone();
    let body = request_body(&config, request.clone()).unwrap();
    assert_eq!(
        body["messages"][0],
        json!({"role":"system", "content":"workspace instructions\n\ncurrent time\n\nworkspace rules"})
    );
    assert_eq!(
        &body["messages"].as_array().unwrap()[1..],
        &original["messages"].as_array().unwrap()[3..]
    );
    assert_eq!(body["model"], original["model"]);
    assert_eq!(body["max_completion_tokens"], 4096);
    assert_eq!(request, original);
    let mut responses = config.clone();
    responses.protocol = Protocol::Responses;
    let response_body = request_body(&responses, original).unwrap();
    assert_eq!(
        response_body["instructions"],
        "workspace instructions\n\ncurrent time\n\nworkspace rules\n\nlater instruction"
    );
}

#[test]
fn responses_requests_preserve_reasoning_and_use_flat_tools() {
    let config: Connection = serde_json::from_value(json!({"id": uuid::Uuid::new_v4().to_string(), "name": "test", "endpoint": "https://example.com/v1", "protocol": "responses", "tools": true, "maxOutputTokens": 2048})).unwrap();
    let items = json!([
        {"type": "reasoning", "encrypted_content": "opaque", "summary": []},
        {"type": "function_call", "call_id": "call_one", "name": "propose_create", "arguments": "{}"}
    ]);
    let body = request_body(&config, json!({"model": "chosen-model", "messages": [
        {"role": "system", "content": "first"}, {"role": "system", "content": "second"},
        {"role": "user", "content": "hello"},
        {"role": "assistant", "content": null, "responseItems": items},
        {"role": "tool", "tool_call_id": "call_one", "content": "{\"written\":false}"}
    ], "tools": [{"type": "function", "function": {"name": "propose_create", "description": "propose", "parameters": {"type": "object"}}}]})).unwrap();
    assert_eq!(
        generation_endpoint(&config).unwrap().as_str(),
        "https://example.com/v1/responses"
    );
    assert_eq!(body["model"], "chosen-model");
    assert_eq!(body["instructions"], "first\n\nsecond");
    assert_eq!(body["input"][1], items[0]);
    assert_eq!(body["input"][2], items[1]);
    assert_eq!(body["input"][3]["type"], "function_call_output");
    assert_eq!(body["input"][3]["call_id"], "call_one");
    assert_eq!(body["tools"][0]["name"], "propose_create");
    assert_eq!(body["tools"][0]["strict"], false);
    assert_eq!(body["store"], false);
    assert_eq!(body["include"], json!(["reasoning.encrypted_content"]));
    assert_eq!(body["max_output_tokens"], 2048);
    assert!(body.get("messages").is_none());
    assert!(body.get("max_completion_tokens").is_none());
    assert!(request_body(&config, json!({"model": "test", "messages": [{"role": "assistant", "responseItems": [{"type": "computer_call"}]}]})).is_err());
}
#[test]
fn provider_errors_explain_known_causes_without_echoing_untrusted_text() {
    let bytes =
        br#"{"error":{"code":"protocol_not_supported","message":"secret and untrusted text"}}"#;
    let error = provider_error(400, bytes);
    assert!(error.contains("切换 Responses"));
    assert!(!error.contains("secret"));
    assert!(provider_error(400, b"<html>secret</html>").contains("HTTP 400"));
    assert!(!provider_error(400, b"<html>secret</html>").contains("secret"));
    assert!(provider_error(401, b"{}").contains("API 密钥"));
    assert!(provider_error(
        403,
        br#"{"error":{"code":"api_error","message":"Please use the standard Codex client"}}"#
    )
    .contains("标准 Codex 客户端"));
}
#[test]
fn catalog_adapters_cannot_override_standard_ids_or_select_private_fields() {
    let formats = [CatalogFormat::Model, CatalogFormat::Id, CatalogFormat::Name];
    let other = json!({"models":[{"model":"b","name":"other"},{"name":"a"},{"id":"a"}]});
    assert!(parse_catalog(other.clone(), &[]).is_err());
    assert_eq!(parse_catalog(other, &formats).unwrap(), vec!["a", "b"]);
    assert!(serde_json::from_str::<CatalogFormat>(r#""token""#).is_err());
    assert!(parse_catalog(json!({"models":[{"name":"a\nb"}]}), &formats).is_err());
    assert!(parse_catalog(json!({"data": null, "models":[{"id":"b"}]}), &formats).is_err());
    assert!(parse_catalog(json!({"models": vec![json!({"id": "a"});1001]}), &formats).is_err());
    assert_eq!(
        parse_catalog(json!({"data":[{"id":"a"}],"models":[{"id":"b"}]}), &formats).unwrap(),
        vec!["a"]
    );
}
#[test]
fn lists_unique_valid_models_and_builds_safe_discovery_endpoints() {
    assert_eq!(
        parse_models(json!({"data": [{"id": "b"}, {"id": "a"}, {"id": "b"}]})).unwrap(),
        vec!["a", "b"]
    );
    assert!(parse_models(json!({"data": []})).unwrap().is_empty());
    for value in [
        json!({}),
        json!({"data": ["a"]}),
        json!({"data": [{"id": ""}]}),
        json!({"data": [{"id": "a\nb"}]}),
    ] {
        assert!(parse_models(value).is_err());
    }
    assert!(parse_models(json!({"data": vec![json!({"id": "a"}); 1001]})).is_err());
    assert!(!valid_model_id(&"a".repeat(201)));
    assert!(!valid_model_id(" spaced "));
    assert_eq!(
        service_endpoint("https://example.com/v1/", "models")
            .unwrap()
            .as_str(),
        "https://example.com/v1/models"
    );
    assert!(service_endpoint("http://example.com/v1", "models").is_err());
}

#[test]
fn builds_transcription_multipart_and_parses_response() {
    let body = build_transcription_multipart(
        "test-boundary",
        b"AUDIO",
        "audio/webm",
        "voice.webm",
        "whisper-1",
        Some("zh"),
    );
    let text = String::from_utf8(body).unwrap();
    assert!(text.contains("--test-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.webm\"\r\nContent-Type: audio/webm\r\n\r\nAUDIO\r\n"));
    assert!(text.contains("name=\"model\"\r\n\r\nwhisper-1\r\n"));
    assert!(text.contains("name=\"language\"\r\n\r\nzh\r\n"));
    assert!(text.ends_with("--test-boundary--\r\n"));
    assert_eq!(
        parse_transcription_response(r#"{"text":"  你好，世界  "}"#.as_bytes()).unwrap(),
        "你好，世界"
    );
    assert_eq!(
        parse_transcription_response(b"  plain transcript \n").unwrap(),
        "plain transcript"
    );
    assert!(parse_transcription_response(br#"{"other":"x"}"#).is_err());
}
