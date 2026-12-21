// SPDX-License-Identifier: Apache-2.0
use super::{access::Access, http, management::SERVICE, routing::*};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tokio::{
    io::AsyncWriteExt,
    net::{TcpListener, TcpStream},
    sync::watch,
    task::JoinSet,
    time::timeout,
};

#[derive(Clone, Default)]
struct Transport {
    #[cfg(test)]
    fixture: Option<std::net::SocketAddr>,
    #[cfg(all(test, windows))]
    live: Option<Arc<std::sync::atomic::AtomicU8>>,
    #[cfg(all(test, windows))]
    client_dropped: Option<std::sync::mpsc::Sender<()>>,
}

impl Transport {
    async fn send(
        &self,
        target: &Upstream,
        input: &Value,
    ) -> Result<reqwest::Response, &'static str> {
        #[cfg(test)]
        if let Some(addr) = self.fixture {
            assert!(addr.ip().is_loopback());
            let path = match target.protocol {
                Protocol::Chat => "chat/completions",
                Protocol::Responses => "responses",
                Protocol::Messages => "messages",
            };
            return reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .build()
                .unwrap()
                .post(format!("http://{addr}/{}/{path}", target.id))
                .json(input)
                .send()
                .await
                .map_err(|_| "ambiguous_upstream");
        }
        #[cfg(all(test, windows))]
        if let Some(count) = &self.live {
            use std::sync::atomic::Ordering;
            if std::env::var("TANO_GATEWAY_LIVE").as_deref() == Ok("dual-public") {
                return super::process_tests::dual::send(count, target, input).await;
            }
            let n = count
                .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| {
                    (v < 2).then(|| v + 1)
                })
                .map_err(|_| "denied")?;
            if n>=2 || input["max_tokens"]!=512 || input.to_string().len()>8192
                || input["messages"][0]["content"]!="Call get_challenge exactly once. Reply only with the value returned by the tool."
                || input["messages"].as_array().map(Vec::len)!=Some(1+2*n as usize)
                || (n==0 && input["tools"][0]["function"]["name"]!="get_challenge")
                || (n==1 && !input["messages"][2]["content"].as_str().is_some_and(|s|uuid::Uuid::parse_str(s).is_ok()))
                || std::env::var("TANO_GATEWAY_LIVE").as_deref()!=Ok("two-public-requests")
                {return Err("denied")}
            if target.protocol != Protocol::Chat
                || (target.model == "deepseek-flash"
                    && std::env::var("TANO_DEEPSEEK_PROBE").as_deref() != Ok("two-public-requests"))
            {
                return Err("denied");
            }
            let key = crate::models::local_dev::model(&target.connection())
                .map_err(|_| "unauthorized")?;
            let response = target
                .connection()
                .send_bound(input.to_string(), key, true)
                .await
                .map_err(|_| "ambiguous_upstream")?;
            println!(
                "GATEWAY_UPSTREAM attempt={} http={}",
                n + 1,
                response.status().as_u16()
            );
            return Ok(response);
        }
        let account = target.account().map_err(|_| "unavailable")?;
        let key = tokio::task::spawn_blocking(move || {
            let _guard = super::key_update::KEYRING
                .read()
                .map_err(|_| "unavailable")?;
            crate::credentials::get_secret(SERVICE, &account).map_err(|_| "unavailable")
        })
        .await
        .map_err(|_| "unavailable")?
        .map_err(|_| "unavailable")?
        .ok_or("unauthorized")?;
        target
            .connection()
            .send_bound(input.to_string(), key, true)
            .await
            .map_err(|_| "ambiguous_upstream")
    }
}

pub(super) struct Listener {
    stop: watch::Sender<bool>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.send_replace(true);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl Listener {
    pub fn is_live(&self) -> bool {
        self.worker
            .as_ref()
            .is_some_and(|thread| !thread.is_finished())
    }
    pub fn start(cfg: Arc<GatewayConfig>, access: Arc<Mutex<Access>>) -> Result<Self, String> {
        Self::start_with(cfg, access, Transport::default())
    }
    #[cfg(test)]
    pub fn fixture(
        cfg: Arc<GatewayConfig>,
        access: Arc<Mutex<Access>>,
        addr: std::net::SocketAddr,
    ) -> Result<Self, String> {
        Self::start_with(
            cfg,
            access,
            Transport {
                fixture: Some(addr),
                ..Transport::default()
            },
        )
    }
    #[cfg(all(test, windows))]
    pub fn opted_in_probe(
        cfg: Arc<GatewayConfig>,
        dropped: std::sync::mpsc::Sender<()>,
        access: Arc<Mutex<Access>>,
    ) -> Result<Self, String> {
        Self::start_with(
            cfg,
            access,
            Transport {
                fixture: None,
                live: Some(Arc::default()),
                client_dropped: Some(dropped),
            },
        )
    }
    fn start_with(
        cfg: Arc<GatewayConfig>,
        access: Arc<Mutex<Access>>,
        transport: Transport,
    ) -> Result<Self, String> {
        cfg.validate()?;
        let socket = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, cfg.port))
            .map_err(|_| "端口不可用或已被占用")?;
        socket.set_nonblocking(true).map_err(|_| "监听初始化失败")?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "服务初始化失败")?;
        let (stop, mut stopped) = watch::channel(false);
        let (started, ready) = std::sync::mpsc::channel();
        let worker = thread::Builder::new()
            .name("tano-model-gateway".into())
            .spawn(move || {
                runtime.block_on(async move {
                    let Ok(listener) = TcpListener::from_std(socket) else { return };
                    let _ = started.send(());
                    let mut requests = JoinSet::new();
                    loop {
                        tokio::select! {
                            biased;
                            _ = stopped.changed() => break,
                            _ = requests.join_next(), if !requests.is_empty() => {},
                            result = listener.accept() => {
                                let Ok((mut socket, _)) = result else { break };
                                if requests.len() >= 16 { continue; }
                                let cfg = cfg.clone();
                                let access = access.clone();
                                let transport = transport.clone();
                                let shutdown = stopped.clone();
                                requests.spawn(async move {
                                    let request = serve(&mut socket, &cfg, &access, &transport, shutdown);
                                    let _ = timeout(Duration::from_secs(181), request).await;
                                });
                            }
                        }
                    }
                    drop(listener);
                    // Drop upstream futures and give writable clients a terminal
                    // error. One shared deadline bounds shutdown for all sockets.
                    let _ = timeout(Duration::from_millis(500), async {
                        while requests.join_next().await.is_some() {}
                    }).await;
                });
                runtime.shutdown_background();
            })
            .map_err(|_| "服务线程启动失败")?;
        ready.recv().map_err(|_| "端口未就绪")?;
        Ok(Self {
            stop,
            worker: Some(worker),
        })
    }
}

async fn serve(
    socket: &mut TcpStream,
    cfg: &GatewayConfig,
    access: &Mutex<Access>,
    transport: &Transport,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut wrote = false;
    let mut can_signal_error = false;
    let exchange = async {
        let (head, body) = timeout(Duration::from_secs(8), http::read(socket, cfg.port, access))
            .await
            .map_err(|_| "timeout")??;
        if head.protocol.is_none() {
            let data: Vec<Value> = {
                let a = access.lock().map_err(|_| "unavailable")?;
                head.revoked.has_changed().map_err(|_| "unauthorized")?;
                a.clients
                    .get(&head.client)
                    .ok_or("unauthorized")?
                    .1
                    .alias_list
                    .iter()
                    .filter(|alias| {
                        let client = &a.clients[&head.client].1;
                        cfg.minimum_reservation(alias)
                            .is_ok_and(|n| client.remaining >= n)
                            && [Protocol::Chat, Protocol::Responses, Protocol::Messages]
                                .into_iter()
                                .any(|protocol| {
                                    a.router.available(
                                        cfg,
                                        alias,
                                        protocol,
                                        head.local || client.local_only,
                                    )
                                })
                    })
                    .map(|alias| json!({"id":alias,"object":"model","created":0,"owned_by":"tano"}))
                    .collect()
            };
            wrote = true;
            http::json(socket, "200 OK", json!({"object":"list","data":data})).await;
            return Ok(());
        }
        let mut revoked = head.revoked.clone();
        let (mut reader, mut writer) = socket.split();
        use tokio::io::AsyncReadExt;
        let mut byte = [0u8; 1];
        tokio::select! {
            biased;
            _=revoked.changed()=>Err(if wrote {"interrupted"} else {"unauthorized"}),
            _=reader.read(&mut byte)=>Err("disconnected"),
            result=chat(cfg,access,head,body,&mut writer,&mut wrote,&mut can_signal_error,transport)=>result,
        }
    };
    let result = tokio::select! {
        biased;
        _ = shutdown.changed() => Err("interrupted"),
        _ = tokio::time::sleep(Duration::from_secs(180)) => Err("interrupted"),
        result = exchange => result,
    };
    if let Err(code) = result {
        #[cfg(all(test, windows))]
        if wrote && code == "disconnected" {
            if let Some(tx) = &transport.client_dropped {
                let _ = tx.send(());
            }
        }
        if can_signal_error && code == "interrupted" {
            // Only the streaming path can report interruption after headers.
            // Truncated bodies and malformed frames must not look like EOF.
            let _ = socket
                .write_all(b"\n\nevent: error\ndata: {\"error\":{\"code\":\"interrupted\"}}\n\n")
                .await;
            return;
        }
        if wrote || code == "disconnected" {
            return;
        }
        let status = match code {
            "unauthorized" => "401 Unauthorized",
            "alias_denied" | "denied" => "403 Forbidden",
            "budget_exhausted" => "429 Too Many Requests",
            "unsupported_path" => "404 Not Found",
            "no_eligible_upstream" | "upstream_refused" | "unavailable" => {
                "503 Service Unavailable"
            }
            "ambiguous_upstream" | "interrupted" => "502 Bad Gateway",
            _ => "400 Bad Request",
        };
        http::json(
            socket,
            status,
            json!({"error":{"message":code,"type":"gateway_error","code":code}}),
        )
        .await;
    }
}

async fn write_events(
    writer: &mut (impl tokio::io::AsyncWrite + Unpin),
    data: &[u8],
    terminal: bool,
    can_signal_error: &mut bool,
) -> Result<(), &'static str> {
    // A cancelled write_all can leave a terminal line awaiting only the
    // blank delimiter. Appending an error would complete that success event.
    if terminal {
        *can_signal_error = false;
    }
    writer.write_all(data).await.map_err(|_| "disconnected")
}

async fn chat(
    cfg: &GatewayConfig,
    access: &Mutex<Access>,
    head: http::Head,
    body: Vec<u8>,
    writer: &mut tokio::net::tcp::WriteHalf<'_>,
    wrote: &mut bool,
    can_signal_error: &mut bool,
    transport: &Transport,
) -> Result<(), &'static str> {
    let protocol = head.protocol.ok_or("invalid_input")?;
    let (mut input, alias, reservation, tools, tool_ran) =
        super::protocol::inspect(&body, protocol)?;
    let reservation = cfg.reservation(&alias, reservation)?;
    let stream = input["stream"] == true;
    for attempt in 0..2 {
        let (target, mut revoked) = {
            let mut a = access.lock().map_err(|_| "unavailable")?;
            head.revoked.has_changed().map_err(|_| "unauthorized")?;
            let target = a.reserve(
                cfg,
                &head.client,
                Request {
                    protocol,
                    client: "",
                    alias: &alias,
                    session: head.session.as_deref(),
                    local_only: head.local,
                    tools,
                    reservation,
                    portable: !tool_ran,
                },
            )?;
            let revoked = a.upstream_signal(&target.id);
            (target, revoked)
        };
        let exchange = async {
            input["model"] = json!(target.model);
            let mut response = transport.send(&target, &input).await?;
            let code = response.status().as_u16();
            if code != 200 {
                let delay = response.headers().get("retry-after").map(|h| {
                    // An unrecognized hint must never resume before the provider's hold.
                    h.to_str()
                        .ok()
                        .and_then(retry_after)
                        .unwrap_or(Duration::MAX)
                });
                let reason = match code {
                    401 => Failure::Unauthorized,
                    429 => {
                        // Honour the pause even if the body stalls or is truncated.
                        access.lock().map_err(|_| "unavailable")?.router.fail(
                            &target.id,
                            Failure::RateLimited(delay.unwrap_or(Duration::from_secs(60))),
                            Instant::now(),
                        );
                        let mut bytes = vec![];
                        while let Some(chunk) =
                            response.chunk().await.map_err(|_| "ambiguous_upstream")?
                        {
                            if bytes.len() + chunk.len() > 16384 {
                                return Err("ambiguous_upstream");
                            }
                            bytes.extend_from_slice(&chunk);
                        }
                        let value: Value = serde_json::from_slice(&bytes).unwrap_or_default();
                        if value["error"]["code"] == "insufficient_quota"
                            || value["error"]["type"] == "insufficient_quota"
                        {
                            Failure::Exhausted(delay)
                        } else {
                            Failure::RateLimited(delay.unwrap_or(Duration::from_secs(60)))
                        }
                    }
                    _ => Failure::Ambiguous,
                };
                access.lock().map_err(|_| "unavailable")?.router.fail(
                    &target.id,
                    reason,
                    Instant::now(),
                );
                if reason.retry(attempt, *wrote, tool_ran, !tool_ran) {
                    return Ok(false);
                }
                return Err(if reason == Failure::Ambiguous {
                    "ambiguous_upstream"
                } else {
                    "upstream_refused"
                });
            }
            let mime = if stream {
                "text/event-stream"
            } else {
                "application/json"
            };
            if !response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.split(';').next() == Some(mime))
            {
                return Err("ambiguous_upstream");
            }
            let mut bytes = 0;
            let mut tail = Vec::new();
            let mut parser = super::protocol::Stream::default();
            while let Some(chunk) = response.chunk().await.map_err(|_| "interrupted")? {
                bytes += chunk.len();
                if bytes > 8 * 1024 * 1024 {
                    return Err("interrupted");
                }
                if stream {
                    if !*wrote {
                        *wrote = true;
                        writer.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").await.map_err(|_|"disconnected")?;
                    }
                    *can_signal_error = true;
                    let data = parser.push(&chunk, protocol, &alias)?;
                    write_events(writer, &data, parser.finished, can_signal_error).await?;
                    // Settle on the protocol terminal event. The HTTP peer may
                    // keep the connection open after the inference has ended.
                    if parser.finished {
                        break;
                    }
                } else {
                    tail.extend_from_slice(&chunk);
                }
            }
            if stream {
                if !parser.finished {
                    return Err("interrupted");
                }
            } else {
                let mut output: Value = serde_json::from_slice(&tail).map_err(|_| "interrupted")?;
                if !super::protocol::complete(&output, protocol) {
                    return Err("interrupted");
                }
                parser.usage.observe(&output, protocol);
                #[cfg(all(test, windows))]
                if transport.live.is_some() && protocol == Protocol::Chat {
                    let usage = &output["usage"];
                    println!(
                        "GATEWAY_METER input={:?} output={:?} cached={:?} reasoning={:?}",
                        usage["prompt_tokens"].as_u64(),
                        usage["completion_tokens"].as_u64(),
                        usage["prompt_tokens_details"]["cached_tokens"].as_u64(),
                        usage["completion_tokens_details"]["reasoning_tokens"].as_u64()
                    );
                }
                output["model"] = json!(alias);
                *wrote = true;
                writer.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{output}").as_bytes()).await.map_err(|_|"disconnected")?;
            }
            if let Some(total) = parser.usage.total() {
                let mut a = access.lock().map_err(|_| "unavailable")?;
                a.settle(&target.id, &head.client, reservation, total)?;
            }
            Ok(true)
        };
        let finished = tokio::select! {
            biased;
            _=revoked.changed()=>return Err(if *wrote {"interrupted"} else {"upstream_refused"}),
            result=exchange=>result?,
        };
        if finished {
            return Ok(());
        }
    }
    Err("no_eligible_upstream")
}

fn retry_after(header: &str) -> Option<Duration> {
    if let Ok(seconds) = header.parse() {
        return Some(Duration::from_secs(seconds));
    }
    // RFC 9110 IMF-fixdate, always GMT. Round up to avoid early retry.
    let mut parts = header.split_ascii_whitespace();
    parts.next()?.strip_suffix(',')?;
    let day = parts.next()?.parse().ok()?;
    let name = parts.next()?;
    let number = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    .iter()
    .position(|m| *m == name)?
        + 1;
    let month = time::Month::try_from(number as u8).ok()?;
    let year = parts.next()?.parse().ok()?;
    let mut clock = parts.next()?.split(':');
    if parts.next()? != "GMT" || parts.next().is_some() {
        return None;
    }
    let mut field = || clock.next()?.parse::<u8>().ok();
    let date = time::Date::from_calendar_date(year, month, day)
        .ok()?
        .with_hms(field()?, field()?, field()?)
        .ok()?
        .assume_utc();
    if clock.next().is_some() {
        return None;
    }
    let remaining = date.unix_timestamp() - time::OffsetDateTime::now_utc().unix_timestamp();
    Some(Duration::from_secs(remaining.max(1) as u64))
}

#[tokio::test]
async fn cancelled_terminal_write_cannot_be_completed_by_an_error_notice() {
    use tokio::io::{duplex, AsyncReadExt};
    let frame = b"data: [DONE]\n\n";
    let (mut writer, mut reader) = duplex(frame.len() - 1);
    let mut can_signal_error = true;
    let mut partial = vec![0; frame.len() - 1];
    tokio::select! {
        biased;
        result=write_events(&mut writer,frame,true,&mut can_signal_error)=>panic!("short write should block: {result:?}"),
        result=reader.read_exact(&mut partial)=>{result.unwrap();},
    }
    assert_eq!(partial, b"data: [DONE]\n");
    assert!(!can_signal_error);
    drop(writer);
    assert_eq!(reader.read(&mut [0]).await.unwrap(), 0);
}
