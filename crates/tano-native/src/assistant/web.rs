use serde::{Deserialize, Serialize};
use std::{net::IpAddr, time::Duration};

const WEB_FETCH_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
const DEFAULT_MAX_CHARS: usize = 24_000;
const HARD_MAX_CHARS: usize = 48_000;
const MAX_REDIRECTS: usize = 3;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchResult {
    pub url: String,
    pub status: u16,
    pub content_type: String,
    pub content: String,
    pub truncated: bool,
}

fn is_blocked_ip(ip: IpAddr, allow_localhost: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_loopback() {
                return !allow_localhost;
            }
            let octets = v4.octets();
            v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_multicast()
                || (octets[0] == 100 && (octets[1] & 0b1100_0000) == 64) // CGNAT 100.64.0.0/10
                || octets[0] == 0
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return !allow_localhost;
            }
            let segments = v6.segments();
            v6.is_unspecified()
                || v6.is_multicast()
                || (segments[0] & 0xfe00) == 0xfc00 // Unique local fc00::/7
                || (segments[0] & 0xffc0) == 0xfe80 // Link-local fe80::/10
        }
    }
}

async fn validate_url_ssrf(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| "网址格式无效")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("网址不能包含内嵌凭据".into());
    }
    let host = url.host_str().ok_or("网址缺少主机名")?;
    let is_explicit_localhost = matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1");
    match url.scheme() {
        "https" => {}
        "http" if is_explicit_localhost => {}
        _ => return Err("仅支持 HTTPS 网址（或本机 localhost 调试地址）".into()),
    }

    let port = url.port_or_known_default().unwrap_or(443);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| "无法解析目标域名")?;
    let mut saw_any = false;
    for addr in addrs {
        saw_any = true;
        if is_blocked_ip(addr.ip(), is_explicit_localhost) {
            return Err("安全策略拦截：禁止抓取内网、保留或云元数据地址".into());
        }
    }
    if !saw_any {
        return Err("无法解析目标主机的 IP 地址".into());
    }
    Ok(url)
}

fn strip_tag_block(input: &str, tag: &str) -> String {
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;
    while pos < input.len() {
        if let Some(rel_start) = lower[pos..].find(&open) {
            let start = pos + rel_start;
            out.push_str(&input[pos..start]);
            if let Some(rel_end) = lower[start..].find(&close) {
                pos = start + rel_end + close.len();
            } else {
                break;
            }
        } else {
            out.push_str(&input[pos..]);
            break;
        }
    }
    out
}

pub(crate) fn html_to_clean_text(html: &str) -> String {
    let mut cleaned = html.to_owned();
    for tag in ["script", "style", "noscript", "svg", "iframe"] {
        cleaned = strip_tag_block(&cleaned, tag);
    }
    let mut out = String::with_capacity(cleaned.len().min(65536));
    let mut in_tag = false;
    let mut tag_buf = String::new();
    for ch in cleaned.chars() {
        if ch == '<' {
            in_tag = true;
            tag_buf.clear();
            continue;
        }
        if ch == '>' && in_tag {
            in_tag = false;
            let tag = tag_buf
                .trim()
                .trim_start_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            if matches!(
                tag.as_str(),
                "p" | "div"
                    | "br"
                    | "li"
                    | "h1"
                    | "h2"
                    | "h3"
                    | "h4"
                    | "h5"
                    | "h6"
                    | "tr"
                    | "pre"
                    | "section"
                    | "article"
            ) && !out.ends_with('\n')
            {
                out.push('\n');
            }
            continue;
        }
        if in_tag {
            if tag_buf.len() < 32 {
                tag_buf.push(ch);
            }
        } else {
            out.push(ch);
        }
    }

    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");

    let mut lines = Vec::new();
    let mut prev_empty = false;
    for line in decoded.lines() {
        let compact = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if compact.is_empty() {
            if !prev_empty && !lines.is_empty() {
                lines.push(String::new());
                prev_empty = true;
            }
        } else {
            lines.push(compact);
            prev_empty = false;
        }
    }
    lines.join("\n").trim().to_owned()
}

pub(crate) async fn web_fetch_impl(
    raw_url: &str,
    max_chars: Option<usize>,
) -> Result<WebFetchResult, String> {
    let limit = max_chars
        .unwrap_or(DEFAULT_MAX_CHARS)
        .clamp(1_000, HARD_MAX_CHARS);
    let client = reqwest::Client::builder()
        .timeout(WEB_FETCH_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Tano-Assistant/1.0")
        .build()
        .map_err(|e| format!("无法初始化网络客户端：{e}"))?;

    let mut current_url = validate_url_ssrf(raw_url).await?;
    let mut resp = None;
    for _ in 0..=MAX_REDIRECTS {
        let r = client
            .get(current_url.clone())
            .header(
                "Accept",
                "text/markdown, text/plain, text/html, application/json;q=0.9",
            )
            .send()
            .await
            .map_err(|e| format!("请求网页失败：{e}"))?;
        if r.status().is_redirection() {
            if let Some(loc) = r
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            {
                let next = current_url.join(loc).map_err(|_| "重定向地址无效")?;
                current_url = validate_url_ssrf(next.as_str()).await?;
                continue;
            }
        }
        resp = Some(r);
        break;
    }
    let mut response = resp.ok_or("重定向次数过多")?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/plain")
        .to_owned();

    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("读取响应内容失败：{e}"))?
    {
        if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
            let take = MAX_RESPONSE_BYTES.saturating_sub(bytes.len());
            bytes.extend_from_slice(&chunk[..take]);
            break;
        }
        bytes.extend_from_slice(&chunk);
    }

    let raw_text = String::from_utf8_lossy(&bytes);
    let processed = if content_type.to_ascii_lowercase().contains("html") {
        html_to_clean_text(&raw_text)
    } else {
        raw_text.into_owned()
    };

    let char_count = processed.chars().count();
    let (content, truncated) = if char_count > limit {
        let head: String = processed.chars().take(limit).collect();
        (
            format!("{head}\n\n[网页正文超过 {limit} 字符，已截断]"),
            true,
        )
    } else {
        (processed, false)
    };

    Ok(WebFetchResult {
        url: current_url.to_string(),
        status,
        content_type,
        content,
        truncated,
    })
}

#[tauri::command]
pub async fn assistant_web_fetch(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    url: String,
    max_chars: Option<usize>,
) -> Result<WebFetchResult, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_web_fetch");
    crate::activation::while_active(&check, async { web_fetch_impl(&url, max_chars).await }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn blocks_private_and_metadata_ips() {
        assert!(is_blocked_ip(
            IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254)),
            false
        ));
        assert!(is_blocked_ip(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1)), false));
        assert!(is_blocked_ip(
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 1)),
            false
        ));
        assert!(is_blocked_ip(
            IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)),
            false
        ));
        assert!(!is_blocked_ip(
            IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)),
            true
        ));
        assert!(!is_blocked_ip(
            IpAddr::V4(Ipv4Addr::new(93, 184, 216, 34)),
            false
        ));
        assert!(is_blocked_ip(
            IpAddr::V6(Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 1)),
            false
        ));
    }

    #[test]
    fn strips_scripts_styles_and_extracts_clean_text() {
        let html = "<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Title</h1><p>Hello &amp; world</p></body></html>";
        let text = html_to_clean_text(html);
        assert!(!text.contains("alert"));
        assert!(!text.contains("color:red"));
        assert!(text.contains("Title"));
        assert!(text.contains("Hello & world"));
    }
}
