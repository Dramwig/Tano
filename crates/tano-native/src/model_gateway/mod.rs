// SPDX-License-Identifier: Apache-2.0
//! Trusted loopback adapter. Routing policy never contains API keys, filesystem
//! paths, listeners supplied by plugins or arbitrary executable callbacks.
mod access;
mod client_config;
mod http;
mod key_update;
mod management;
// Provider registrations remain empty until each subscription's proxy rights
// and protocol have been independently verified.
#[allow(dead_code)]
mod oauth;
#[cfg(test)]
mod process_tests;
mod protocol;
#[cfg(test)]
mod protocol_tests;
mod server;
pub use management::*;
mod routing;
pub use routing::{GatewayConfig, Protocol, Route, Strategy, Target, Upstream};
#[cfg(test)]
mod tests;
#[cfg(test)]
mod wire_tests;
