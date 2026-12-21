// SPDX-License-Identifier: Apache-2.0
//! Remote SSH operations (CLI, Git, MCP, search, terminal) built on `RemoteTransport`.

#[cfg(feature = "agent-harness")]
pub mod remote_cli;
#[cfg(feature = "git")]
pub mod remote_git;
pub mod remote_mcp;
pub mod remote_search;
pub mod remote_terminal;
