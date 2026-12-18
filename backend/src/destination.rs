//! Only operator-configured destinations. No client-provided URL or credential.
use axum::{Json, Router, extract::rejection::JsonRejection, http::StatusCode, routing::get};
use reqwest::{Client, Url, redirect::Policy};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, time::Duration};

const SANDBOX: &str = "http://127.0.0.1:18888/fhir";
type Error = (StatusCode, Json<Value>);

pub fn router() -> Router {
    Router::new()
        .route("/api/destination", get(info).post(send))
        .route("/api/destination/check", axum::routing::post(check))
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
    let mut url = Url::parse(&env::var(key).ok()?).ok()?;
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
    let url = destination("default");
    let connections = ["default", "aidbox"]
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
            Some(json!({"id":id,"url":u.as_str(),"name":name}))
        })
        .collect::<Vec<_>>();
    Json(
        json!({"configured":url.is_some(),"url":url.as_ref().map(Url::as_str),"connections":connections}),
    )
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

async fn send(payload: Result<Json<Delivery>, JsonRejection>) -> Result<Json<Value>, Error> {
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
    let (client, mut url, token) = connect(connection.as_deref().unwrap_or("default")).await?;
    if !validate_only
        && connection.as_deref() == Some("aidbox")
        && env::var("AIDBOX_ALLOW_WRITE").as_deref() != Ok("true")
    {
        return Err(error(
            StatusCode::FORBIDDEN,
            "Aidbox delivery disabled by server administrator",
        ));
    }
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
async fn check(Json(c): Json<Check>) -> Result<Json<Value>, Error> {
    let (client, mut url, token) = connect(&c.connection).await?;
    url.path_segments_mut().unwrap().push("metadata");
    let mut request = client.get(url).header("Accept", "application/fhir+json");
    if let Some(t) = token {
        request = request.bearer_auth(t)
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
async fn connect(id: &str) -> Result<(Client, Url, Option<String>), Error> {
    let url = destination(id)
        .ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "Connection not configured"))?;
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

    let mut token = env::var(if id == "aidbox" {
        "AIDBOX_TOKEN"
    } else {
        "FHIR_SERVER_TOKEN"
    })
    .ok()
    .filter(|s| !s.is_empty());
    if id == "aidbox" && token.is_none() {
        let failed = || error(StatusCode::BAD_GATEWAY, "Check Aidbox credentials");
        let client_id = env::var("AIDBOX_CLIENT_ID").map_err(|_| failed())?;
        let secret = env::var("AIDBOX_CLIENT_SECRET").map_err(|_| failed())?;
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
    } else if token.is_none()
        && url.as_str() == SANDBOX
        && let Ok(password) = env::var("FHIR_SANDBOX_PASSWORD")
    {
        token = Some(sandbox_token(&client, &password).await?);
    }
    Ok((client, url, token))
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
            connection: None,
            validate_only: false,
            confirm: false,
            resource: json!({"resourceType":"Patient"}),
        })))
        .await;
        assert_eq!(result.unwrap_err().0, StatusCode::BAD_REQUEST);
    }
}
