// SPDX-License-Identifier: Apache-2.0
//! OS credential storage primitive exposed by `tano-host`.
//! Feature modules (`assistant`, `mail`, `ssh`, `plugins`, `import`, `plans`) can
//! store secrets via the host keyring without duplicating platform-specific wiring.

use crate::error::{HostError, HostResult};

#[cfg(all(desktop, feature = "credentials"))]
pub fn get_secret(service: &str, account: &str) -> HostResult<Option<String>> {
    let entry = keyring::Entry::new(service, account)
        .map_err(|error| HostError::Message(error.to_string()))?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(HostError::Message(error.to_string())),
    }
}

#[cfg(not(all(desktop, feature = "credentials")))]
pub fn get_secret(_service: &str, _account: &str) -> HostResult<Option<String>> {
    Err(HostError::PlatformUnavailable("当前平台未启用系统凭据存储"))
}

#[cfg(all(desktop, feature = "credentials"))]
pub fn set_secret(service: &str, account: &str, secret: &str) -> HostResult<()> {
    let entry = keyring::Entry::new(service, account)
        .map_err(|error| HostError::Message(error.to_string()))?;
    entry
        .set_password(secret)
        .map_err(|error| HostError::Message(error.to_string()))
}

#[cfg(not(all(desktop, feature = "credentials")))]
pub fn set_secret(_service: &str, _account: &str, _secret: &str) -> HostResult<()> {
    Err(HostError::PlatformUnavailable("当前平台未启用系统凭据存储"))
}

#[cfg(all(desktop, feature = "credentials"))]
pub fn delete_secret(service: &str, account: &str) -> HostResult<()> {
    let entry = keyring::Entry::new(service, account)
        .map_err(|error| HostError::Message(error.to_string()))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(HostError::Message(error.to_string())),
    }
}

#[cfg(not(all(desktop, feature = "credentials")))]
pub fn delete_secret(_service: &str, _account: &str) -> HostResult<()> {
    Err(HostError::PlatformUnavailable("当前平台未启用系统凭据存储"))
}

pub fn credentials_available() -> bool {
    cfg!(all(desktop, feature = "credentials"))
}
