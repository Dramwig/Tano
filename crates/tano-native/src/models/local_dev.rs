// SPDX-License-Identifier: Apache-2.0
//! Only compiled for explicit local seed builds and native Windows tests.
//! Read on demand. Never export credentials to the process environment.
use super::Connection;
const ERROR: &str = "本地开发凭据缺失或配置不匹配";
fn file() -> Result<zeroize::Zeroizing<String>, &'static str> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/bench/local-dev/.env.local");
    let meta = path.symlink_metadata().map_err(|_| ERROR)?;
    if !meta.is_file() || meta.len() > 16384 {
        return Err(ERROR);
    }
    std::fs::read_to_string(path)
        .map(zeroize::Zeroizing::new)
        .map_err(|_| ERROR)
}
fn field<'a>(text: &'a str, name: &str) -> Result<&'a str, &'static str> {
    let mut matches = text
        .lines()
        .filter_map(|line| line.split_once('='))
        .filter(|(k, _)| k.trim() == name);
    let value = matches.next().ok_or(ERROR)?.1;
    if matches.next().is_some()
        || value.is_empty()
        || value.len() > 4096
        || !value.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(ERROR);
    }
    Ok(value)
}
// Only the opted-in Windows gateway regression may access these additional
// bindings. They are deliberately unavailable to the developer seed shell.
#[cfg(all(test, windows, feature = "model-gateway"))]
pub(crate) fn gateway_key(c: &Connection) -> Result<String, &'static str> {
    let text = file()?;
    let (base, key) = match (c.protocol.as_str(), c.model.as_str()) {
        ("openai", "step-5") => ("STEP_BASE_URL", "STEP_API_KEY"),
        ("openai", "gpt-6-sol" | "gpt-6.1-sol")
        | ("responses", "gpt-6.1-sol")
        | ("anthropic", "claude-sonnet-5") => ("DIAKTOROS_BASE_URL", "DIAKTOROS_API_KEY"),
        _ => return Err(ERROR),
    };
    if !c.base_url.starts_with("https://") || field(&text, base)? != c.base_url {
        return Err(ERROR);
    }
    Ok(field(&text, key)?.to_owned())
}
fn model_with_text(c: &Connection, text: &str) -> Result<String, &'static str> {
    let base = c.base_url.trim_end_matches('/');
    match (c.protocol.as_str(), base, c.model.as_str()) {
        (
            "openai",
            "https://api.deepseek.com" | "https://api.deepseek.com/v1",
            "deepseek-flash",
        ) => Ok(field(text, "TANO_DEEPSEEK_KEY")?.to_owned()),
        ("openai", url, "gpt-6.1-sol") if url.starts_with("https://") => {
            let allowed = field(text, "TANO_SUB2API_BASE_URL")?.trim_end_matches('/');
            if allowed == url {
                Ok(field(text, "TANO_SUB2API_KEY")?.to_owned())
            } else {
                Err(ERROR)
            }
        }
        _ => Err(ERROR),
    }
}
pub(crate) fn model(c: &Connection) -> Result<String, &'static str> {
    model_with_text(c, &file()?)
}
#[cfg(all(windows, feature = "readonly-transport"))]
#[allow(dead_code)]
pub(crate) fn credential_pair(
    account_key: &str,
    secret_key: &str,
    expected_user: Option<&str>,
) -> Result<String, &'static str> {
    let text = file()?;
    let account = field(&text, account_key)?;
    match expected_user {
        None => Ok(account.to_owned()),
        Some(u) if u == account => Ok(field(&text, secret_key)?.to_owned()),
        _ => Err(ERROR),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn literal_values_and_unique_keys() {
        assert_eq!(field("# ignore\r\nKEY=val#x=y\r\n", "KEY"), Ok("val#x=y"));
        for s in ["KEY=", "KEY=a\nKEY=b", "OTHER=abc", "KEY=a b"] {
            assert!(field(s, "KEY").is_err())
        }
    }
    #[test]
    fn only_approved_destinations() {
        let env = concat!(
            "TANO_DEEPSEEK_KEY=ds-test\n",
            "TANO_SUB2API_BASE_URL=https://sub2api.example.invalid/v1\n",
            "TANO_SUB2API_KEY=sub-test\n",
        );
        let mut c = Connection {
            protocol: "openai".into(),
            base_url: "https://api.deepseek.com".into(),
            model: "deepseek-flash".into(),
        };
        assert_eq!(model_with_text(&c, env), Ok("ds-test".into()));
        c.base_url.push_str(".example.org");
        assert!(model_with_text(&c, env).is_err());
        c.base_url = "https://sub2api.example.invalid/v1".into();
        assert!(model_with_text(&c, env).is_err());
        c.model = "gpt-6.1-sol".into();
        assert_eq!(model_with_text(&c, env), Ok("sub-test".into()));
        c.base_url = "https://other.example.invalid/v1".into();
        assert!(model_with_text(&c, env).is_err());
        c.base_url = "https://sub2api.example.invalid/v1".into();
        c.protocol = "anthropic".into();
        assert!(model_with_text(&c, env).is_err());
    }
    #[test]
    #[ignore = "Local file presence only. Never sends a request."]
    fn local_file_check() {
        let data = file().expect("local dev file");
        for name in [
            "TANO_DEEPSEEK_KEY",
            "TANO_SUB2API_BASE_URL",
            "TANO_SUB2API_KEY",
            "TANO_IMAP_ACCOUNT",
            "TANO_IMAP_PASSWORD",
        ] {
            assert!(field(&data, name).is_ok(), "{name}")
        }
    }
}
