mod live;
mod agent;
mod destination;
mod sources;
use axum::{Router, routing::get};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let app = Router::new()
        .merge(destination::router())
        .merge(agent::router())
        .merge(live::router())
        .merge(sources::router())
        .route("/api/health", get(|| async { "ok" }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:3000").await?;
    println!("API listening at http://{}", listener.local_addr()?);
    axum::serve(listener, app).await
}
