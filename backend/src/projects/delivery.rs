use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SendRequest {
    pub(super) execution: i64,
    pub(super) confirm: bool,
}

pub(super) fn fingerprint(output: &Value) -> Option<String> {
    (!output.is_null()).then(|| format!("{:x}", Sha256::digest(output.to_string().as_bytes())))
}

fn rerun() -> Error {
    error(
        StatusCode::CONFLICT,
        "Run the frozen version again. A matching, successful single-resource execution is required.",
    )
}

pub(super) async fn deliver(
    State(s): State<Studio>,
    Path((project, trace)): Path<(String, String)>,
    Json(args): Json<SendRequest>,
) -> Result {
    if !args.confirm {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Confirm the OctoFHIR create action.",
        ));
    }
    let _permit = s
        .workers
        .try_acquire()
        .map_err(|_| error(StatusCode::TOO_MANY_REQUESTS, "Workers busy. Try again."))?;
    let row = sqlx::query(
        "SELECT p.root_hash,a.report,w.graph,w.settings,b.frame,e.output_hash
        FROM broadcasts b JOIN projects p ON p.id=b.project
        JOIN workflows w ON w.accepted_trace=b.id AND w.project=p.id AND w.frozen=1
        JOIN assessments a ON a.id=b.snapshot AND a.project=p.id AND a.status='complete'
        JOIN executions e ON e.project=p.id AND e.revision=w.revision AND e.snapshot=a.id
            AND e.path=json_extract(b.frame,'$.path')
        WHERE b.project=? AND b.id=? AND e.id=? AND e.output_hash IS NOT NULL
          AND json_extract(e.result,'$.valid')=1 AND json_extract(e.result,'$.checked')=1",
    )
    .bind(&project)
    .bind(&trace)
    .bind(args.execution)
    .fetch_optional(&s.db)
    .await
    .map_err(internal)?
    .ok_or_else(rerun)?;
    if native::Version::from_report(&decode(&row, "report")).map_err(internal)?
        != native::Version::R4
    {
        return Err(error(
            StatusCode::CONFLICT,
            "The demo destination requires FHIR R4.",
        ));
    }
    let index = decode(&row, "frame")["file"].as_u64().ok_or_else(rerun)? as usize;
    let hash = row.get::<String, _>("output_hash");
    let (path, bytes) = verified_file(s.source.ok_or_else(conflict)?, &row, index).await?;
    let (result, output) = execute_graph(row, path, bytes, native::Trace::default()).await?;
    if result["valid"] != true || fingerprint(&output).as_ref() != Some(&hash) {
        return Err(rerun());
    }
    let (kind, request) = crate::destination::sandbox_create(&s.db, output).await?;
    dispatch(&s.db, &trace, args.execution, &kind, request).await
}

// Reserve once per accepted trace, including across reloads and repeated runs.
// A timeout may mean OctoFHIR already committed the POST. Never retry it silently.
async fn dispatch(
    db: &SqlitePool,
    trace: &str,
    execution: i64,
    kind: &str,
    request: reqwest::RequestBuilder,
) -> Result {
    let locked=sqlx::query("INSERT OR IGNORE INTO sandbox_deliveries(trace,execution)
        SELECT ?,e.id FROM executions e WHERE e.id=? AND e.id=(
          SELECT max(id) FROM executions WHERE project=e.project AND revision=e.revision AND snapshot=e.snapshot AND path=e.path)")
        .bind(trace).bind(execution).execute(db).await.map_err(internal)?;
    if locked.rows_affected() != 1 {
        return Err(error(
            StatusCode::CONFLICT,
            "Delivery already started or a newer run exists. Refresh the matrix.",
        ));
    }
    let uncertain = || {
        error(
            StatusCode::BAD_GATEWAY,
            "Delivery unconfirmed. Check OctoFHIR before attempting another create.",
        )
    };
    let response = request.send().await.map_err(|_| uncertain())?;
    if response.status().is_client_error() {
        sqlx::query("DELETE FROM sandbox_deliveries WHERE trace=? AND execution=?")
            .bind(trace)
            .bind(execution)
            .execute(db)
            .await
            .map_err(internal)?;
        return Err(error(
            StatusCode::BAD_GATEWAY,
            &format!(
                "OctoFHIR rejected the resource (HTTP {}).",
                response.status().as_u16()
            ),
        ));
    }
    if !matches!(response.status().as_u16(), 200 | 201) {
        return Err(uncertain());
    }
    let location = response
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .map(String::from);
    let body = response.json::<Value>().await.unwrap_or_default();
    let path = resource_path(kind, &body, location.as_deref()).ok_or_else(uncertain)?;
    sqlx::query("UPDATE sandbox_deliveries SET resource_path=? WHERE trace=? AND execution=?")
        .bind(&path)
        .bind(trace)
        .bind(execution)
        .execute(db)
        .await
        .map_err(internal)?;
    Ok(Json(json!({"resourcePath":path,"sentExecution":execution})))
}

// Only build a local UI path. Never follow a server-supplied URL.
fn resource_path(kind: &str, body: &Value, location: Option<&str>) -> Option<String> {
    let id = if body["resourceType"] == kind && body["id"].is_string() {
        body["id"].as_str()?
    } else {
        let path = location?.split(['?', '#']).next()?.trim_end_matches('/');
        let path = path.split("/_history/").next()?;
        let mut parts = path.rsplit('/');
        let id = parts.next()?;
        if parts.next()? != kind {
            return None;
        }
        id
    };
    if id.is_empty()
        || id.len() > 64
        || matches!(id, "." | "..")
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-'))
    {
        return None;
    }
    Some(format!("/ui/resources/{kind}/{id}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_local_resource_links() {
        assert_eq!(
            resource_path(
                "Patient",
                &json!({"resourceType":"Patient","id":"abc-1"}),
                None
            )
            .as_deref(),
            Some("/ui/resources/Patient/abc-1")
        );
        assert_eq!(
            resource_path(
                "Patient",
                &Value::Null,
                Some("https://example.test/fhir/Patient/42/_history/1")
            )
            .as_deref(),
            Some("/ui/resources/Patient/42")
        );
        for invalid in ["Observation/1", "Patient/..", "Patient/%2f", "Patient/"] {
            assert!(resource_path("Patient", &Value::Null, Some(invalid)).is_none());
        }
    }

    #[tokio::test]
    async fn only_latest_run_can_create_once() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql("CREATE TABLE executions(id INTEGER PRIMARY KEY,project TEXT,revision INTEGER,snapshot INTEGER,path TEXT);
            INSERT INTO executions VALUES (1,'p',1,1,'test'),(2,'p',1,1,'test');
            CREATE TABLE broadcasts(id TEXT PRIMARY KEY);INSERT INTO broadcasts VALUES('t');").execute(&db).await.unwrap();
        sqlx::raw_sql(include_str!("../../migrations/007.sql"))
            .execute(&db)
            .await
            .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/Patient", listener.local_addr().unwrap());
        let app = Router::new().route(
            "/Patient",
            post(|| async {
                (
                    StatusCode::CREATED,
                    [("location", "/fhir/Patient/test-1/_history/1")],
                )
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let create = |run| dispatch(&db, "t", run, "Patient", client.post(&url));
        assert_eq!(create(1).await.unwrap_err().0, StatusCode::CONFLICT);
        assert_eq!(
            create(2).await.unwrap().0["resourcePath"],
            "/ui/resources/Patient/test-1"
        );
        assert_eq!(create(2).await.unwrap_err().0, StatusCode::CONFLICT);
        server.abort();
    }
}
