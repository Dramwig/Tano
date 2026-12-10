#[cfg(desktop)]
pub mod auxiliary;
#[cfg(desktop)]
pub(crate) mod capture;
#[cfg(windows)]
pub(crate) mod drag_wheel;
pub(crate) mod printing;
#[cfg(windows)]
pub(crate) mod tab_drag_preview;
#[cfg(desktop)]
pub mod tray;
#[cfg(desktop)]
pub(crate) mod watchdog;
