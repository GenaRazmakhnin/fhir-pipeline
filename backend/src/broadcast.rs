// Only the local MCP process publishes. The HTTP side is read-only.
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{StatusCode, header},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::get,
};
use serde_json::{Value, json};
use sqlx::{Row, SqlitePool};
use std::time::Duration;

pub fn router(db: SqlitePool) -> Router {
    Router::new()
        .route("/api/projects/{project}/broadcast", get(stream))
        .route("/api/projects/{project}/broadcasts", get(history))
        .route("/api/projects/{project}/broadcasts/{id}", get(trace))
        .with_state(db)
}

async fn history(
    State(db): State<SqlitePool>,
    Path(project): Path<String>,
) -> Result<Json<Value>, StatusCode> {
    let rows=sqlx::query("SELECT id,revision,snapshot,CASE WHEN json_extract(frame,'$.assembly') THEN 'assembled' ELSE state END AS state,updated,json_extract(frame,'$.path') AS path FROM broadcasts WHERE project=? ORDER BY seq DESC LIMIT 60")
 .bind(project).fetch_all(&db).await.map_err(|_|StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(Value::Array(rows.iter().map(|r|json!({
 "id":r.get::<String,_>("id"),"state":r.get::<String,_>("state"),"revision":r.get::<i64,_>("revision"),
 "snapshot":r.get::<i64,_>("snapshot"),"updated":r.get::<i64,_>("updated"),"path":r.get::<String,_>("path")
 })).collect())))
}
async fn trace(
    State(db): State<SqlitePool>,
    Path((project, id)): Path<(String, String)>,
) -> Result<Json<Value>, StatusCode> {
    let data: String = sqlx::query_scalar("SELECT frame FROM broadcasts WHERE project=? AND id=?")
        .bind(project)
        .bind(id)
        .fetch_optional(&db)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .ok_or(StatusCode::NOT_FOUND)?;
    serde_json::from_str(&data)
        .map(Json)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

// Each frame contains every step to date. Late joiners need no event cursor.
async fn stream(State(db): State<SqlitePool>, Path(project): Path<String>) -> Response {
    if project.len() != 32 || !project.bytes().all(|c| c.is_ascii_hexdigit()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let events = futures_util::stream::unfold(
        (db, project, None::<String>),
        |(db, project, previous)| async move {
            loop {
                let row=sqlx::query("SELECT seq, updated, state, frame FROM broadcasts WHERE project=? ORDER BY seq DESC LIMIT 1")
 .bind(&project).fetch_optional(&db).await.ok()?;
                let frame = match row {
                    None => "null".to_string(),
                    Some(r) => {
                        let updated = r.get::<i64, _>("updated");
                        let state = r.get::<String, _>("state");
                        if state == "running" && chrono_ms() - updated > 180_000 {
                            sqlx::query("UPDATE broadcasts SET state='interrupted',frame=json_set(frame,'$.state','interrupted') WHERE seq=? AND state='running' AND updated=?")
 .bind(r.get::<i64,_>("seq")).bind(updated).execute(&db).await.ok()?;
                            continue;
                        }
                        r.get::<String, _>("frame")
                    }
                };
                if previous.as_ref() != Some(&frame) {
                    return Some((
                        Ok::<_, std::convert::Infallible>(Event::default().data(&frame)),
                        (db, project, Some(frame)),
                    ));
                }
                tokio::time::sleep(Duration::from_millis(350)).await;
            }
        },
    );
    (
        [
            (header::CACHE_CONTROL, "no-cache, no-store"),
            (header::HeaderName::from_static("x-accel-buffering"), "no"),
        ],
        Sse::new(events).keep_alive(KeepAlive::default()),
    )
        .into_response()
}
fn chrono_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
