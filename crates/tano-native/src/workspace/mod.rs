#[cfg(all(desktop, feature = "git"))]
pub(crate) mod git;
pub(crate) mod identity;
pub mod identity_manifest;
pub(crate) mod lock;
pub(crate) mod space_store;
#[cfg(all(desktop, feature = "git"))]
pub(crate) mod sync;
