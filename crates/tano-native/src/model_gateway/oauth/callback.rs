// SPDX-License-Identifier: Apache-2.0
//! Single-use redirect socket owned by the native grant, never by the webview.
use super::{provider, Grant, Provider, Upstream, Url};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
    time::{timeout, timeout_at, Duration, Instant},
};

struct Pending {
    listener: TcpListener,
    grant: Grant,
    deadline: Instant,
    generation: watch::Receiver<u64>,
    account: String,
}

// Never serialize this value. The exchange must use the exact redirect, provider
// binding and verifier from this request and recheck generation before commit.
pub(super) struct Exchange {
    pub(super) code: String,
    pub(super) verifier: String,
    pub(super) redirect: String,
    pub(super) account: String,
    generation: watch::Receiver<u64>,
}

impl Exchange {
    pub(super) fn current(&self, upstream: &Upstream) -> bool {
        matches!(self.generation.has_changed(), Ok(false))
            && provider(upstream)
                .and_then(|p| p.account(upstream))
                .as_ref()
                == Ok(&self.account)
    }
}

pub(super) async fn authorize(
    upstream: &Upstream,
    generation: watch::Receiver<u64>,
    launcher: tokio::sync::oneshot::Sender<Url>,
) -> Result<Exchange, &'static str> {
    Pending::run(upstream, generation, launcher).await
}

impl Pending {
    // No listener can outlive an unpolled browser-launch operation.
    // Only a URL crosses to the trusted launcher. Dropping this future tears
    // down both listener and any partially read socket.
    async fn run(
        upstream: &Upstream,
        generation: watch::Receiver<u64>,
        launcher: tokio::sync::oneshot::Sender<Url>,
    ) -> Result<Exchange, &'static str> {
        let (pending, url) = Self::bind(provider(upstream)?, upstream, generation).await?;
        launcher.send(url).map_err(|_| "callback_cancelled")?;
        pending.wait().await
    }

    async fn bind(
        p: &Provider,
        upstream: &Upstream,
        generation: watch::Receiver<u64>,
    ) -> Result<(Self, Url), &'static str> {
        let account = p.account(upstream)?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| "callback_bind")?;
        let grant = Grant::new(listener.local_addr().map_err(|_| "callback_bind")?.port())?;
        let url = grant.authorization_url(p)?;
        if !matches!(generation.has_changed(), Ok(false)) {
            return Err("authorization_changed");
        }
        Ok((
            Self {
                listener,
                grant,
                account,
                generation,
                deadline: Instant::now() + Duration::from_secs(180),
            },
            url,
        ))
    }

    async fn wait(mut self) -> Result<Exchange, &'static str> {
        if Instant::now() >= self.deadline {
            return Err("callback_timeout");
        }
        let code = tokio::select! {
            biased;
            _ = self.generation.changed() => return Err("authorization_changed"),
            result = timeout_at(self.deadline, receive(&self.listener, &self.grant)) =>
                result.map_err(|_| "callback_timeout")??,
        };
        if !matches!(self.generation.has_changed(), Ok(false)) {
            return Err("authorization_changed");
        }
        if Instant::now() >= self.deadline {
            return Err("callback_timeout");
        }
        Ok(Exchange {
            code,
            verifier: self.grant.verifier,
            redirect: self.grant.redirect,
            account: self.account,
            generation: self.generation,
        })
    }
}

async fn receive(listener: &TcpListener, grant: &Grant) -> Result<String, &'static str> {
    for _ in 0..32 {
        let (mut socket, peer) = listener.accept().await.map_err(|_| "callback_io")?;
        if !peer.ip().is_loopback() {
            continue;
        }
        let Ok(Some(code)) = timeout(Duration::from_secs(2), read(&mut socket, grant)).await else {
            continue;
        };
        // Never echo even the request path. No subresources or redirects.
        let _ = timeout(Duration::from_secs(1), socket.write_all(b"HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: 15\r\n\r\nReturn to Tano.")).await;
        return Ok(code);
    }
    Err("callback_limit")
}

async fn read(socket: &mut TcpStream, grant: &Grant) -> Option<String> {
    let mut buffer = [0u8; 16384];
    let mut n = 0;
    while n < buffer.len() {
        let count = socket.read(&mut buffer[n..]).await.ok()?;
        if count == 0 {
            return None;
        }
        let start = n.saturating_sub(3);
        n += count;
        if buffer[start..n].windows(4).any(|s| s == b"\r\n\r\n") {
            return parse(std::str::from_utf8(&buffer[..n]).ok()?, grant);
        }
    }
    None
}

fn parse(request: &str, grant: &Grant) -> Option<String> {
    let mut lines = request.strip_suffix("\r\n\r\n")?.split("\r\n");
    let target = lines
        .next()?
        .strip_prefix("GET ")?
        .strip_suffix(" HTTP/1.1")?;
    let (path, query) = target.split_once('?')?;
    let redirect = Url::parse(&grant.redirect).ok()?;
    if path != redirect.path() || !query.bytes().all(|b| b.is_ascii_graphic() && b != b'#') {
        return None;
    }
    let mut host = None;
    for line in lines {
        let (key, value) = line.split_once(':')?;
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || !value.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
        {
            return None;
        }
        match key.to_ascii_lowercase().as_str() {
            "host" if host.is_none() => host = Some(value.trim()),
            "host" | "transfer-encoding" | "content-length" | "expect" | "upgrade" => return None,
            _ => {}
        }
    }
    if host? != format!("127.0.0.1:{}", redirect.port()?) {
        return None;
    }
    grant
        .callback(&Url::parse(&format!("{}?{}", grant.redirect, query)).ok()?)
        .ok()
}

#[cfg(test)]
mod tests;
