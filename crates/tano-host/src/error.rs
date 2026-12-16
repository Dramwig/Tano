// SPDX-License-Identifier: Apache-2.0
use std::fmt;

/// Prefix returned when an IPC command belongs to an unlinked optional native module.
/// The frontend `native-bridge` treats this prefix as capability absence rather than a fatal error.
pub const CAPABILITY_ABSENT_PREFIX: &str = "[tano-host:capability-absent]";

/// Structured internal error for `tano-host`.
#[derive(Debug)]
pub enum HostError {
    Io(std::io::Error),
    Json(serde_json::Error),
    InvalidUrl(&'static str),
    PlatformUnavailable(&'static str),
    CapabilityAbsent(String),
    Message(String),
}

pub type HostResult<T> = Result<T, HostError>;

impl HostError {
    pub fn to_client_message(&self) -> String {
        self.to_string()
    }
}

impl fmt::Display for HostError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(error) => write!(f, "{error}"),
            Self::Json(error) => write!(f, "{error}"),
            Self::InvalidUrl(message) | Self::PlatformUnavailable(message) => f.write_str(message),
            Self::CapabilityAbsent(command) => write!(f, "{CAPABILITY_ABSENT_PREFIX} {command}"),
            Self::Message(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for HostError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            Self::Json(error) => Some(error),
            _ => None,
        }
    }
}

impl From<std::io::Error> for HostError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<serde_json::Error> for HostError {
    fn from(error: serde_json::Error) -> Self {
        Self::Json(error)
    }
}

impl From<String> for HostError {
    fn from(message: String) -> Self {
        Self::Message(message)
    }
}

impl From<&str> for HostError {
    fn from(message: &str) -> Self {
        Self::Message(message.to_owned())
    }
}

impl From<HostError> for String {
    fn from(error: HostError) -> Self {
        error.to_client_message()
    }
}
