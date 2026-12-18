mod agent;
mod broadcast;
mod destination;
mod language;
mod live;
mod projects;
mod sources;
use axum::{Router, routing::get};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let (sources, root) = sources::router();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:3000").await?;
    let app = Router::new()
        .merge(destination::router())
        .merge(agent::router())
        .merge(live::router())
        .merge(sources)
        .merge(projects::router(root).await?)
        .route(
            "/api/language/fhirpath",
            axum::routing::post(language::complete),
        )
        .route("/api/health", get(|| async { "ok" }));
    println!("API listening at http://{}", listener.local_addr()?);
    axum::serve(listener, app).await
}
