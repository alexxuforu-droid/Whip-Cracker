// Central error type (no-slop §6): commands return Result<T, AppError>,
// serialized as { kind, message } so the pill frontend can branch on shape.
use serde::Serialize;

#[derive(Debug, thiserror::Error, Serialize)]
#[serde(tag = "kind", content = "message")]
pub enum AppError {
    #[error("overlay window not found")]
    OverlayNotFound,
    #[error("window handle unavailable: {0}")]
    WindowHandle(String),
}
