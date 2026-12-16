#[cfg(all(desktop, feature = "git"))]
pub(crate) mod git;
pub(crate) mod identity;
pub mod identity_manifest;
pub(crate) mod lock;
#[cfg(all(desktop, feature = "git"))]
pub(crate) mod sync;
