// SPDX-License-Identifier: Apache-2.0
use super::{protocol::*, routing::*, tests::fixture};
use serde_json::json;
use std::time::Instant;

#[test]
fn native_protocols_never_switch_or_execute_hosted_tools() {
    let mut cfg = fixture();
    let mut router = Router::default();
    for (protocol, path, body) in [
        (
            Protocol::Responses,
            "/responses",
            json!({"model":"coding","input":"hello"}),
        ),
        (
            Protocol::Messages,
            "/messages",
            json!({"model":"coding","messages":[{"role":"user","content":"hello"}]}),
        ),
    ] {
        cfg.connections[1].protocol = protocol;
        let c = &cfg.connections[1];
        assert!(c.connection().endpoint().unwrap().path().ends_with(path));
        let (input, alias, reservation, tools, ran) =
            inspect(body.to_string().as_bytes(), protocol).unwrap();
        assert!(!ran);
        let req = Request {
            protocol,
            alias: &alias,
            client: "c",
            session: None,
            local_only: false,
            tools,
            reservation,
            portable: true,
        };
        assert_eq!(router.choose(&cfg, &req, Instant::now()).unwrap().id, "b");
        if protocol == Protocol::Responses {
            assert_eq!(input["store"], false);
        }
        let mut bad = body.clone();
        bad["tools"] = json!([{"type":"web_search"}]);
        assert!(inspect(bad.to_string().as_bytes(), protocol).is_err());
    }
    for field in [
        "previous_response_id",
        "conversation",
        "store",
        "background",
    ] {
        let mut input = json!({"model":"coding","input":"secret"});
        input[field] = json!(true);
        assert!(inspect(input.to_string().as_bytes(), Protocol::Responses).is_err());
    }
}

#[test]
fn reject_unrecognized_nested_extensions_and_pin_all_tool_histories() {
    for input in [
        json!({"messages":[{"role":"user","content":"x","conversation":"state"}]}),
        json!({"messages":[{"role":"user","content":[{"type":"text","text":"x","file_id":"state"}]}]}),
        json!({"messages":[{"role":"user","content":"x"}],"tool_choice":{"type":"web_search"}}),
        json!({"messages":[{"role":"user","content":"x"}],"tools":[{"type":"function","function":{"name":"f","hosted":true}}]}),
        json!({"messages":[{"role":"assistant","content":null,"tool_calls":[{"type":"web_search"}]}]}),
    ] {
        let mut input = input;
        input["model"] = json!("coding");
        assert!(inspect(input.to_string().as_bytes(), Protocol::Chat).is_err());
    }
    for (protocol, value) in [
        (
            Protocol::Chat,
            json!({"model":"coding","messages":[{"role":"assistant","content":null,"tool_calls":[{"id":"one","type":"function","function":{"name":"f","arguments":"{}"}}]}]}),
        ),
        (
            Protocol::Messages,
            json!({"model":"coding","messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"one","content":"test"}]}]}),
        ),
        (
            Protocol::Responses,
            json!({"model":"coding","input":[{"type":"function_call_output","output":"test","call_id":"one"}]}),
        ),
    ] {
        let (_, _, _, tools, history) = inspect(value.to_string().as_bytes(), protocol).unwrap();
        assert!(tools && history);
    }
}
#[test]
fn split_stream_terminal_frames_record_usage_and_redact_model() {
    for (p,s) in [
        (Protocol::Chat,"data: {\"model\":\"private\",\"usage\":{\"prompt_tokens\":14,\"completion_tokens\":3}}\n\ndata: [DONE]\n\n"),
        (Protocol::Responses,"event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"model\":\"private\",\"usage\":{\"input_tokens\":14,\"output_tokens\":3}}}\n\n"),
        (Protocol::Messages,"data: {\"type\":\"message_start\",\"message\":{\"model\":\"private\",\"usage\":{\"input_tokens\":14}}}\r\n\r\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":3}}\n\ndata: {\"type\":\"message_stop\"}\n\n"),
    ]{
        let mut parser=Stream::default();
        let mut out=vec![];
        for chunk in s.as_bytes().chunks(3){out.extend(parser.push(chunk,p,"coding").unwrap());}
        let text=String::from_utf8(out).unwrap();
        assert!(parser.finished&&text.contains("coding")&&!text.contains("private"));
        assert_eq!(parser.usage.total(),Some(17));
    }
}

#[test]
fn chat_only_accepts_explicit_thinking_opt_out() {
    let mut body = json!({"model":"coding","messages":[{"role":"user","content":"hello"}],"thinking":{"type":"disabled"}});
    let check = |v: &serde_json::Value, protocol| inspect(v.to_string().as_bytes(), protocol);
    assert_eq!(
        check(&body, Protocol::Chat).unwrap().0["thinking"],
        body["thinking"]
    );
    assert!(check(&body, Protocol::Messages).is_err());
    for bad in [
        json!(null),
        json!({"type":"enabled"}),
        json!({"type":"disabled","extra":true}),
    ] {
        body["thinking"] = bad;
        assert!(check(&body, Protocol::Chat).is_err());
    }
}

#[test]
fn a_terminal_data_line_is_not_an_event_until_the_blank_line() {
    for (protocol, line) in [
        (Protocol::Chat, "data: [DONE]"),
        (
            Protocol::Responses,
            r#"data: {"type":"response.completed"}"#,
        ),
        (Protocol::Messages, r#"data: {"type":"message_stop"}"#),
    ] {
        let mut parser = super::protocol::Stream::default();
        let data = format!("{line}\r\n\r");
        let first = parser.push(data.as_bytes(), protocol, "coding").unwrap();
        assert!(!parser.finished);
        assert!(first.is_empty());
        let end = parser
            .push(b"\ndata: invalid\n\n", protocol, "coding")
            .unwrap();
        assert!(parser.finished);
        assert_eq!(String::from_utf8(end).unwrap(), format!("{line}\n\n"));
    }
}

#[test]
fn partial_or_cross_protocol_events_cannot_settle_a_stream() {
    for (protocol, frames) in [
        (Protocol::Responses, concat!(
            "data: {\"type\":\"response.created\",\"response\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":0}}}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"output_tokens\":5}}}\n\n")),
        (Protocol::Messages, concat!(
            "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":1}}}\n\n",
            "data: {\"type\":\"message_stop\"}\n\n")),
        (Protocol::Chat, concat!(
            "data: {\"usage\":{\"prompt_tokens\":10}}\n\n",
            "data: {\"usage\":{\"completion_tokens\":5}}\n\ndata: [DONE]\n\n")),
        (Protocol::Chat, "data: {\"response\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":5}}}\n\ndata: [DONE]\n\n"),
        (Protocol::Chat, "data: {\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":9}}\n\ndata: [DONE]\n\n"),
    ] {
        let mut parser = Stream::default();
        for part in frames.as_bytes().chunks(2) {
            parser.push(part,protocol,"coding").unwrap();
        }
        assert!(parser.finished);
        assert_eq!(parser.usage.total(),None,"{frames}");
    }
}

#[test]
fn messages_cache_counts_once_and_delta_replaces_prior_output() {
    let frames = [
        json!({"type":"message_start","message":{"usage":{"input_tokens":2,"cache_creation_input_tokens":3,"cache_read_input_tokens":5,"output_tokens":1}}}),
        json!({"type":"message_delta","usage":{"output_tokens":2}}),
        json!({"type":"message_delta","usage":{"input_tokens":2,"cache_read_input_tokens":5,"output_tokens":7}}),
        json!({"type":"message_stop"}),
    ];
    let mut parser = Stream::default();
    for frame in frames {
        parser
            .push(
                format!("data: {frame}\r\n\r\n").as_bytes(),
                Protocol::Messages,
                "coding",
            )
            .unwrap();
    }
    assert!(parser.finished);
    assert_eq!(parser.usage.total(), Some(17));
    for (cached, expected) in [
        (json!(5), Some(17)),
        (json!(-1), None),
        (json!(u64::MAX), None),
    ] {
        let mut usage = Usage::default();
        usage.observe(&json!({"usage":{"input_tokens":2,"cache_creation_input_tokens":3,"cache_read_input_tokens":cached,"output_tokens":7}}),Protocol::Messages);
        assert_eq!(usage.total(), expected);
    }
}

#[test]
fn nonstream_usage_uses_only_the_protocol_receipt() {
    let mut usage = Usage::default();
    let output = json!({"usage":{"prompt_tokens":2,"completion_tokens":4,"total_tokens":6},
        "response":{"usage":{"input_tokens":8,"output_tokens":21}}});
    usage.observe(&output, Protocol::Chat);
    assert_eq!(usage.total(), Some(6));
    usage.observe(&output, Protocol::Responses);
    assert_eq!(usage.total(), None);
    usage.observe(&json!({"usage":{"input_tokens":12,"output_tokens":4,"input_tokens_details":{"cached_tokens":9},"total_tokens":16}}),Protocol::Responses);
    assert_eq!(usage.total(), Some(16));
}

#[test]
fn messages_stream_requires_one_start_and_monotone_counters() {
    let start = json!({"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":5,"output_tokens":1}}});
    let delta = json!({"type":"message_delta","usage":{"input_tokens":10,"output_tokens":50}});
    for frames in [
        vec![delta.clone()],
        vec![start.clone(), start.clone(), delta.clone()],
        vec![
            start.clone(),
            json!({"type":"message_delta","usage":{"output_tokens":0}}),
        ],
        vec![
            start.clone(),
            delta.clone(),
            json!({"type":"message_delta","usage":{"output_tokens":1}}),
        ],
        vec![
            start.clone(),
            delta.clone(),
            json!({"type":"message_delta","usage":{"cache_read_input_tokens":0,"output_tokens":50}}),
        ],
        vec![
            start,
            delta,
            json!({"type":"message_delta","usage":{"input_tokens":9,"output_tokens":51}}),
        ],
    ] {
        let mut parser = Stream::default();
        for frame in frames.into_iter().chain([json!({"type":"message_stop"})]) {
            parser
                .push(
                    format!("data: {frame}\n\n").as_bytes(),
                    Protocol::Messages,
                    "coding",
                )
                .unwrap();
        }
        assert!(parser.finished);
        assert_eq!(parser.usage.total(), None);
    }
}
