// SPDX-License-Identifier: Apache-2.0
//! Dormant OAuth connector building blocks. No provider is registered and no
//! gateway IPC can invoke them. A registration needs a provider-specific audit.
mod callback;
use super::routing::{Protocol, Upstream};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Url;

// This registry is code-owned. Neither a config file nor a plugin can assert
// permission to proxy a subscription or choose a credential destination.
const PROVIDERS: &[Provider] = &[];

struct Provider {
    id: &'static str,
    authorization: &'static str,
    token: &'static str,
    api_base: &'static str,
    protocol: Protocol,
    client_id: &'static str,
    scopes: &'static [&'static str],
}

fn https_endpoint(value: &str) -> Result<Url, &'static str> {
    let url = Url::parse(value).map_err(|_| "invalid_endpoint")?;
    if value.len() > 2048
        || url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.as_str() != value
    {
        return Err("invalid_endpoint");
    }
    Ok(url)
}

impl Provider {
    fn validate(&self, upstream: &Upstream) -> Result<(), &'static str> {
        https_endpoint(self.authorization)?;
        https_endpoint(self.token)?;
        https_endpoint(self.api_base)?;
        if self.id != upstream.provider
            || self.api_base != upstream.base_url
            || self.protocol != upstream.protocol
            || self.client_id.is_empty()
            || self.client_id.len() > 256
            || !self.client_id.bytes().all(|b| b.is_ascii_graphic())
            || self.scopes.is_empty()
            || self
                .scopes
                .iter()
                .enumerate()
                .any(|(i, v)| self.scopes[..i].contains(v))
            || self.scopes.len() > 30
            || self.scopes.iter().any(|s| {
                s.is_empty()
                    || s.len() > 128
                    || !s.bytes().all(|b| {
                        b == 0x21 || (0x23..=0x5b).contains(&b) || (0x5d..=0x7e).contains(&b)
                    })
            })
        {
            return Err("provider_mismatch");
        }
        Ok(())
    }
    fn account(&self, upstream: &Upstream) -> Result<String, &'static str> {
        self.validate(upstream)?;
        let binding = format!(
            "{}\n{}\n{}\n{}\n{}\n{}",
            self.id,
            self.authorization,
            self.token,
            self.client_id,
            self.scopes.join(" "),
            upstream.account().map_err(|_| "provider_mismatch")?
        );
        Ok(format!("oauth:{:x}", Sha256::digest(binding.as_bytes())))
    }
}

fn provider(upstream: &Upstream) -> Result<&'static Provider, &'static str> {
    let value = PROVIDERS
        .iter()
        .find(|p| p.id == upstream.provider)
        .ok_or("oauth_unverified")?;
    value.validate(upstream)?;
    Ok(value)
}

fn random_token() -> String {
    URL_SAFE_NO_PAD.encode(
        [
            uuid::Uuid::new_v4().as_bytes().as_slice(),
            uuid::Uuid::new_v4().as_bytes().as_slice(),
        ]
        .concat(),
    )
}

// Store the whole grant as one system-credential entry. It must never be
// persisted in a workspace, application configuration or management status.
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Tokens {
    binding: String,
    access_token: String,
    refresh_token: Option<String>,
    expires_at: u64,
}
fn valid_secret(value: &str) -> bool {
    !value.is_empty() && value.len() <= 4096 && value.bytes().all(|b| b.is_ascii_graphic())
}
impl Tokens {
    fn response(
        provider: &Provider,
        target: &Upstream,
        value: &serde_json::Value,
        now: u64,
        previous: Option<&Self>,
    ) -> Result<Self, &'static str> {
        let binding = provider.account(target)?;
        if previous.is_some_and(|p| p.binding != binding) {
            return Err("authorization_changed");
        }
        // This dormant connector requires explicit proof on initial consent.
        // Only a refresh bound to the same grant may omit unchanged scopes.
        match value.get("scope") {
            None if previous.is_some() => {}
            Some(serde_json::Value::String(s)) if s.len() <= 4096 => {
                let mut granted = s.split(' ').collect::<Vec<_>>();
                let mut requested = provider.scopes.to_vec();
                granted.sort_unstable();
                requested.sort_unstable();
                if granted != requested {
                    return Err("scope_mismatch");
                }
            }
            _ => return Err("scope_mismatch"),
        }
        if !value
            .get("token_type")
            .and_then(|v| v.as_str())
            .is_some_and(|v| v.eq_ignore_ascii_case("bearer"))
        {
            return Err("invalid_token_response");
        }
        let expires = value
            .get("expires_in")
            .and_then(|v| v.as_u64())
            .filter(|v| (1..=365 * 86400).contains(v))
            .ok_or("invalid_token_response")?;
        let access = value
            .get("access_token")
            .and_then(|v| v.as_str())
            .filter(|v| valid_secret(v))
            .ok_or("invalid_token_response")?;
        let refresh = match value.get("refresh_token") {
            Some(value) => Some(
                value
                    .as_str()
                    .filter(|v| valid_secret(v))
                    .ok_or("invalid_token_response")?
                    .to_owned(),
            ),
            None => previous.and_then(|p| p.refresh_token.clone()),
        };
        Ok(Self {
            binding,
            access_token: access.to_owned(),
            refresh_token: refresh,
            expires_at: now.checked_add(expires).ok_or("invalid_token_response")?,
        })
    }
}

// Caller holds the credential lock across read, write and readback. Revocation
// publishes a generation change via this same watch channel. Hold its read
// guard through commit so a concurrent send cannot linearize inside the write.
// Storage callbacks must not try to publish to the generation channel.
// Do not overwrite a replacement from a concurrently reauthorized account.
fn rotate(
    before: &str,
    after: &Tokens,
    read: impl Fn() -> Result<Option<String>, ()>,
    write: impl Fn(&str) -> Result<(), ()>,
    generation: &tokio::sync::watch::Receiver<u64>,
) -> Result<(), &'static str> {
    let prior = serde_json::from_str::<Tokens>(before).map_err(|_| "credential_failure")?;
    if prior.binding != after.binding {
        return Err("authorization_changed");
    }
    let encoded = serde_json::to_string(after).map_err(|_| "credential_failure")?;
    if !matches!(generation.has_changed(), Ok(false))
        || read().map_err(|_| "credential_failure")?.as_deref() != Some(before)
    {
        return Err("authorization_changed");
    }
    let lock = generation.borrow();
    if lock.has_changed() || !matches!(generation.has_changed(), Ok(false)) {
        return Err("authorization_changed");
    }
    write(&encoded).map_err(|_| "credential_failure")?;
    if read().map_err(|_| "credential_failure")?.as_deref() != Some(encoded.as_str()) {
        return Err("credential_failure");
    }
    drop(lock);
    Ok(())
}

// One grant is consumed by its owner once. Neither verifier nor state is
// serializable or exposed through a status payload.
struct Grant {
    state: String,
    verifier: String,
    redirect: String,
}
impl Grant {
    fn new(port: u16) -> Result<Self, &'static str> {
        if port == 0 {
            return Err("invalid_redirect");
        }
        Ok(Self {
            state: random_token(),
            verifier: random_token(),
            redirect: format!("http://127.0.0.1:{port}/tano/model-gateway/oauth/callback"),
        })
    }
    fn authorization_url(&self, provider: &Provider) -> Result<Url, &'static str> {
        let mut url = https_endpoint(provider.authorization)?;
        url.query_pairs_mut().extend_pairs([
            ("response_type", "code"),
            ("client_id", provider.client_id),
            ("redirect_uri", self.redirect.as_str()),
            ("state", self.state.as_str()),
            ("code_challenge_method", "S256"),
            (
                "code_challenge",
                &URL_SAFE_NO_PAD.encode(Sha256::digest(self.verifier.as_bytes())),
            ),
            ("scope", &provider.scopes.join(" ")),
        ]);
        Ok(url)
    }
    fn callback(&self, url: &Url) -> Result<String, &'static str> {
        let redirect = Url::parse(&self.redirect).map_err(|_| "invalid_redirect")?;
        if url.scheme() != redirect.scheme()
            || url.host_str() != redirect.host_str()
            || url.port() != redirect.port()
            || url.path() != redirect.path()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || url.as_str().len() > 8192
        {
            return Err("invalid_callback");
        }
        let (mut state, mut code) = (None, None);
        for (key, value) in url.query_pairs() {
            let slot = match key.as_ref() {
                "state" => &mut state,
                "code" => &mut code,
                _ => return Err("invalid_callback"),
            };
            if slot.replace(value.into_owned()).is_some() {
                return Err("invalid_callback");
            }
        }
        let code = code
            .filter(|v| !v.is_empty() && v.len() <= 4096 && v.bytes().all(|b| b.is_ascii_graphic()))
            .ok_or("invalid_callback")?;
        if state.as_deref() != Some(self.state.as_str()) {
            return Err("invalid_callback");
        }
        Ok(code)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn fixture() -> Provider {
        Provider {
            id: "fixture",
            authorization: "https://auth.invalid/authorize",
            token: "https://auth.invalid/token",
            api_base: "https://example.invalid/v1",
            protocol: Protocol::Chat,
            client_id: "test-client",
            scopes: &["inference"],
        }
    }
    #[test]
    fn unverified_provider_cannot_be_selected_or_relabelled() {
        let mut target = super::super::tests::fixture().connections.remove(0);
        assert!(provider(&target).is_err());
        let p = fixture();
        assert!(p.validate(&target).is_ok());
        let before = p.account(&target).unwrap();
        target.id = "other".into();
        assert_ne!(before, p.account(&target).unwrap());
        target.base_url = "https://evil.invalid/v1".into();
        assert!(p.validate(&target).is_err());
        target.base_url = p.api_base.into();
        target.protocol = Protocol::Messages;
        assert!(p.validate(&target).is_err());
    }
    #[test]
    fn pkce_and_callback_are_bound_to_one_grant_and_exact_loopback() {
        let p = fixture();
        let grant = Grant::new(43210).unwrap();
        let other = Grant::new(43210).unwrap();
        let auth = grant.authorization_url(&p).unwrap();
        let pairs: std::collections::HashMap<_, _> = auth.query_pairs().into_owned().collect();
        assert_eq!(pairs["code_challenge_method"], "S256");
        assert_eq!(
            pairs["code_challenge"],
            URL_SAFE_NO_PAD.encode(Sha256::digest(grant.verifier.as_bytes()))
        );
        assert_ne!(grant.verifier, other.verifier);
        let callback = |query: &str| {
            Url::parse(&format!(
                "http://127.0.0.1:43210/tano/model-gateway/oauth/callback?{query}"
            ))
            .unwrap()
        };
        let state = grant.state.clone();
        assert_eq!(
            grant
                .callback(&callback(&format!("state={state}&code=synthetic")))
                .unwrap(),
            "synthetic"
        );
        assert!(other
            .callback(&callback(&format!("state={state}&code=synthetic")))
            .is_err());
        let grant = Grant::new(43210).unwrap();
        assert!(grant.callback(&callback("state=x&state=x&code=x")).is_err());
        let grant = Grant::new(43210).unwrap();
        assert!(grant.callback(&callback("state=x&code=x&code=y")).is_err());
        let grant = Grant::new(43210).unwrap();
        let state = grant.state.clone();
        assert!(grant
            .callback(
                &Url::parse(&format!(
                    "http://localhost:43210/tano/model-gateway/oauth/callback?state={}&code=x",
                    state
                ))
                .unwrap()
            )
            .is_err());
        let grant = Grant::new(43210).unwrap();
        let state = grant.state.clone();
        assert!(grant
            .callback(&callback(&format!("state={}&code=x&error=denied", state)))
            .is_err());
    }
    #[test]
    fn endpoints_require_canonical_https_without_credential_or_redirect_tricks() {
        for endpoint in [
            "http://auth.invalid/token",
            "https://user@auth.invalid/token",
            "https://auth.invalid/token?next=x",
            "https://auth.invalid/token#x",
        ] {
            assert!(https_endpoint(endpoint).is_err());
        }
    }

    #[test]
    fn refresh_optional_scope_requires_matching_binding() {
        let mut p = fixture();
        p.scopes = &["identity", "inference"];
        let mut target = super::super::tests::fixture().connections.remove(0);
        let mut reply =
            serde_json::json!({"access_token":"example","token_type":"Bearer","expires_in":60});
        assert!(Tokens::response(&p, &target, &reply, 0, None).is_err());
        reply["scope"] = serde_json::json!("inference identity");
        let old = Tokens::response(&p, &target, &reply, 0, None).unwrap();
        reply.as_object_mut().unwrap().remove("scope");
        assert!(Tokens::response(&p, &target, &reply, 1, Some(&old)).is_ok());
        target.id = "other".into();
        assert!(Tokens::response(&p, &target, &reply, 1, Some(&old)).is_err());
        p.scopes = &["inference", "inference"];
        assert!(p.validate(&target).is_err());
        p.scopes = &[];
        assert!(p.validate(&target).is_err());
    }

    #[test]
    fn grant_and_refresh_check_the_actual_scopes() {
        let good = serde_json::json!({"access_token":"example","token_type":"Bearer","expires_in":60,"scope":"inference"});
        let old = Tokens::response(
            &fixture(),
            &super::super::tests::fixture().connections[0],
            &good,
            0,
            None,
        )
        .unwrap();
        for scope in [
            serde_json::json!("identity"),
            serde_json::json!("inference write"),
            serde_json::json!("inference inference"),
            serde_json::Value::Null,
        ] {
            let mut denied = good.clone();
            denied["scope"] = scope;
            assert!(Tokens::response(
                &fixture(),
                &super::super::tests::fixture().connections[0],
                &denied,
                1,
                None
            )
            .is_err());
            assert!(Tokens::response(
                &fixture(),
                &super::super::tests::fixture().connections[0],
                &denied,
                1,
                Some(&old)
            )
            .is_err());
        }
    }

    #[test]
    fn refresh_response_validation_and_atomic_rotation() {
        use std::cell::RefCell;
        let previous = Tokens::response(&fixture(),&super::super::tests::fixture().connections[0],&serde_json::json!({"scope":"inference","access_token":"old","refresh_token":"refresh","token_type":"Bearer","expires_in":60}), 10, None).unwrap();
        let replacement = Tokens::response(
            &fixture(),
            &super::super::tests::fixture().connections[0],
            &serde_json::json!({"access_token":"new","token_type":"bearer","expires_in":120}),
            20,
            Some(&previous),
        )
        .unwrap();
        assert_eq!(replacement.refresh_token.as_deref(), Some("refresh"));
        assert_eq!(replacement.expires_at, 140);
        for value in [
            serde_json::json!({"access_token":"new\r\nheader","token_type":"Bearer","expires_in":60}),
            serde_json::json!({"access_token":"new","token_type":"Basic","expires_in":60}),
            serde_json::json!({"access_token":"new","token_type":"Bearer","expires_in":0}),
            serde_json::json!({"access_token":"new","token_type":"Bearer","expires_in":60,"refresh_token":null}),
        ] {
            assert!(Tokens::response(
                &fixture(),
                &super::super::tests::fixture().connections[0],
                &value,
                0,
                Some(&previous)
            )
            .is_err());
        }
        assert!(Tokens::response(&fixture(),&super::super::tests::fixture().connections[0],
            &serde_json::json!({"scope":"inference","access_token":"x","token_type":"Bearer","expires_in":2}),
            u64::MAX,
            None
        )
        .is_err());
        let old = serde_json::to_string(&previous).unwrap();
        let store = RefCell::new(Some(old.clone()));
        let read = || Ok(store.borrow().clone());
        let write = |v: &str| {
            *store.borrow_mut() = Some(v.into());
            Ok(())
        };
        let (tx, mut generation) = tokio::sync::watch::channel(0);
        let mut other: Tokens = serde_json::from_str(&old).unwrap();
        other.binding.push_str("-changed");
        assert_eq!(
            rotate(&old, &other, read, write, &generation),
            Err("authorization_changed")
        );
        assert_eq!(store.borrow().as_deref(), Some(old.as_str()));
        let revoke = || {
            tx.send(1).unwrap();
            read()
        };
        assert_eq!(
            rotate(&old, &replacement, revoke, write, &generation),
            Err("authorization_changed")
        );
        assert!(rotate(&old, &replacement, read, write, &generation).is_err());
        generation.borrow_and_update();
        assert_eq!(store.borrow().as_deref(), Some(old.as_str()));
        assert!(rotate(&old, &replacement, read, write, &generation).is_ok());
        let newer = store.borrow().clone();
        assert!(rotate(&old, &previous, read, write, &generation).is_err());
        assert_eq!(*store.borrow(), newer);
    }
}
