//! Explicit FHIR creates against a single operator-configured destination.
use axum::{Json, Router, extract::rejection::JsonRejection, http::StatusCode, routing::get};
use reqwest::{Client, Url, redirect::Policy};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, time::Duration};

const SANDBOX: &str = "http://127.0.0.1:18888/fhir";
type Error = (StatusCode, Json<Value>);

pub fn router() -> Router {
    Router::new().route("/api/destination", get(info).post(send))
}

fn error(status: StatusCode, message: &str) -> Error {
    (status, Json(json!({"error":message})))
}

fn destination() -> Option<Url> {
    let mut url = Url::parse(&env::var("FHIR_SERVER_URL").ok()?).ok()?;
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

async fn info() -> Json<Value> {
    let url = destination();
    Json(json!({"configured":url.is_some(),"url":url.as_ref().map(Url::as_str)}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delivery {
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

async fn send(payload: Result<Json<Delivery>, JsonRejection>) -> Result<Json<Value>, Error> {
    let Json(Delivery { confirm, resource }) =
        payload.map_err(|e| error(e.status(), "Expected JSON containing confirm and resource"))?;
    if !confirm {
        return Err(error(StatusCode::BAD_REQUEST, "Confirm the send action"));
    }
    let kind = resource_type(&resource)?;
    let mut url = destination().ok_or_else(|| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Configure FHIR_SERVER_URL first",
        )
    })?;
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
    let mut token = env::var("FHIR_SERVER_TOKEN").ok().filter(|v| !v.is_empty());
    if token.is_none()
        && url.as_str() == SANDBOX
        && let Ok(password) = env::var("FHIR_SANDBOX_PASSWORD")
    {
        token = Some(sandbox_token(&client, &password).await?);
    }
    url.path_segments_mut()
        .expect("HTTP base URL")
        .pop_if_empty()
        .push(kind);
    let mut request = client
        .post(url)
        .header("Accept", "application/fhir+json")
        .header("Content-Type", "application/fhir+json")
        .header("Prefer", "return=representation")
        .json(&resource);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.map_err(|_| {
        error(
            StatusCode::BAD_GATEWAY,
            "FHIR server request failed. Check delivery before retrying.",
        )
    })?;
    let status = response.status().as_u16();
    let result = response.json::<Value>().await.unwrap_or(Value::Null);
    if !(200..300).contains(&status) {
        let detail = result
            .pointer("/issue/0/diagnostics")
            .and_then(Value::as_str)
            .unwrap_or("Request rejected");
        return Err((
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "error":format!("FHIR server returned HTTP {status}: {detail}"),
                "status":status,"result":result
            })),
        ));
    }
    Ok(Json(json!({"status":status, "result":result})))
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let result = send(Ok(Json(Delivery {
            confirm: false,
            resource: json!({"resourceType":"Patient"}),
        })))
        .await;
        assert_eq!(result.unwrap_err().0, StatusCode::BAD_REQUEST);
    }
}
