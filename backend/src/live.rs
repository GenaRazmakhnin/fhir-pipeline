//! Ephemeral relay for one explicitly paired browser per MCP client.
//! No documents, FHIRPaths, arbitrary strings or executable commands cross it.
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

type Sessions = Arc<Mutex<Vec<Session>>>;
type Response = Result<Json<Value>, StatusCode>;

struct Session {
    code: Option<String>,
    agent: String,
    tab: Option<String>,
    expires: Instant,
    pending: Option<Pending>,
}
struct Pending {
    id: String,
    request: Option<Value>,
    sender: oneshot::Sender<Value>,
}
fn secret<const N: usize>() -> String {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).expect("OS randomness");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}
fn active(sessions: &Sessions) -> std::sync::MutexGuard<'_, Vec<Session>> {
    let mut guard = sessions.lock().unwrap();
    guard.retain(|s| s.expires > Instant::now());
    guard
}

async fn open(State(s): State<Sessions>, Json(_): Json<Value>) -> Response {
    let mut sessions = active(&s);
    if sessions.len() >= 64 {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let agent = secret::<32>();
    let code = secret::<6>();
    let out = json!({"agent":agent,"code":code});
    sessions.push(Session {
        code: Some(code),
        agent,
        tab: None,
        expires: Instant::now() + Duration::from_secs(300),
        pending: None,
    });
    Ok(Json(out))
}
#[derive(Deserialize)]
struct Pair {
    code: String,
}
async fn pair(State(s): State<Sessions>, Json(body): Json<Pair>) -> Response {
    let mut sessions = active(&s);
    let session = sessions
        .iter_mut()
        .find(|x| x.code.as_ref() == Some(&body.code))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    session.code = None;
    session.tab = Some(secret::<32>());
    session.expires = Instant::now() + Duration::from_secs(3600);
    Ok(Json(json!({"token":session.tab})))
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Unique,
    First,
    Collect,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    rev: u64,
    mode: Mode,
    reverse: bool,
}
#[derive(Deserialize)]
struct Command {
    agent: String,
    preview: Option<Preview>,
}
async fn command(State(s): State<Sessions>, Json(body): Json<Command>) -> Response {
    let receiver = {
        let mut sessions = active(&s);
        let session = sessions
            .iter_mut()
            .find(|x| x.agent == body.agent)
            .ok_or(StatusCode::UNAUTHORIZED)?;
        if session.tab.is_none() {
            return Ok(Json(json!({"error":"pair_tab_first"})));
        }
        if session
            .pending
            .as_ref()
            .is_some_and(|p| !p.sender.is_closed())
        {
            return Ok(Json(json!({"error":"busy"})));
        }
        let (sender, receiver) = oneshot::channel();
        let id = secret::<16>();
        let request = Some(match body.preview {
            Some(args) => json!({"id":id,"op":"preview","args":args}),
            None => json!({"id":id,"op":"inspect","args":{}}),
        });
        session.pending = Some(Pending {
            id,
            request,
            sender,
        });
        receiver
    };
    Ok(Json(
        match tokio::time::timeout(Duration::from_secs(20), receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => json!({"error":"disconnected"}),
            Err(_) => json!({"error":"timeout"}),
        },
    ))
}
#[derive(Deserialize)]
struct Tab {
    token: String,
}
fn tab<'a>(sessions: &'a mut [Session], token: &str) -> Result<&'a mut Session, StatusCode> {
    sessions
        .iter_mut()
        .find(|x| x.tab.as_deref() == Some(token))
        .ok_or(StatusCode::UNAUTHORIZED)
}
async fn poll(State(s): State<Sessions>, Json(body): Json<Tab>) -> Response {
    let mut sessions = active(&s);
    let session = tab(&mut sessions, &body.token)?;
    Ok(Json(
        session
            .pending
            .as_mut()
            .filter(|p| !p.sender.is_closed())
            .and_then(|p| p.request.take())
            .unwrap_or(Value::Null),
    ))
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Counts {
    matched: u64,
    assigned: u64,
    failed: u64,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Summary {
    rev: u64,
    mode: Mode,
    reverse: bool,
    assignments: u64,
    profile_failed: u64,
    conflicts: u64,
    unmatched: u64,
    base_failed: u64,
    specific: u64,
    routes: Vec<Counts>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Failure {
    StaleRevision,
    Busy,
    Unavailable,
    Failed,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    token: String,
    id: String,
    result: Option<Summary>,
    error: Option<Failure>,
}
async fn reply(State(s): State<Sessions>, Json(body): Json<Reply>) -> Response {
    let value = match (body.result, body.error) {
        (Some(data), None) => json!(data),
        (None, Some(error)) => json!({"error":error}),
        _ => return Err(StatusCode::BAD_REQUEST),
    };
    let mut sessions = active(&s);
    let session = tab(&mut sessions, &body.token)?;
    let p = session
        .pending
        .take_if(|x| x.id == body.id && x.request.is_none())
        .ok_or(StatusCode::CONFLICT)?;
    p.sender.send(value).map_err(|_| StatusCode::CONFLICT)?;
    Ok(Json(Value::Null))
}
async fn disconnect(State(s): State<Sessions>, Json(body): Json<Tab>) -> Response {
    active(&s).retain(|x| x.tab.as_ref() != Some(&body.token));
    Ok(Json(Value::Null))
}
pub fn router() -> Router {
    Router::new()
        .route("/api/live/open", post(open))
        .route("/api/live/pair", post(pair))
        .route("/api/live/command", post(command))
        .route("/api/live/poll", post(poll))
        .route("/api/live/reply", post(reply))
        .route("/api/live/disconnect", post(disconnect))
        .layer(DefaultBodyLimit::max(65536))
        .with_state(Sessions::default())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn single_use_pairing_only_delivers_once_and_disconnect_revokes() {
        let state = State(Sessions::default());
        let Json(client) = open(state.clone(), Json(json!({}))).await.unwrap();
        let code = client["code"].as_str().unwrap();
        let pairing = || pair(state.clone(), Json(Pair { code: code.into() }));
        let Json(tab) = pairing().await.unwrap();
        assert_eq!(pairing().await.unwrap_err(), StatusCode::UNAUTHORIZED);
        let token = tab["token"].as_str().unwrap();
        let browser = || {
            Json(Tab {
                token: token.into(),
            })
        };
        let agent = client["agent"].as_str().unwrap();
        let invoke = || {
            command(
                state.clone(),
                Json(Command {
                    agent: agent.into(),
                    preview: Some(Preview {
                        rev: 7,
                        mode: Mode::First,
                        reverse: true,
                    }),
                }),
            )
        };
        let handle = tokio::spawn(invoke());
        tokio::task::yield_now().await;
        let Json(request) = poll(state.clone(), browser()).await.unwrap();
        assert_eq!(request["args"]["rev"], 7);
        assert_eq!(request["op"], "preview");
        assert!(poll(state.clone(), browser()).await.unwrap().0.is_null());
        assert_eq!(invoke().await.unwrap().0["error"], "busy");
        let _ = reply(
            state.clone(),
            Json(Reply {
                token: token.into(),
                id: request["id"].as_str().unwrap().into(),
                result: None,
                error: Some(Failure::StaleRevision),
            }),
        )
        .await
        .unwrap();
        assert_eq!(handle.await.unwrap().unwrap().0["error"], "stale_revision");
        let _ = disconnect(state.clone(), browser()).await.unwrap();
        assert_eq!(
            poll(state.clone(), browser()).await.unwrap_err(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(invoke().await.unwrap_err(), StatusCode::UNAUTHORIZED);
    }
    #[test]
    fn drop_untrusted_fields() {
        assert!(
            serde_json::from_value::<Reply>(json!({
                "token":"t","id":"i","error":"busy","raw":"secret"
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<Preview>(json!({
                "rev":0,"mode":"unique","reverse":false,"expression":"anything"
            }))
            .is_err()
        );
    }
}
