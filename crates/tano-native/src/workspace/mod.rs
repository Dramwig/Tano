#[cfg(all(desktop, feature = "git"))]
pub(crate) mod git;
pub(crate) mod identity;
pub mod identity_manifest;
pub(crate) mod lock;
pub mod space_store;
pub use identity::registered_identity;
#[cfg(all(desktop, feature = "git"))]
pub(crate) mod sync;
