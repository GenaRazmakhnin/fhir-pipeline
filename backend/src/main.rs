mod agent;
mod broadcast;
mod destination;
mod language;
mod live;
mod mcp;
mod native;
mod projects;
mod sources;
use axum::{Router, routing::get};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    #[cfg(unix)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("mcp")) {
        return mcp::stdio().await;
    }
    let (sources, root) = sources::router();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:3000").await?;
    let (projects, studio) = projects::router(root).await?;
    let app = Router::new()
        .merge(mcp::http(studio.clone())?)
        .merge(agent::router())
        .merge(live::router())
        .merge(sources)
        .merge(projects)
        .route(
            "/api/language/fhirpath",
            axum::routing::post(language::complete),
        )
        .route("/api/health", get(|| async { "ok" }));
    #[cfg(unix)]
    mcp::listen(studio)?;
    println!("API listening at http://{}", listener.local_addr()?);
    axum::serve(listener, app).await
}
