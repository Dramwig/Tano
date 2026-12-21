// SPDX-License-Identifier: Apache-2.0
//! Single HTTP/1.1 request per TCP connection. No forwarding, CORS,
// browser-origin requests, transfer encoding, upgrades or header passthrough.
use super::{
    access::Access,
    routing::{id_ok, Protocol},
};
use std::sync::Mutex;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
pub(super) struct Head {
    pub protocol: Option<Protocol>,
    pub client: [u8; 32],
    pub revoked: tokio::sync::watch::Receiver<()>,
    pub size: usize,
    pub session: Option<String>,
    pub local: bool,
}
pub(super) fn parse(head: &str, port: u16, access: &Mutex<Access>) -> Result<Head, &'static str> {
    if !head.is_ascii() {
        return Err("invalid_headers");
    }
    let mut lines = head.split("\r\n");
    let protocol = match lines.next() {
        Some("GET /v1/models HTTP/1.1") => None,
        Some("POST /v1/chat/completions HTTP/1.1") => Some(Protocol::Chat),
        Some("POST /v1/responses HTTP/1.1") => Some(Protocol::Responses),
        Some("POST /v1/messages HTTP/1.1") => Some(Protocol::Messages),
        _ => return Err("unsupported_path"),
    };
    let mut fields = std::collections::HashMap::new();
    for line in lines {
        let (key, value) = line.split_once(':').ok_or("invalid_headers")?;
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || value.bytes().any(|b| b.is_ascii_control())
            || fields
                .insert(key.to_ascii_lowercase(), value.trim())
                .is_some()
        {
            return Err("invalid_headers");
        }
    }
    if fields.get("host") != Some(&format!("127.0.0.1:{port}").as_str())
        || [
            "origin",
            "sec-fetch-site",
            "transfer-encoding",
            "upgrade",
            "expect",
            "content-encoding",
        ]
        .iter()
        .any(|k| fields.contains_key(*k))
    {
        return Err("denied");
    }
    let chat = protocol.is_some();
    let token = match (fields.get("authorization"), fields.get("x-api-key")) {
        (Some(v), None) => v.strip_prefix("Bearer ").ok_or("unauthorized")?,
        (None, Some(v)) if protocol == Some(Protocol::Messages) => *v,
        _ => return Err("unauthorized"),
    };
    // Observe this exact authorization from header acceptance through delivery.
    let (client, revoked) = {
        let access = access.lock().map_err(|_| "unavailable")?;
        let client = access.authenticate(token)?;
        (client, access.client_signal(&client)?)
    };
    let size = fields
        .get("content-length")
        .unwrap_or(&"0")
        .parse::<usize>()
        .map_err(|_| "invalid_length")?;
    if size > 1024 * 1024 || chat != (size > 0) {
        return Err("invalid_length");
    }
    if chat
        && !fields
            .get("content-type")
            .is_some_and(|v| v.split(';').next() == Some("application/json"))
    {
        return Err("invalid_type");
    }
    let session = fields.get("x-tano-session").map(|s| s.to_string());
    if session.as_ref().is_some_and(|s| !id_ok(s)) {
        return Err("invalid_session");
    }
    let local = match fields.get("x-tano-local-only").copied() {
        Some("true") => true,
        Some("false") | None => false,
        _ => return Err("denied"),
    };
    Ok(Head {
        protocol,
        client,
        revoked,
        size,
        session,
        local,
    })
}
pub(super) async fn read(
    socket: &mut TcpStream,
    port: u16,
    access: &Mutex<Access>,
) -> Result<(Head, Vec<u8>), &'static str> {
    let mut data = vec![];
    let mut buf = [0; 2048];
    let last = loop {
        let n = socket.read(&mut buf).await.map_err(|_| "disconnected")?;
        if n == 0 {
            return Err("disconnected");
        }
        data.extend_from_slice(&buf[..n]);
        if data.len() > 16384 {
            return Err("header_too_large");
        }
        if let Some(i) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
    };
    let mut head = parse(
        std::str::from_utf8(&data[..last]).map_err(|_| "invalid_headers")?,
        port,
        access,
    )?;
    let mut body = data.split_off(last + 4);
    let n = body.len();
    if n > head.size {
        return Err("invalid_length");
    }
    body.resize(head.size, 0);
    tokio::select! {
        biased;
        _ = head.revoked.changed() => return Err("unauthorized"),
        result = socket.read_exact(&mut body[n..]) => result.map_err(|_| "disconnected")?,
    };
    Ok((head, body))
}
pub(super) async fn json(socket: &mut TcpStream, status: &str, body: serde_json::Value) {
    let text = body.to_string();
    let _=socket.write_all(format!("HTTP/1.1 {status}\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{text}",text.len()).as_bytes()).await;
}
