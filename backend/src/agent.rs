//! Read-only monitor. Only the local agent CLI publishes snapshots.
use axum::{
    Router,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use std::io::ErrorKind;

async fn snapshot() -> Response {
    let file = crate::projects::data_dir()
        .parent()
        .unwrap()
        .join("backend/.agent/live.json");
    match tokio::task::spawn_blocking(move || std::fs::read(file)).await {
        Ok(Ok(body)) => (
            [
                (header::CONTENT_TYPE, "application/json"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            body,
        )
            .into_response(),
        Ok(Err(err)) if err.kind() == ErrorKind::NotFound => (
            [
                (header::CONTENT_TYPE, "application/json"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            "null",
        )
            .into_response(),
        _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

pub fn router() -> Router {
    Router::new().route("/api/agent", get(snapshot))
}
