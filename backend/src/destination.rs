//! Delivery accepts only operator-configured connection IDs.
use axum::{Json, Router, extract::rejection::JsonRejection, http::StatusCode, routing::get};
use axum::{extract::State, http::HeaderMap};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Url, redirect::Policy};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Row, SqlitePool};
use std::{collections::HashMap, env, sync::Arc, time::Duration};
use tokio::sync::RwLock;
type Sessions = Arc<RwLock<HashMap<String, String>>>;
use std::{
    io::{self, Write},
    path::PathBuf,
};

const SANDBOX: &str = "http://127.0.0.1:18888/fhir";
type Error = (StatusCode, Json<Value>);

#[derive(Clone)]
struct Catalog {
    db: SqlitePool,
    key: PathBuf,
    sessions: Sessions,
}

fn new_id() -> io::Result<String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

pub fn router(db: SqlitePool, dir: PathBuf) -> io::Result<Router> {
    let key = dir.join("settings.key");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(&key) {
        Ok(mut file) => writeln!(file, "{}", new_id()?)?,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e),
    }
    Ok(Router::new()
        .route("/api/destination", get(info).post(send))
        .route("/api/destination/check", axum::routing::post(check))
        .route("/api/destination/configure", axum::routing::post(configure))
        .with_state(Catalog {
            db,
            key,
            sessions: Sessions::default(),
        }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Basic {
    username: String,
    password: String,
}
impl Basic {
    fn authorization(self) -> Result<String, Error> {
        if self.username.trim().is_empty()
            || self.username.contains(':')
            || self.password.is_empty()
            || self
                .username
                .chars()
                .chain(self.password.chars())
                .any(char::is_control)
            || self.username.len() + self.password.len() > 4096
        {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Enter a Basic username without a colon and a non-empty password",
            ));
        }
        Ok(format!(
            "Basic {}",
            STANDARD.encode(format!("{}:{}", self.username, self.password))
        ))
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Change {
    Add {
        name: String,
        url: String,
        auth: String,
        credential: String,
        basic: Option<Basic>,
        writable: bool,
    },
    Unlock {
        id: String,
        basic: Basic,
    },
    Remove {
        id: String,
    },
}

fn db_error(_: sqlx::Error) -> Error {
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Connection catalog unavailable",
    )
}

fn local(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

async fn configure(
    State(c): State<Catalog>,
    headers: HeaderMap,
    payload: Result<Json<Change>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    // A reverse proxy can make LAN clients appear local. Require an independent host key.
    let local_origin = headers
        .get("origin")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| Url::parse(s).ok())
        .is_some_and(|u| local(&u));
    let supplied = headers
        .get("x-settings-key")
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default();
    if !local_origin
        || supplied.len() != 32
        || !std::fs::read_to_string(&c.key).is_ok_and(|key| key.trim() == supplied)
    {
        return Err(error(
            StatusCode::FORBIDDEN,
            "Use localhost and the key from .pipeline-studio/settings.key",
        ));
    }
    let invalid = || {
        error(
            StatusCode::BAD_REQUEST,
            "Check the name, FHIR base URL and credential prefix",
        )
    };
    match payload.map_err(|_| invalid())?.0 {
        Change::Add {
            name,
            url,
            auth,
            credential,
            basic,
            writable,
        } => {
            if basic.is_some() && (auth != "basic" || !credential.is_empty()) {
                return Err(invalid());
            }
            let header = basic.map(Basic::authorization).transpose()?;
            let name = name.trim();
            let url = base(&url).ok_or_else(invalid)?;
            if name.is_empty()
                || name.len() > 80
                || name.chars().any(char::is_control)
                || url.as_str().len() > 2048
                || !matches!(auth.as_str(), "none" | "basic" | "bearer" | "aidbox")
                || (auth == "none" || header.is_some()) != credential.is_empty()
                || credential.len() > 40
                || !credential
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
            {
                return Err(invalid());
            }
            if url.scheme() != "https" && !local(&url) {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Use HTTPS for remote FHIR servers",
                ));
            }
            if auth == "aidbox" && !url.path().ends_with("/fhir") {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Use the Aidbox FHIR base ending in /fhir",
                ));
            }
            // Stable IDs prevent a saved workflow from being redirected to another endpoint.
            let id = format!("fhir-{}", new_id().map_err(|_| invalid())?);
            let result=sqlx::query("INSERT OR IGNORE INTO fhir_connections(id,name,url,auth,credential,writable) VALUES(?,?,?,?,?,?)")
            .bind(&id).bind(name).bind(url.as_str()).bind(auth).bind(credential).bind(writable).execute(&c.db).await.map_err(db_error)?;
            if result.rows_affected() == 0 {
                return Err(error(
                    StatusCode::CONFLICT,
                    "Choose another connection name",
                ));
            }
            if let Some(header) = header {
                c.sessions.write().await.insert(id, header);
            }
        }
        Change::Unlock { id, basic } => {
            let header = basic.authorization()?;
            let mut sessions = c.sessions.write().await;
            if sqlx::query(
                "SELECT 1 FROM fhir_connections WHERE id=? AND auth='basic' AND credential=''",
            )
            .bind(&id)
            .fetch_optional(&c.db)
            .await
            .map_err(db_error)?
            .is_none()
            {
                return Err(error(
                    StatusCode::NOT_FOUND,
                    "Basic session connection not found",
                ));
            }
            sessions.insert(id, header);
        }
        Change::Remove { id } => {
            if sqlx::query("DELETE FROM fhir_connections WHERE id=?")
                .bind(&id)
                .execute(&c.db)
                .await
                .map_err(db_error)?
                .rows_affected()
                == 0
            {
                return Err(error(StatusCode::NOT_FOUND, "Saved connection not found"));
            }
            c.sessions.write().await.remove(&id);
        }
    }
    info(State(c)).await
}
fn error(status: StatusCode, message: &str) -> Error {
    (status, Json(json!({"error":message})))
}

fn destination(id: &str) -> Option<Url> {
    let key = match id {
        "default" => "FHIR_SERVER_URL",
        "aidbox" => "AIDBOX_FHIR_URL",
        _ => return None,
    };
    base(&env::var(key).ok()?)
}

fn base(s: &str) -> Option<Url> {
    let mut url = Url::parse(s).ok()?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.scheme(), "https" | "http")
        || !url.has_host()
    {
        return None;
    }
    url.path_segments_mut().ok()?.pop_if_empty();
    Some(url)
}

async fn info(State(c): State<Catalog>) -> Result<Json<Value>, Error> {
    let url = destination("default");
    let mut connections = ["default", "aidbox"]
        .into_iter()
        .filter_map(|id| {
            let u = destination(id)?;
            let name = if id == "aidbox" {
                "Aidbox"
            } else if u.as_str() == SANDBOX {
                "OctoFHIR sandbox"
            } else {
                "FHIR server"
            };
            Some(json!({"id":id,"url":u.as_str(),"name":name, "writable":id!="aidbox" || env::var("AIDBOX_ALLOW_WRITE").as_deref()==Ok("true")}))
        })
        .collect::<Vec<_>>();
    for row in sqlx::query(
        "SELECT id,name,url,auth,writable,credential FROM fhir_connections ORDER BY name",
    )
    .fetch_all(&c.db)
    .await
    .map_err(db_error)?
    {
        let session = row.get::<String, _>("auth") == "basic"
            && row.get::<String, _>("credential").is_empty();
        let locked = session
            && !c
                .sessions
                .read()
                .await
                .contains_key(row.get::<&str, _>("id"));
        connections.push(json!({
            "session":session, "locked":locked,
            "id":row.get::<String,_>("id"),"name":row.get::<String,_>("name"),
            "url":row.get::<String,_>("url"),"auth":row.get::<String,_>("auth"),
            "writable":row.get::<bool,_>("writable")
        }));
    }
    Ok(Json(
        json!({"configured":!connections.is_empty(),"url":url.as_ref().map(Url::as_str),"connections":connections}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delivery {
    #[serde(default)]
    connection: Option<String>,
    #[serde(default)]
    validate_only: bool,
    confirm: bool,
    resource: Value,
}

fn resource_type(resource: &Value) -> Result<&str, Error> {
    let kind = resource["resourceType"].as_str().unwrap_or_default();
    if !kind.starts_with(|c: char| c.is_ascii_uppercase())
        || !kind.bytes().all(|c| c.is_ascii_alphanumeric())
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Expected a FHIR resource with resourceType",
        ));
    }
    if kind == "Bundle" && matches!(resource["type"].as_str(), Some("transaction" | "batch")) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Only resource creation is supported. Batch and transaction requests are disabled.",
        ));
    }
    Ok(kind)
}

// Only the dedicated local sandbox has a known OAuth endpoint and demo credentials.
async fn sandbox_token(client: &Client, password: &str) -> Result<String, Error> {
    let failed = || error(StatusCode::BAD_GATEWAY, "OctoFHIR sandbox login failed");
    let response = client
        .post("http://127.0.0.1:18888/auth/token")
        .form(&[
            ("grant_type", "password"),
            ("client_id", "octofhir-ui"),
            ("username", "admin"),
            ("password", password),
            ("scope", "user/*.cruds"),
        ])
        .send()
        .await
        .map_err(|_| failed())?
        .error_for_status()
        .map_err(|_| failed())?;
    let token = response.json::<Value>().await.map_err(|_| failed())?;
    token["access_token"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(failed)
}

fn create_request(
    client: Client,
    mut url: Url,
    token: Option<String>,
    kind: &str,
    resource: &Value,
    validate_only: bool,
) -> reqwest::RequestBuilder {
    url.path_segments_mut()
        .expect("HTTP base URL")
        .pop_if_empty()
        .push(kind);
    if validate_only {
        url.path_segments_mut().unwrap().push("$validate");
    }
    let mut request = client
        .post(url)
        .header("Accept", "application/fhir+json")
        .header("Content-Type", "application/fhir+json")
        .header("Prefer", "return=representation")
        .json(&resource);
    if let Some(token) = token {
        request = request.header("Authorization", token);
    }
    request
}

pub fn sandbox_enabled() -> bool {
    destination("default").is_some_and(|url| url.as_str() == SANDBOX)
}

pub async fn sandbox_create(
    db: &SqlitePool,
    mut resource: Value,
) -> Result<(String, reqwest::RequestBuilder), Error> {
    let kind = resource_type(&resource)?.to_owned();
    if !sandbox_enabled() || kind == "Bundle" {
        return Err(error(
            StatusCode::FORBIDDEN,
            "A single resource and the local OctoFHIR sandbox are required.",
        ));
    }
    let (client, url, token) = connect(db, None, "default", true).await?;
    // Create a new resource. Never update an existing record using an input ID.
    resource.as_object_mut().unwrap().remove("id");
    let request = create_request(client, url, token, &kind, &resource, false);
    Ok((kind, request))
}

async fn send(
    State(c): State<Catalog>,
    payload: Result<Json<Delivery>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let Json(Delivery {
        confirm,
        resource,
        connection,
        validate_only,
    }) = payload.map_err(|e| error(e.status(), "Expected JSON containing confirm and resource"))?;
    if !confirm {
        return Err(error(StatusCode::BAD_REQUEST, "Confirm the send action"));
    }
    let kind = resource_type(&resource)?;
    if !validate_only
        && connection.as_deref() == Some("aidbox")
        && env::var("AIDBOX_ALLOW_WRITE").as_deref() != Ok("true")
    {
        return Err(error(
            StatusCode::FORBIDDEN,
            "Aidbox delivery disabled by server administrator",
        ));
    }
    let (client, url, token) = connect(
        &c.db,
        Some(&c.sessions),
        connection.as_deref().unwrap_or("default"),
        !validate_only,
    )
    .await?;
    let request = create_request(client, url, token, kind, &resource, validate_only);
    let response = request.send().await.map_err(|_| {
        error(
            StatusCode::BAD_GATEWAY,
            "FHIR server request failed. Check delivery before retrying.",
        )
    })?;
    let status = response.status().as_u16();
    let result = response.json::<Value>().await.unwrap_or(Value::Null);
    if validate_only {
        if result["resourceType"] != "OperationOutcome" {
            return Err(error(
                StatusCode::BAD_GATEWAY,
                "Expected a validation OperationOutcome",
            ));
        }
        let issues = result["issue"]
            .as_array()
            .ok_or_else(|| error(StatusCode::BAD_GATEWAY, "No validation issues returned"))?;
        let errors = issues
            .iter()
            .filter(|i| matches!(i["severity"].as_str(), Some("error" | "fatal")))
            .count();
        let valid = (200..300).contains(&status)
            && errors == 0
            && result["id"] != "validationfail"
            && !issues.is_empty();
        return Ok(Json(
            json!({"status":status,"valid":valid,"errors":errors,"issues":issues.len()}),
        ));
    }
    if !(200..300).contains(&status) {
        return Err(error(
            StatusCode::BAD_GATEWAY,
            &format!("FHIR server returned HTTP {status}"),
        ));
    }
    Ok(Json(json!({"status":status})))
}
#[derive(Deserialize)]
struct Check {
    connection: String,
}
async fn check(State(catalog): State<Catalog>, Json(c): Json<Check>) -> Result<Json<Value>, Error> {
    let (client, mut url, token) =
        connect(&catalog.db, Some(&catalog.sessions), &c.connection, false).await?;
    url.path_segments_mut()
        .unwrap()
        .pop_if_empty()
        .push("metadata");
    let mut request = client.get(url).header("Accept", "application/fhir+json");
    if let Some(t) = token {
        request = request.header("Authorization", t)
    }
    let failed = || {
        error(
            StatusCode::BAD_GATEWAY,
            "CapabilityStatement unavailable. Check endpoint and credentials.",
        )
    };
    let value = request
        .send()
        .await
        .map_err(|_| failed())?
        .error_for_status()
        .map_err(|_| failed())?
        .json::<Value>()
        .await
        .map_err(|_| failed())?;
    if value["resourceType"] != "CapabilityStatement" {
        return Err(failed());
    }
    Ok(Json(
        json!({"version":value["fhirVersion"].as_str().unwrap_or("unknown"),"types":value.pointer("/rest/0/resource").and_then(Value::as_array).map_or(0,Vec::len)}),
    ))
}
async fn connect(
    db: &SqlitePool,
    sessions: Option<&Sessions>,
    id: &str,
    write: bool,
) -> Result<(Client, Url, Option<String>), Error> {
    let missing = || error(StatusCode::SERVICE_UNAVAILABLE, "Connection not configured");
    let credentials = || {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Check credentials on the API host",
        )
    };
    let (url, auth, prefix) = if let Some(url) = destination(id) {
        (url, id.to_string(), String::new())
    } else {
        let row =
            sqlx::query("SELECT url,auth,credential,writable FROM fhir_connections WHERE id=?")
                .bind(id)
                .fetch_optional(db)
                .await
                .map_err(db_error)?
                .ok_or_else(missing)?;
        if write && !row.get::<bool, _>("writable") {
            return Err(error(
                StatusCode::FORBIDDEN,
                "Delivery disabled for this connection",
            ));
        }
        (
            base(row.get("url")).ok_or_else(missing)?,
            row.get::<String, _>("auth"),
            row.get::<String, _>("credential"),
        )
    };
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(20))
        .no_proxy()
        .build()
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Cannot initialize HTTP client",
            )
        })?;

    let variable = |suffix: &str| {
        env::var(if prefix.is_empty() {
            suffix.to_string()
        } else {
            format!("FHIR_AUTH_{prefix}_{suffix}")
        })
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or_else(credentials)
    };
    if auth == "basic" {
        let header = if prefix.is_empty() {
            sessions
                .ok_or_else(credentials)?
                .read()
                .await
                .get(id)
                .cloned()
                .ok_or_else(|| {
                    error(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "Enter Basic credentials in Settings on the API host",
                    )
                })?
        } else {
            Basic {
                username: variable("USERNAME")?,
                password: variable("PASSWORD")?,
            }
            .authorization()
            .map_err(|_| credentials())?
        };
        return Ok((client, url, Some(header)));
    }
    let mut token = match auth.as_str() {
        "default" => env::var("FHIR_SERVER_TOKEN").ok().filter(|s| !s.is_empty()),
        "aidbox" if id == "aidbox" => env::var("AIDBOX_TOKEN").ok().filter(|s| !s.is_empty()),
        "bearer" => Some(variable("TOKEN")?),
        _ => None,
    };
    if auth == "aidbox" && token.is_none() {
        let failed = || error(StatusCode::BAD_GATEWAY, "Check Aidbox credentials");
        let (client_id, secret) = if id == "aidbox" {
            (
                variable("AIDBOX_CLIENT_ID")?,
                variable("AIDBOX_CLIENT_SECRET")?,
            )
        } else {
            (variable("CLIENT_ID")?, variable("CLIENT_SECRET")?)
        };
        let endpoint = url.join("/auth/token").map_err(|_| failed())?;
        let response = client
            .post(endpoint)
            .form(&[
                ("grant_type", "client_credentials"),
                ("client_id", &client_id),
                ("client_secret", &secret),
            ])
            .send()
            .await
            .map_err(|_| failed())?
            .error_for_status()
            .map_err(|_| failed())?
            .json::<Value>()
            .await
            .map_err(|_| failed())?;
        token = Some(
            response["access_token"]
                .as_str()
                .ok_or_else(failed)?
                .to_owned(),
        );
    } else if id == "default"
        && token.is_none()
        && url.as_str() == SANDBOX
        && let Ok(password) = env::var("FHIR_SANDBOX_PASSWORD")
    {
        token = Some(sandbox_token(&client, &password).await?);
    }
    Ok((client, url, token.map(|t| format!("Bearer {t}"))))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_catalog() -> Catalog {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../migrations/005.sql"))
            .execute(&db)
            .await
            .unwrap();
        Catalog {
            db,
            key: PathBuf::new(),
            sessions: Sessions::default(),
        }
    }

    #[tokio::test]
    async fn operator_only_and_no_implicit_write() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = test_catalog().await;
        let _router = router(c.db.clone(), dir.path().into()).unwrap();
        c.key = dir.path().join("settings.key");
        let key = std::fs::read_to_string(&c.key).unwrap();
        let mut headers = HeaderMap::new();
        let add = |url: &str| {
            Ok(Json(Change::Add {
                name: "Test".into(),
                url: url.into(),
                auth: "aidbox".into(),
                credential: "DEMO".into(),
                basic: None,
                writable: false,
            }))
        };
        let valid = "https://example.org/fhir/";
        headers.insert("origin", "http://localhost:5173".parse().unwrap());
        assert_eq!(
            configure(State(c.clone()), headers.clone(), add(valid))
                .await
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
        headers.insert("x-settings-key", key.trim().parse().unwrap());
        headers.insert("origin", "http://192.168.1.2:5173".parse().unwrap());
        assert_eq!(
            configure(State(c.clone()), headers.clone(), add(valid))
                .await
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
        headers.insert("origin", "http://127.0.0.1:5173".parse().unwrap());
        for bad in [
            "https://user:secret@example.org/fhir",
            "https://example.org/fhir?token=xx",
            "http://example.org/fhir",
            "https://example.org/other",
        ] {
            assert_eq!(
                configure(State(c.clone()), headers.clone(), add(bad))
                    .await
                    .unwrap_err()
                    .0,
                StatusCode::BAD_REQUEST
            );
        }
        let Json(v) = configure(State(c.clone()), headers.clone(), add(valid))
            .await
            .unwrap();
        let target = v["connections"].as_array().unwrap().last().unwrap();
        assert_eq!(target["url"], "https://example.org/fhir");
        assert!(!v.to_string().contains("DEMO"));
        let id = target["id"].as_str().unwrap();
        assert_eq!(
            connect(&c.db, Some(&c.sessions), id, true)
                .await
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
        let _ = configure(
            State(c.clone()),
            headers,
            Ok(Json(Change::Remove { id: id.into() })),
        )
        .await
        .unwrap();
        assert!(connect(&c.db, Some(&c.sessions), id, false).await.is_err());
    }

    #[tokio::test]
    async fn basic_sessions_are_private_and_bound_to_one_connection() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = test_catalog().await;
        let _router = router(c.db.clone(), dir.path().into()).unwrap();
        c.key = dir.path().join("settings.key");
        let key = std::fs::read_to_string(&c.key).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("origin", "http://localhost:5173".parse().unwrap());
        headers.insert("x-settings-key", key.trim().parse().unwrap());
        let basic = || Basic {
            username: "alice".into(),
            password: "hidden".into(),
        };
        let add = |name: &str| {
            Ok(Json(Change::Add {
                name: name.into(),
                url: format!("https://{name}.example.org/fhir"),
                auth: "basic".into(),
                credential: String::new(),
                basic: Some(basic()),
                writable: false,
            }))
        };
        let _ = configure(State(c.clone()), headers.clone(), add("a"))
            .await
            .unwrap();
        let Json(v) = configure(State(c.clone()), headers.clone(), add("b"))
            .await
            .unwrap();
        let expected = "Basic YWxpY2U6aGlkZGVu";
        for secret in ["alice", "hidden", expected] {
            assert!(!v.to_string().contains(secret));
        }
        let targets = v["connections"].as_array().unwrap();
        let a = targets[targets.len() - 2]["id"].as_str().unwrap();
        let b = targets.last().unwrap()["id"].as_str().unwrap();
        assert_eq!(
            connect(&c.db, Some(&c.sessions), a, false)
                .await
                .unwrap()
                .2
                .as_deref(),
            Some(expected)
        );
        assert_eq!(
            connect(&c.db, Some(&c.sessions), a, true)
                .await
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM fhir_connections WHERE credential=''"
            )
            .fetch_one(&c.db)
            .await
            .unwrap(),
            2
        );
        c.sessions.write().await.clear();
        assert!(connect(&c.db, Some(&c.sessions), a, false).await.is_err());
        let Json(v) = configure(
            State(c.clone()),
            headers.clone(),
            Ok(Json(Change::Unlock {
                id: b.into(),
                basic: basic(),
            })),
        )
        .await
        .unwrap();
        assert_eq!(v["connections"][targets.len() - 2]["locked"], true);
        assert_eq!(v["connections"][targets.len() - 1]["locked"], false);
        assert!(connect(&c.db, Some(&c.sessions), a, false).await.is_err());
        assert_eq!(
            connect(&c.db, Some(&c.sessions), b, false)
                .await
                .unwrap()
                .2
                .as_deref(),
            Some(expected)
        );
        let _ = configure(
            State(c.clone()),
            headers,
            Ok(Json(Change::Remove { id: b.into() })),
        )
        .await
        .unwrap();
        assert!(c.sessions.read().await.is_empty());
    }
    #[test]
    fn only_single_resource_creates() {
        assert_eq!(
            resource_type(&json!({"resourceType":"Patient"})).unwrap(),
            "Patient"
        );
        for invalid in ["", "../Patient", "Patient/$everything", "Patient?x=1"] {
            assert!(resource_type(&json!({"resourceType":invalid})).is_err());
        }
        for kind in ["transaction", "batch"] {
            assert!(resource_type(&json!({"resourceType":"Bundle","type":kind})).is_err());
        }
    }

    #[tokio::test]
    async fn refuses_unconfirmed_writes() {
        let result = send(
            State(test_catalog().await),
            Ok(Json(Delivery {
                connection: None,
                validate_only: false,
                confirm: false,
                resource: json!({"resourceType":"Patient"}),
            })),
        )
        .await;
        assert_eq!(result.unwrap_err().0, StatusCode::BAD_REQUEST);
    }
}
