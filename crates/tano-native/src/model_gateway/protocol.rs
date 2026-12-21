// SPDX-License-Identifier: Apache-2.0
//! Never translate between providers. Reject hosted tool types, arbitrary URL
//! inputs, response references, implicit server-side persistence and sessions.
use super::Protocol;
use serde_json::{json, Value};

fn only(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|object| object.keys().all(|key| keys.contains(&key.as_str())))
}

fn tool_choice(value: &Value, protocol: Protocol) -> bool {
    if protocol != Protocol::Messages
        && matches!(value.as_str(), Some("none" | "auto" | "required"))
    {
        return true;
    }
    match protocol {
        Protocol::Chat => {
            only(value, &["type", "function"])
                && value["type"] == "function"
                && only(&value["function"], &["name"])
                && value["function"]["name"].is_string()
        }
        Protocol::Responses => {
            only(value, &["type", "name"])
                && value["type"] == "function"
                && value["name"].is_string()
        }
        Protocol::Messages => {
            only(value, &["type", "name", "disable_parallel_tool_use"])
                && matches!(
                    value["type"].as_str(),
                    Some("auto" | "any" | "none" | "tool")
                )
                && (value["type"] != "tool" || value["name"].is_string())
                && value
                    .get("disable_parallel_tool_use")
                    .is_none_or(Value::is_boolean)
        }
    }
}

pub(super) fn inspect(
    body: &[u8],
    protocol: Protocol,
) -> Result<(Value, String, u64, bool, bool), &'static str> {
    let mut input: Value = serde_json::from_slice(body).map_err(|_| "invalid_json")?;
    let fields = input.as_object_mut().ok_or("invalid_input")?;
    if fields.keys().any(|k| {
        !matches!(
            k.as_str(),
            "model" | "stream" | "tools" | "tool_choice" | "temperature"
        ) && !match protocol {
            Protocol::Chat => matches!(
                k.as_str(),
                "messages" | "max_tokens" | "stream_options" | "parallel_tool_calls" | "thinking"
            ),
            Protocol::Messages => matches!(k.as_str(), "messages" | "max_tokens" | "system"),
            Protocol::Responses => matches!(
                k.as_str(),
                "input" | "instructions" | "max_output_tokens" | "store" | "parallel_tool_calls"
            ),
        }
    }) {
        return Err("unsupported_field");
    }
    if fields
        .get("thinking")
        .is_some_and(|v| v != &json!({"type":"disabled"}))
    {
        return Err("unsupported_field");
    }
    let alias = fields
        .get("model")
        .and_then(Value::as_str)
        .filter(|s| super::routing::id_ok(s))
        .ok_or("invalid_model")?
        .to_string();
    let responses = protocol == Protocol::Responses;
    let output = fields
        .entry(if responses {
            "max_output_tokens"
        } else {
            "max_tokens"
        })
        .or_insert(json!(1024))
        .as_u64()
        .filter(|n| (1..=8192).contains(n))
        .ok_or("invalid_budget")?;
    if responses
        && fields
            .insert("store".into(), Value::Bool(false))
            .is_some_and(|v| v != false)
    {
        return Err("storage_denied");
    }
    if fields.get("stream").is_some_and(|s| !s.is_boolean())
        || fields
            .get("tool_choice")
            .is_some_and(|v| !tool_choice(v, protocol))
        || fields
            .get("stream_options")
            .is_some_and(|v| !only(v, &["include_usage"]) || !v["include_usage"].is_boolean())
        || fields.get("temperature").is_some_and(|v| !v.is_number())
        || fields
            .get("parallel_tool_calls")
            .is_some_and(|v| !v.is_boolean())
        || fields.get("system").is_some_and(|s| !s.is_string())
        || fields.get("instructions").is_some_and(|s| !s.is_string())
    {
        return Err("invalid_input");
    }
    if let Some(tools) = fields.get("tools") {
        let items = tools.as_array().ok_or("invalid_tools")?;
        if items.len() > 64
            || items.iter().any(|t| {
                !t.is_object()
                    || match protocol {
                        Protocol::Messages => {
                            !only(t, &["name", "description", "input_schema"])
                                || !t["name"].is_string()
                                || !t["input_schema"].is_object()
                        }
                        Protocol::Chat => {
                            t["type"] != "function"
                                || !only(t, &["type", "function"])
                                || !only(
                                    &t["function"],
                                    &["name", "description", "parameters", "strict"],
                                )
                                || !t["function"]["name"].is_string()
                        }
                        Protocol::Responses => {
                            t["type"] != "function"
                                || !only(
                                    t,
                                    &["type", "name", "description", "parameters", "strict"],
                                )
                                || !t["name"].is_string()
                        }
                    }
            })
        {
            return Err("hosted_tools_denied");
        }
    }
    let mut tools = fields.contains_key("tools") || fields.contains_key("tool_choice");
    let mut tool_ran = false;
    let count = match fields.get(if responses { "input" } else { "messages" }) {
        Some(Value::String(s)) if responses && !s.is_empty() => 1,
        Some(Value::Array(messages)) if !messages.is_empty() && messages.len() <= 256 => {
            for message in messages {
                if responses {
                    match message["type"].as_str() {
                        Some("function_call_output")
                            if message["output"].is_string()
                                && message["call_id"].is_string()
                                && only(message, &["type", "call_id", "output"]) =>
                        {
                            tool_ran = true;
                            continue;
                        }
                        Some("function_call")
                            if only(message, &["type", "name", "arguments", "call_id"])
                                && message["name"].is_string()
                                && message["arguments"].is_string()
                                && message["call_id"].is_string() =>
                        {
                            tool_ran = true;
                            tools = true;
                            continue;
                        }
                        Some("message") | None => {}
                        _ => return Err("unsupported_item"),
                    }
                }
                let keys: &[&str] = match protocol {
                    Protocol::Chat => &[
                        "role",
                        "content",
                        "tool_calls",
                        "tool_call_id",
                        "name",
                        "refusal",
                    ],
                    Protocol::Messages => &["role", "content"],
                    Protocol::Responses => &["type", "role", "content"],
                };
                if !only(message, keys) {
                    return Err("unsupported_item");
                }
                if let Some(calls) = message.get("tool_calls") {
                    if message["role"] != "assistant"
                        || !calls.as_array().is_some_and(|items| {
                            !items.is_empty()
                                && items.iter().all(|c| {
                                    only(c, &["type", "id", "function"])
                                        && c["type"] == "function"
                                        && c["id"].is_string()
                                        && only(&c["function"], &["name", "arguments"])
                                        && c["function"]["name"].is_string()
                                        && c["function"]["arguments"].is_string()
                                })
                        })
                    {
                        return Err("unsupported_item");
                    }
                    tool_ran = true;
                }
                match message["role"].as_str() {
                    Some("tool" | "function") if protocol == Protocol::Chat => tool_ran = true,
                    Some("assistant" | "user" | "system" | "developer") => {}
                    _ => return Err("invalid_role"),
                }
                tools |= message.get("tool_calls").is_some();
                match &message["content"] {
                    Value::String(_) => {}
                    Value::Null if tools && protocol == Protocol::Chat => {}
                    Value::Array(parts) => {
                        for p in parts {
                            match p["type"].as_str() {
                                Some("text" | "input_text" | "output_text")
                                    if p["text"].is_string() && only(p, &["type", "text"]) => {}
                                Some("tool_result")
                                    if protocol == Protocol::Messages
                                        && p["content"].is_string()
                                        && p["tool_use_id"].is_string()
                                        && only(
                                            p,
                                            &["type", "tool_use_id", "content", "is_error"],
                                        ) =>
                                {
                                    tool_ran = true
                                }
                                Some("tool_use")
                                    if protocol == Protocol::Messages
                                        && only(p, &["type", "id", "name", "input"])
                                        && p["input"].is_object()
                                        && p["id"].is_string()
                                        && p["name"].is_string() =>
                                {
                                    tool_ran = true
                                }
                                _ => return Err("text_only"),
                            }
                        }
                    }
                    _ => return Err("text_only"),
                }
            }
            messages.len() as u64
        }
        _ => return Err("invalid_messages"),
    };
    let reserve = body.len() as u64 + output + 512 + count * 16;
    Ok((input, alias, reserve, tools || tool_ran, tool_ran))
}

pub(super) fn complete(value: &Value, protocol: Protocol) -> bool {
    match protocol {
        Protocol::Chat => value["choices"].is_array(),
        Protocol::Responses => value["object"] == "response" && value["output"].is_array(),
        Protocol::Messages => value["type"] == "message" && value["content"].is_array(),
    }
}

#[derive(Default)]
pub(super) struct Usage {
    input: Option<u64>,
    output: Option<u64>,
    cache_creation: Option<u64>,
    cache_read: Option<u64>,
    declared: Option<u64>,
    invalid: bool,
    message_started: bool,
    initial_output: Option<u64>,
}
impl Usage {
    // A complete response replaces the whole observation. Never join
    // independent partial frames into an apparently settled receipt.
    pub fn observe(&mut self, response: &Value, protocol: Protocol) {
        let usage = &response["usage"];
        let (input, output) = match protocol {
            Protocol::Chat => ("prompt_tokens", "completion_tokens"),
            Protocol::Responses | Protocol::Messages => ("input_tokens", "output_tokens"),
        };
        *self = Self {
            input: usage[input].as_u64(),
            output: usage[output].as_u64(),
            declared: usage["total_tokens"].as_u64(),
            invalid: usage.get("total_tokens").is_some() && !usage["total_tokens"].is_u64(),
            ..Self::default()
        };
        if protocol == Protocol::Messages {
            self.message_input(usage);
        }
    }
    fn message_input(&mut self, usage: &Value) {
        // Messages reports uncached, cache creation and cache read separately.
        // Deltas are cumulative and may omit unchanged input fields.
        for (key, slot) in [
            ("input_tokens", &mut self.input),
            ("cache_creation_input_tokens", &mut self.cache_creation),
            ("cache_read_input_tokens", &mut self.cache_read),
        ] {
            if let Some(value) = usage.get(key).filter(|v| !v.is_null()) {
                let next = value.as_u64();
                self.invalid |= next.is_none() || next < *slot;
                *slot = next;
            }
        }
    }
    fn stream_event(&mut self, event: &Value, protocol: Protocol) {
        match protocol {
            Protocol::Chat => self.observe(event, protocol),
            Protocol::Responses if event["type"] == "response.completed" => {
                self.observe(&event["response"], protocol)
            }
            Protocol::Messages if event["type"] == "message_start" => {
                self.invalid |= self.message_started;
                self.message_started = true;
                let usage = &event["message"]["usage"];
                self.message_input(usage);
                self.initial_output = usage["output_tokens"].as_u64();
                self.invalid |=
                    usage.get("output_tokens").is_some() && self.initial_output.is_none();
            }
            Protocol::Messages if event["type"] == "message_delta" => {
                let usage = &event["usage"];
                self.message_input(usage);
                let next = usage["output_tokens"].as_u64();
                self.invalid |= !self.message_started
                    || next.is_none()
                    || next < self.output.or(self.initial_output);
                self.output = next;
            }
            _ => {}
        }
    }
    pub fn total(&self) -> Option<u64> {
        let total = self
            .input?
            .checked_add(self.cache_creation.unwrap_or(0))?
            .checked_add(self.cache_read.unwrap_or(0))?
            .checked_add(self.output?)?;
        (!self.invalid && self.declared.is_none_or(|declared| declared == total)).then_some(total)
    }
}

#[derive(Default)]
pub(super) struct Stream {
    pending: Vec<u8>,
    event: Vec<u8>,
    terminal: bool,
    pub finished: bool,
    pub usage: Usage,
}
impl Stream {
    pub fn push(
        &mut self,
        chunk: &[u8],
        protocol: Protocol,
        alias: &str,
    ) -> Result<Vec<u8>, &'static str> {
        if self.finished {
            return Ok(Vec::new());
        }
        self.pending.extend_from_slice(chunk);
        let mut out = vec![];
        let mut start = 0;
        for (end, _) in self
            .pending
            .iter()
            .enumerate()
            .filter(|(_, b)| **b == b'\n')
        {
            let raw = std::str::from_utf8(&self.pending[start..end])
                .map_err(|_| "interrupted")?
                .trim_end_matches('\r');
            start = end + 1;
            // Only a blank line commits an SSE event. An incomplete terminal
            // line must not be flushed by a subsequent interruption notice.
            if raw.is_empty() {
                self.event.push(b'\n');
                out.append(&mut self.event);
                if self.terminal {
                    self.finished = true;
                    break;
                }
                continue;
            }
            if let Some(data) = raw.strip_prefix("data:") {
                if protocol == Protocol::Chat && data.trim() == "[DONE]" {
                    self.terminal = true;
                    self.event.extend_from_slice(b"data: [DONE]\n");
                    continue;
                }
                let mut value: Value =
                    serde_json::from_str(data.trim()).map_err(|_| "interrupted")?;
                self.usage.stream_event(&value, protocol);
                if (protocol == Protocol::Messages && value["type"] == "message_stop")
                    || (protocol == Protocol::Responses && value["type"] == "response.completed")
                {
                    self.terminal = true
                }
                if value.get("model").is_some() {
                    value["model"] = json!(alias)
                }
                for key in ["message", "response"] {
                    if value[key].get("model").is_some() {
                        value[key]["model"] = json!(alias)
                    }
                }
                self.event
                    .extend_from_slice(format!("data: {value}\n").as_bytes());
            } else {
                self.event.extend_from_slice(raw.as_bytes());
                self.event.push(b'\n');
            }
        }
        if self.finished {
            self.pending.clear();
        } else {
            self.pending.drain(..start);
        }
        if self.pending.len() + self.event.len() > 1024 * 1024 {
            return Err("interrupted");
        }
        Ok(out)
    }
}
