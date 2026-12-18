use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Accept {
    revision: i64,
    snapshot: i64,
    file: usize,
}

fn stale() -> Error {
    error(
        StatusCode::CONFLICT,
        "The workflow changed. Preview the current version before freezing.",
    )
}

pub(super) async fn status(
    State(s): State<Studio>,
    Path((project, trace)): Path<(String, String)>,
) -> Result {
    let row=sqlx::query("SELECT b.revision, b.snapshot, b.frame, w.revision AS frozen_revision,
        (SELECT max(revision) FROM workflows WHERE project=b.project) AS head,
        e.id AS execution,e.result AS last_result,e.output_hash IS NOT NULL AS single_output,
        d.execution AS sent_execution,d.resource_path
        FROM broadcasts b LEFT JOIN workflows w ON w.accepted_trace=b.id AND w.project=b.project AND w.frozen=1
        LEFT JOIN executions e ON e.id=(SELECT max(id) FROM executions WHERE project=b.project AND revision=w.revision
            AND snapshot=b.snapshot AND path=json_extract(b.frame,'$.path'))
        LEFT JOIN sandbox_deliveries d ON d.trace=b.id
        WHERE b.id=? AND b.project=?")
        .bind(&trace).bind(&project).fetch_optional(&s.db).await.map_err(internal)?.ok_or_else(missing)?;
    let f = decode(&row, "frame");
    Ok(Json(
        json!({"revision":row.get::<Option<i64>,_>("frozen_revision"),
        "head":row.get::<i64,_>("head"), "last":decode(&row,"last_result"),
        "execution":row.get::<Option<i64>,_>("execution"),
        "single":row.get::<bool,_>("single_output"),
        "sandbox":crate::destination::sandbox_enabled(),
        "sentExecution":row.get::<Option<i64>,_>("sent_execution"),
        "resourcePath":row.get::<Option<String>,_>("resource_path"),
        "file":f["file"],"snapshot":f["snapshot"]}),
    ))
}

pub(super) async fn freeze(
    State(s): State<Studio>,
    Path((project, trace)): Path<(String, String)>,
    Json(args): Json<Accept>,
) -> Result {
    let _permit = s
        .workers
        .try_acquire()
        .map_err(|_| error(StatusCode::TOO_MANY_REQUESTS, "Workers busy. Try again."))?;
    let row=sqlx::query("SELECT p.root_hash, a.report, b.frame, w.graph, w.settings,
        (SELECT max(revision) FROM workflows WHERE project=b.project) AS head,
        (SELECT revision FROM workflows WHERE project=b.project AND accepted_trace=b.id) AS accepted
        FROM broadcasts b JOIN projects p ON p.id=b.project
        JOIN workflows w ON w.project=b.project AND w.revision=b.revision
        JOIN assessments a ON a.project=b.project AND a.id=b.snapshot
        WHERE b.project=? AND b.id=? AND b.state='passed' AND a.status='complete' AND b.snapshot=? AND b.revision=?")
        .bind(&project).bind(&trace).bind(args.snapshot).bind(args.revision)
        .fetch_optional(&s.db).await.map_err(internal)?.ok_or_else(missing)?;
    let frame = decode(&row, "frame");
    if frame["file"] != args.file
        || frame["after"]["errors"] != 0
        || frame["kept"].as_f64().is_none_or(|n| n < 100.)
    {
        return Err(error(
            StatusCode::CONFLICT,
            "A passing FML preview with full field retention is required.",
        ));
    }
    if let Some(revision) = row.get::<Option<i64>, _>("accepted") {
        return Ok(Json(json!({"revision":revision})));
    }
    if row.get::<i64, _>("head") != args.revision {
        return Err(stale());
    }
    let graph = decode(&row, "graph");
    let report = decode(&row, "report");
    let (settings, indices) =
        native::accepted_settings(&graph, row.get("settings"), &frame, &report["files"]).map_err(
            |_| {
                error(
                    StatusCode::CONFLICT,
                    "Check the mapping and provide a verified snapshot file for every branch.",
                )
            },
        )?;
    let root = s.source.clone().ok_or_else(conflict)?;
    let version = native::Version::from_report(&report).map_err(internal)?;
    for index in indices {
        let (path, bytes) = verified_file(root.clone(), &row, index).await?;
        let graph = graph.clone();
        let settings = settings.clone();
        let result = spawn_blocking(move || {
            tokio::runtime::Handle::current().block_on(async move {
                tokio::time::timeout(
                    Duration::from_secs(180),
                    native::VERSION.scope(
                        version,
                        native::run(
                            &graph,
                            &settings,
                            &path,
                            &bytes,
                            &mut native::Trace::default(),
                        ),
                    ),
                )
                .await
                .ok()
                .and_then(|r| r.ok())
            })
        })
        .await
        .map_err(internal)?
        .unwrap_or_default();
        if result["valid"] != true
            || result["checked"].as_u64().unwrap_or_default() == 0
            || (index == args.file && result["checked"] != frame["after"]["checked"])
        {
            return Err(error(
                StatusCode::CONFLICT,
                &format!(
                    "Cannot freeze {}. Check the contract, mapping and validation for this branch.",
                    report["files"][index]["path"].as_str().unwrap_or("source")
                ),
            ));
        }
    }
    let next = args.revision + 1;
    let changed = sqlx::query(
        "INSERT OR IGNORE INTO workflows(project, revision,graph,settings,frozen,accepted_trace)
        SELECT project,?,graph,?,1,? FROM workflows w WHERE project=? AND revision=?
        AND revision=(SELECT max(revision) FROM workflows WHERE project=w.project)",
    )
    .bind(next)
    .bind(settings)
    .bind(trace)
    .bind(project)
    .bind(args.revision)
    .execute(&s.db)
    .await
    .map_err(internal)?;
    if changed.rows_affected() != 1 {
        return Err(stale());
    }
    Ok(Json(json!({"revision":next})))
}

#[cfg(test)]
#[tokio::test]
async fn verified_preview_freezes_once_and_replays() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("input");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("a.json");
    let data = br#"{"resourceType":"Patient","birthDate":"2000-02-29"}"#;
    std::fs::write(&file, data).unwrap();
    let root = Arc::new(Root::open(&dir).unwrap());
    let s = Studio {
        db: open(tmp.path().join("db")).await.unwrap(),
        source: Some(root.clone()),
        workers: Arc::new(Semaphore::new(1)),
    };
    sqlx::query("INSERT INTO projects(id,name,folder,root_hash) VALUES ('p','test','',?)")
        .bind(&root.key)
        .execute(&s.db)
        .await
        .unwrap();
    let report = json!({"files":[{"path":"a.json","hash":format!("{:x}",Sha256::digest(data)),"size":data.len(),"kind":"FHIR"}]});
    sqlx::query(
        "INSERT INTO assessments(project,status,report,origin) VALUES ('p','complete',?,'studio')",
    )
    .bind(report.to_string())
    .execute(&s.db)
    .await
    .unwrap();
    let graph = json!({"title":"test","nodes":[{"id":"a","type":"block","data":{"kind":"directory","label":"In"}},{"id":"b","type":"block","data":{"kind":"transform","label":"Map"}},{"id":"c","type":"block","data":{"kind":"validate","label":"Check"}}],"edges":[{"source":"a","target":"b"},{"source":"b","target":"c"}]});
    let topology = json!([
        [["a", "directory"], ["b", "transform"], ["c", "validate"]],
        [["a", "b", ""], ["b", "c", ""]]
    ]);
    let body=json!({"format":"fhir-pipeline/frozen-1","topology":topology.to_string(),"settings":{"a":{},"b":{"pass":true},"c":{}},"archives":{}}).to_string();
    let settings =
        json!({"body":body,"sha256":format!("{:x}",Sha256::digest(body.as_bytes()))}).to_string();
    let _ = save_workflow(
        State(s.clone()),
        Path("p".into()),
        Json(Workflow {
            revision: 0,
            graph,
            settings,
            frozen: false,
        }),
    )
    .await
    .unwrap();
    let map = r#"map "http://example.org/Test" = "Test"
 uses "http://hl7.org/fhir/StructureDefinition/Patient" as target
 group Main(source src, target tgt : Patient) { src.birthDate as d -> tgt.birthDate = d; }"#;
    let receipt=s.preview(json!({"project":"p","snapshot":1,"revision":1,"file":0,"paceMs":0,"draft":{"map":map,"decisions":[{"action":"change","reason":"Keep date","target":"Patient.birthDate"}]}})).await.unwrap();
    let path = || {
        Path((
            "p".to_owned(),
            receipt["id"].as_str().expect("trace id").to_owned(),
        ))
    };
    let accept = || {
        freeze(
            State(s.clone()),
            path(),
            Json(Accept {
                revision: 1,
                snapshot: 1,
                file: 0,
            }),
        )
    };
    std::fs::write(&file, "{}").unwrap();
    assert_eq!(accept().await.unwrap_err().0, StatusCode::CONFLICT);
    std::fs::write(&file, data).unwrap();
    for _ in 0..2 {
        assert_eq!(accept().await.unwrap().0["revision"], 2);
    }
    let saved: String = sqlx::query_scalar(
        "SELECT json_extract(settings,'$.body') FROM workflows WHERE revision=2 AND frozen=1",
    )
    .fetch_one(&s.db)
    .await
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&saved).unwrap()["settings"]["b"]["map"],
        map
    );
    let result = replay(
        State(s.clone()),
        Path("p".into()),
        Json(Replay {
            snapshot: 1,
            revision: 2,
            file: 0,
        }),
    )
    .await
    .unwrap()
    .0;
    assert_eq!(result["valid"], true);
    let check = status(State(s.clone()), path()).await.unwrap().0;
    assert_eq!(check["last"]["valid"], true);
    assert_eq!(check["single"], true);
    let submit = |confirm| {
        delivery::deliver(
            State(s.clone()),
            path(),
            Json(delivery::SendRequest {
                execution: check["execution"].as_i64().unwrap(),
                confirm,
            }),
        )
    };
    assert_eq!(submit(false).await.unwrap_err().0, StatusCode::BAD_REQUEST);
    sqlx::query("UPDATE executions SET output_hash='mismatch'")
        .execute(&s.db)
        .await
        .unwrap();
    assert_eq!(submit(true).await.unwrap_err().0, StatusCode::CONFLICT);
    std::fs::write(&file, "{}").unwrap();
    assert_eq!(submit(true).await.unwrap_err().0, StatusCode::CONFLICT);
}
