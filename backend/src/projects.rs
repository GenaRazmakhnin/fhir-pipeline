//! Durable projects. Only aggregate analysis results are stored. A run publishes its complete
//! report atomically, so a failing scan never replaces the last good snapshot.
mod acceptance;
mod assembly;
mod delivery;
pub(crate) mod profiles;
use crate::native;
use crate::sources::{FileInfo, Root, Source};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{
    Row, SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
};
use std::{io, path::PathBuf, sync::Arc, time::Duration};
use tokio::{sync::Semaphore, task::spawn_blocking};

#[derive(Clone)]
pub(crate) struct Studio {
    db: SqlitePool,
    source: Source,
    workers: Arc<Semaphore>,
}
type Error = (StatusCode, Json<Value>);
type Result<T = Json<Value>> = std::result::Result<T, Error>;
fn error(status: StatusCode, s: &str) -> Error {
    (status, Json(json!({"error":s})))
}
fn internal<E>(_: E) -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "Studio operation failed")
}
fn missing() -> Error {
    error(StatusCode::NOT_FOUND, "Project or run not found")
}
fn conflict() -> Error {
    error(
        StatusCode::CONFLICT,
        "Source root changed or unavailable. Restore the original source root.",
    )
}
fn decode(row: &sqlx::sqlite::SqliteRow, key: &str) -> Value {
    row.get::<Option<String>, _>(key)
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}
pub fn data_dir() -> PathBuf {
    let root = std::env::var_os("PIPELINE_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let cwd = std::env::current_dir().expect("working directory");
            if cwd.file_name().is_some_and(|s| s == "backend") && cwd.join("../frontend").is_dir() {
                cwd.join("..")
            } else {
                cwd
            }
        });
    root.join(".pipeline-studio")
}
async fn open(dir: PathBuf) -> io::Result<SqlitePool> {
    std::fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    }
    let db = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(dir.join("studio.db"))
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal)
                .foreign_keys(true)
                .busy_timeout(Duration::from_secs(8)),
        )
        .await
        .map_err(io::Error::other)?;
    let mut tx = db.begin().await.map_err(io::Error::other)?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut *tx)
        .await
        .map_err(io::Error::other)?;
    let steps = [
        include_str!("../migrations/001.sql"),
        include_str!("../migrations/002.sql"),
        include_str!("../migrations/003.sql"),
        include_str!("../migrations/004.sql"),
        include_str!("../migrations/005.sql"),
        include_str!("../migrations/006.sql"),
        include_str!("../migrations/007.sql"),
        include_str!("../migrations/008.sql"),
    ];
    if version > steps.len() as i64 {
        return Err(io::Error::other(
            "Studio database is newer than this server",
        ));
    }
    for step in steps.into_iter().skip(version as usize) {
        sqlx::raw_sql(step)
            .execute(&mut *tx)
            .await
            .map_err(io::Error::other)?;
    }
    tx.commit().await.map_err(io::Error::other)?;
    sqlx::query("UPDATE assessments SET status='interrupted',message='API restarted. Run analysis again.',ended=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status IN ('queued','running')").execute(&db).await.map_err(io::Error::other)?;
    Ok(db)
}
pub async fn router(source: Source) -> io::Result<(Router, Studio)> {
    let dir = data_dir();
    let db = open(dir.clone()).await?;
    let destinations = crate::destination::router(db.clone(), dir)?;
    let studio = Studio {
        db,
        source,
        workers: Arc::new(Semaphore::new(2)),
    };
    Ok((routes(studio.clone()).merge(destinations), studio))
}
async fn storage(State(s): State<Studio>) -> Result {
    let (projects,reports,versions,broadcasts):(i64,i64,i64,i64)=sqlx::query_as("SELECT (SELECT count(*) FROM projects), (SELECT count(*) FROM assessments), (SELECT count(*) FROM workflows), (SELECT count(*) FROM broadcasts)").fetch_one(&s.db).await.map_err(internal)?;
    Ok(Json(
        json!({"projects":projects,"reports":reports,"versions":versions,"broadcasts":broadcasts,"custom":std::env::var_os("PIPELINE_DATA_DIR").is_some()}),
    ))
}
fn routes(state: Studio) -> Router {
    Router::new()
        .route("/api/storage", get(storage))
        .route("/api/projects", get(list).post(create))
        .route("/api/projects/{id}/runs", get(history).post(start))
        .route("/api/projects/{id}/runs/{run}", get(report))
        .route(
            "/api/projects/{id}/runs/{run}/files/{index}",
            get(snapshot_file),
        )
        .route("/api/projects/{id}/runs/{run}/cancel", post(cancel))
        .route(
            "/api/projects/{id}/workflow",
            get(workflow)
                .post(save_workflow)
                .layer(axum::extract::DefaultBodyLimit::max(48 * 1024 * 1024)),
        )
        .route(
            "/api/projects/{id}/broadcasts/{trace}/octofhir",
            post(delivery::deliver),
        )
        .route("/api/projects/{id}/versions", get(versions))
        .route("/api/projects/{id}/validate", post(validate_saved))
        .route(
            "/api/projects/{id}/broadcasts/{trace}/freeze",
            get(acceptance::status).post(acceptance::freeze),
        )
        .route(
            "/api/projects/{id}/executions",
            get(executions).post(replay),
        )
        .with_state(state.clone())
        .merge(crate::broadcast::router(state.db))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewProject {
    #[serde(default, rename = "fhirVersion")]
    version: native::Version,
    name: String,
    #[serde(default)]
    folder: String,
}
async fn create(State(s): State<Studio>, Json(args): Json<NewProject>) -> Result {
    let root = s.source.clone().ok_or_else(conflict)?;
    let name = args.name.trim();
    let folder = args.folder.trim().to_string();
    if name.is_empty()
        || name.len() > 128
        || name.chars().any(char::is_control)
        || folder.len() > 1024
        || folder.chars().any(char::is_control)
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Invalid project name or folder",
        ));
    }
    let key = root.key.clone();
    let selected = folder.clone();
    let count = spawn_blocking(move || root.scan(&selected).map(|v| v.len()))
        .await
        .map_err(internal)??;
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(internal)?;
    let id = format!("{:032x}", u128::from_le_bytes(random));
    let id:String=sqlx::query_scalar("INSERT INTO projects(id,name,folder,root_hash,fhir_version) VALUES(?,?,?,?,?) ON CONFLICT(name,folder,root_hash) DO UPDATE SET name=excluded.name WHERE fhir_version=excluded.fhir_version RETURNING id")
 .bind(id).bind(name).bind(&folder).bind(key).bind(args.version.label()).fetch_optional(&s.db).await.map_err(internal)?.ok_or_else(||error(StatusCode::CONFLICT,"This project uses a different FHIR version. Choose a new name."))?;
    Ok(Json(
        json!({"id":id,"fhirVersion":args.version,"name":name,"folder":folder,"files":count}),
    ))
}
fn run_info(row: &sqlx::sqlite::SqliteRow) -> Value {
    if row.get::<Option<i64>, _>("id").is_none() {
        return Value::Null;
    }
    json!({"id":row.get::<i64,_>("id"),"started":row.get::<String,_>("started"),"ended":row.get::<Option<String>,_>("ended"),"status":row.get::<String,_>("status"),"origin":row.get::<String,_>("origin"),"done":row.get::<i64,_>("done"),"total":row.get::<i64,_>("total"),"message":row.get::<Option<String>,_>("message"),"summary":decode(row,"summary")})
}
async fn list(State(s): State<Studio>) -> Result {
    let rows=sqlx::query("SELECT p.id AS pid,p.fhir_version,p.name,p.folder,p.root_hash,p.created,a.id,a.status,a.started,a.ended,a.done,a.total,a.origin,a.summary,a.message FROM projects p LEFT JOIN assessments a ON a.id=(SELECT max(id) FROM assessments WHERE project=p.id) ORDER BY COALESCE(a.started,p.created) DESC").fetch_all(&s.db).await.map_err(internal)?;
    let projects=rows.iter().map(|r|json!({"fhirVersion":r.get::<String,_>("fhir_version"),"id":r.get::<String,_>("pid"),"name":r.get::<String,_>("name"),"folder":r.get::<String,_>("folder"),"created":r.get::<String,_>("created"),"available":s.source.as_ref().is_some_and(|x|x.key==r.get::<String,_>("root_hash")),"latest":run_info(r)})).collect::<Vec<_>>();
    Ok(Json(
        json!({"projects":projects,"configured":s.source.is_some()}),
    ))
}
async fn history(State(s): State<Studio>, Path(id): Path<String>) -> Result {
    let rows=sqlx::query("SELECT id,status,started,ended,done,total,origin,summary,message FROM assessments WHERE project=? ORDER BY id DESC").bind(id).fetch_all(&s.db).await.map_err(internal)?;
    Ok(Json(
        json!({"runs":rows.iter().map(run_info).collect::<Vec<_>>()}),
    ))
}
async fn report(State(s): State<Studio>, Path((id, run)): Path<(String, i64)>) -> Result {
    let row = sqlx::query("SELECT * FROM assessments WHERE project=? AND id=?")
        .bind(id)
        .bind(run)
        .fetch_optional(&s.db)
        .await
        .map_err(internal)?
        .ok_or_else(missing)?;
    Ok(Json(
        json!({"run":run_info(&row),"report":decode(&row,"report")}),
    ))
}
async fn cancel(
    State(s): State<Studio>,
    Path((id, run)): Path<(String, i64)>,
    Json(_): Json<Value>,
) -> Result {
    let n=sqlx::query("UPDATE assessments SET status='cancelled',ended=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE project=? AND id=? AND status IN ('queued','running')").bind(id).bind(run).execute(&s.db).await.map_err(internal)?.rows_affected();
    Ok(Json(json!({"cancelled":n==1})))
}
#[derive(Deserialize)]
struct Start {
    #[serde(default)]
    validate: bool,
    origin: Option<String>,
}
async fn start(State(s): State<Studio>, Path(id): Path<String>, Json(args): Json<Start>) -> Result {
    let root = s.source.clone().ok_or_else(conflict)?;
    let row = sqlx::query("SELECT root_hash,folder,fhir_version FROM projects WHERE id=?")
        .bind(&id)
        .fetch_optional(&s.db)
        .await
        .map_err(internal)?
        .ok_or_else(missing)?;
    if row.get::<String, _>("root_hash") != root.key {
        return Err(conflict());
    }
    let origin = if args.origin.as_deref() == Some("mcp") {
        "mcp"
    } else {
        "studio"
    };
    let version: native::Version =
        serde_json::from_value(json!(row.get::<String, _>("fhir_version"))).map_err(internal)?;
    let folder = row.get::<String, _>("folder");
    let run: i64 = sqlx::query_scalar(
        "INSERT INTO assessments(project,status,origin) VALUES(?,'queued',?) RETURNING id",
    )
    .bind(id)
    .bind(origin)
    .fetch_one(&s.db)
    .await
    .map_err(|e| {
        if e.as_database_error()
            .is_some_and(|e| e.is_unique_violation())
        {
            error(StatusCode::CONFLICT, "An analysis is already running")
        } else {
            internal(e)
        }
    })?;
    tokio::spawn(async move {
        let Ok(_permit) = s.workers.acquire().await else {
            return;
        };
        let outcome = tokio::time::timeout(
            Duration::from_secs(900),
            execute(&s.db, root, folder, run, version, args.validate),
        )
        .await;
        if !matches!(outcome, Ok(Ok(()))) {
            let _=sqlx::query("UPDATE assessments SET status='failed',ended=strftime('%Y-%m-%dT%H:%M:%fZ','now'),message='Analysis interrupted. Check source access and server limits.' WHERE id=? AND status IN ('queued','running')").bind(run).execute(&s.db).await;
        }
    });
    Ok(Json(json!({"id":run,"status":"queued"})))
}
fn empty(file: &FileInfo, message: &str) -> Value {
    json!({"path":file.path,"size":file.size,"kind":if message.starts_with("Skipped"){"Skipped"}else{"Unreadable"},"problem":message,"records":0,"checked":0,"affected":0,"errors":0,"warnings":0,"groups":[],"findings":[]})
}
async fn execute(
    db: &SqlitePool,
    root: Arc<Root>,
    folder: String,
    run: i64,
    version: native::Version,
    validate: bool,
) -> Result<()> {
    let folder_copy = folder.clone();
    let source = root.clone();
    let files = spawn_blocking(move || source.scan(&folder_copy))
        .await
        .map_err(internal)??;
    if sqlx::query("UPDATE assessments SET total=?,status='running' WHERE id=? AND status='queued'")
        .bind(files.len() as i64)
        .bind(run)
        .execute(db)
        .await
        .map_err(internal)?
        .rows_affected()
        == 0
    {
        return Ok(());
    }
    let mut remaining = 64_u64 * 1024 * 1024;
    let mut entries = Vec::new();
    let mut report_size = 0;
    for (idx, file) in files.into_iter().enumerate() {
        let mut f = empty(&file, "Skipped: scan limits");
        if idx < 256 && file.size <= remaining && file.size <= 16 * 1024 * 1024 {
            let source = root.clone();
            let (file, bytes) = spawn_blocking(move || {
                let data = source.bytes(&file);
                (file, data)
            })
            .await
            .map_err(internal)?;
            f = empty(&file, "Cannot read file or source changed");
            if let Ok(bytes) = bytes
                && bytes.len() as u64 == file.size
            {
                remaining -= file.size;
                let hash = format!("{:x}", Sha256::digest(&bytes));
                let path = file.path.clone();
                let value = spawn_blocking(move || {
                    let input = native::parse(&path, &bytes)?;
                    tokio::runtime::Handle::current().block_on(native::VERSION.scope(
                        version,
                        native::inspect(&path, bytes.len(), &input, validate),
                    ))
                })
                .await;
                f = match value {
                    Ok(Ok(v)) => v,
                    _ => empty(&file, "Cannot parse or analyze input"),
                };
                report_size += f.to_string().len();
                if report_size > 32 * 1024 * 1024 {
                    return Err(internal(()));
                }
                f["hash"] = json!(hash);
            }
        }
        entries.push(f);
        if (idx < 256 || idx % 100 == 0)
            && sqlx::query("UPDATE assessments SET done=? WHERE id=? AND status='running'")
                .bind((idx + 1) as i64)
                .bind(run)
                .execute(db)
                .await
                .map_err(internal)?
                .rows_affected()
                == 0
        {
            return Ok(());
        }
    }
    let sum = |key: &str| entries.iter().filter_map(|e| e[key].as_u64()).sum::<u64>();
    let summary = json!({"validated":validate,"fhirVersion":version,"files":entries.len(),"checked":sum("checked"),"records":sum("records"),"affected":sum("affected"),"errors":sum("errors"),"warnings":sum("warnings"),"problems":entries.iter().filter(|e|e["problem"].is_string()).count()});
    let report = json!({"validated":validate,"fhirVersion":version,"directory":if folder.is_empty(){"Server root"}else{&folder},"files":entries});
    sqlx::query("UPDATE assessments SET summary=?,report=?,status='complete',done=total,ended=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='running'").bind(summary.to_string()).bind(report.to_string()).bind(run).execute(db).await.map_err(internal)?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Workflow {
    revision: i64,
    graph: Value,
    settings: String,
    frozen: bool,
}
async fn save_workflow(
    State(s): State<Studio>,
    Path(id): Path<String>,
    Json(w): Json<Workflow>,
) -> Result {
    let envelope: Value = serde_json::from_str(&w.settings)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid workflow"))?;
    let body = envelope["body"].as_str().ok_or_else(missing)?;
    if w.revision < 0
        || w.revision > 1_000_000
        || !w.graph["nodes"].is_array()
        || !w.graph["edges"].is_array()
        || envelope["sha256"] != format!("{:x}", Sha256::digest(body.as_bytes()))
    {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid graph or checksum"));
    }
    let next = w.revision + 1;
    let saved=sqlx::query("INSERT OR IGNORE INTO workflows(project,revision,graph,settings,frozen)
      SELECT id,?,?,?,? FROM projects WHERE id=? AND (SELECT COALESCE(max(revision),0) FROM workflows WHERE project=?)=?")
      .bind(next).bind(w.graph.to_string()).bind(w.settings).bind(w.frozen).bind(&id).bind(&id).bind(w.revision).execute(&s.db).await.map_err(internal)?;
    if saved.rows_affected() == 0 {
        return Err(error(
            StatusCode::CONFLICT,
            "A newer version exists. Reload before saving.",
        ));
    }
    Ok(Json(json!({"revision":next})))
}
#[derive(Deserialize)]
struct Version {
    revision: Option<i64>,
}
async fn workflow(
    State(s): State<Studio>,
    Path(id): Path<String>,
    axum::extract::Query(v): axum::extract::Query<Version>,
) -> Result {
    let r=sqlx::query("SELECT revision,graph,settings,frozen,
    (SELECT json_object('snapshot',b.snapshot,'file',json_extract(b.frame,'$.file'),'routing',json(COALESCE(json_extract(b.frame,'$.outputValidation'),json_extract(b.frame,'$.routing'))))
      FROM broadcasts b WHERE b.project=workflows.project AND b.revision=workflows.revision
      AND json_extract(b.frame,'$.draft') IS NULL AND (json_extract(b.frame,'$.outputValidation.base') IS NOT NULL OR json_extract(b.frame,'$.routing.resources') IS NOT NULL) ORDER BY b.seq DESC LIMIT 1) AS validation,
    (SELECT max(revision) FROM workflows WHERE project=?) AS head FROM workflows WHERE project=? AND (? IS NULL OR revision=?) ORDER BY revision DESC LIMIT 1").bind(&id).bind(id).bind(v.revision).bind(v.revision).fetch_optional(&s.db).await.map_err(internal)?;
    if let Some(row) = r {
        Ok(Json(
            json!({"validation":row.get::<Option<String>,_>("validation").and_then(|s|serde_json::from_str::<Value>(&s).ok()),"revision":row.get::<i64,_>("revision"),"head":row.get::<i64,_>("head"),"graph":decode(&row,"graph"),"settings":row.get::<String,_>("settings"),"frozen":row.get::<bool,_>("frozen")}),
        ))
    } else if v.revision.is_some() {
        Err(missing())
    } else {
        Ok(Json(Value::Null))
    }
}
async fn versions(State(s): State<Studio>, Path(id): Path<String>) -> Result {
    let rows = sqlx::query(
        "SELECT revision,created,frozen FROM workflows WHERE project=? ORDER BY revision DESC",
    )
    .bind(id)
    .fetch_all(&s.db)
    .await
    .map_err(internal)?;
    Ok(Json(json!(rows.iter().map(|r|json!({"revision":r.get::<i64,_>("revision"),"created":r.get::<String,_>("created"),"frozen":r.get::<bool,_>("frozen")})).collect::<Vec<_>>())))
}

#[derive(Deserialize)]
struct Replay {
    revision: i64,
    snapshot: i64,
    file: usize,
}
async fn replay(
    State(s): State<Studio>,
    Path(id): Path<String>,
    Json(args): Json<Replay>,
) -> Result {
    let _permit = s
        .workers
        .try_acquire()
        .map_err(|_| error(StatusCode::TOO_MANY_REQUESTS, "Workers busy. Try again."))?;
    let root = s.source.ok_or_else(conflict)?;
    let row=sqlx::query("SELECT p.root_hash,a.report,w.graph,w.settings FROM projects p JOIN assessments a ON a.project=p.id JOIN workflows w ON w.project=p.id WHERE p.id=? AND w.frozen=1 AND a.status='complete' AND a.id=? AND w.revision=?")
 .bind(&id).bind(args.snapshot).bind(args.revision).fetch_optional(&s.db).await.map_err(internal)?.ok_or_else(missing)?;
    let (path, content) = verified_file(root, &row, args.file).await?;
    let (mut result, output) =
        execute_graph(row, path.clone(), content, native::Trace::default()).await?;
    let saved=sqlx::query("INSERT INTO executions(project,revision,snapshot,path,result,output_hash) VALUES(?,?,?,?,?,?)")
        .bind(id)
        .bind(args.revision)
        .bind(args.snapshot)
        .bind(path)
        .bind(result.to_string())
        .bind(delivery::fingerprint(&output))
        .execute(&s.db)
        .await
        .map_err(internal)?;
    result["execution"] = json!(saved.last_insert_rowid());
    Ok(Json(result))
}
async fn executions(State(s): State<Studio>, Path(id): Path<String>) -> Result {
    let rows=sqlx::query("SELECT id,revision,snapshot,path,result,created FROM executions WHERE project=? ORDER BY id DESC LIMIT 100").bind(id).fetch_all(&s.db).await.map_err(internal)?;
    Ok(Json(json!(rows.iter().map(|r|json!({"id":r.get::<i64,_>("id"),"revision":r.get::<i64,_>("revision"),"snapshot":r.get::<i64,_>("snapshot"),"path":r.get::<String,_>("path"),"created":r.get::<String,_>("created"),"result":decode(r,"result")})).collect::<Vec<_>>())))
}

// Keep CPU-heavy validation off the HTTP executor. FML futures may be !Send.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ValidateSaved {
    revision: i64,
    snapshot: i64,
    file: usize,
}
// Only saved settings and hash-verified files. No request-supplied FML, URL or delivery.
async fn validate_saved(
    State(s): State<Studio>,
    Path(id): Path<String>,
    Json(args): Json<ValidateSaved>,
) -> Result {
    let result=s.preview(json!({"project":id,"revision":args.revision,"snapshot":args.snapshot,"file":args.file,"paceMs":0})).await?;
    let row = sqlx::query("SELECT frame FROM broadcasts WHERE project=? AND id=?")
        .bind(&id)
        .bind(result["id"].as_str())
        .fetch_one(&s.db)
        .await
        .map_err(internal)?;
    let frame = decode(&row, "frame");
    if !frame["outputValidation"].is_object() {
        return Err(error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Validation stopped. Check the source binding, FML and IG dependencies in agent history.",
        ));
    }
    Ok(Json(
        json!({"trace":result["id"],"validation":frame["outputValidation"]}),
    ))
}

async fn execute_graph(
    row: sqlx::sqlite::SqliteRow,
    path: String,
    content: Vec<u8>,
    mut trace: native::Trace,
) -> Result<(Value, Value)> {
    spawn_blocking(move || {
        let version = native::Version::from_report(&decode(&row, "report")).map_err(internal)?;
        let graph = decode(&row, "graph");
        let settings = row.get::<String, _>("settings");
        tokio::runtime::Handle::current().block_on(async move {
            let mut output = Value::Null;
            let result = tokio::time::timeout(
                Duration::from_secs(180),
                native::VERSION.scope(
                    version,
                    native::run_captured(
                        &graph,
                        &settings,
                        &path,
                        &content,
                        &mut trace,
                        &mut output,
                    ),
                ),
            )
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_else(|| json!({"valid":false,"failed":true}));
            if trace.enabled() {
                Ok((trace.finish(&result).await.map_err(internal)?, Value::Null))
            } else {
                Ok((result, output))
            }
        })
    })
    .await
    .map_err(internal)?
}
impl Studio {
    pub async fn preview(&self, args: Value) -> Result<Value> {
        let _permit = self.workers.try_acquire().map_err(internal)?;
        let root = self.source.clone().ok_or_else(conflict)?;
        let row=sqlx::query("SELECT p.root_hash,a.report,w.graph,w.settings FROM projects p JOIN assessments a ON a.project=p.id JOIN workflows w ON w.project=p.id WHERE p.id=? AND a.status='complete' AND a.id=? AND w.revision=?")
 .bind(args["project"].as_str()).bind(args["snapshot"].as_i64()).bind(args["revision"].as_i64()).fetch_optional(&self.db).await.map_err(internal)?.ok_or_else(missing)?;
        let index = args["file"].as_u64().ok_or_else(missing)? as usize;
        if decode(&row, "report")["files"][index]["problem"].is_string() {
            return Err(missing());
        }
        let (path, content) = verified_file(root, &row, index).await?;
        let trace = native::Trace::live(self.db.clone(), &args, &path, &decode(&row, "graph"))
            .map_err(internal)?;
        execute_graph(row, path, content, trace)
            .await
            .map(|(result, _)| result)
    }
}

async fn verified_file(
    root: Arc<Root>,
    row: &sqlx::sqlite::SqliteRow,
    index: usize,
) -> Result<(String, Vec<u8>)> {
    if row.get::<String, _>("root_hash") != root.key {
        return Err(conflict());
    }
    let report = decode(row, "report");
    let selected = &report["files"][index];
    let path = selected["path"].as_str().ok_or_else(missing)?;
    let hash = selected["hash"].as_str().ok_or_else(missing)?;
    let file = FileInfo {
        path: path.to_owned(),
        size: selected["size"].as_u64().ok_or_else(missing)?,
    };
    let content = spawn_blocking(move || root.bytes(&file))
        .await
        .map_err(internal)??;
    if format!("{:x}", Sha256::digest(&content)) != hash {
        return Err(error(
            StatusCode::CONFLICT,
            "Source changed. Analyze again.",
        ));
    }
    Ok((path.to_owned(), content))
}
async fn snapshot_file(
    State(s): State<Studio>,
    Path((id, run, index)): Path<(String, i64, usize)>,
) -> std::result::Result<impl axum::response::IntoResponse, Error> {
    let root = s.source.ok_or_else(conflict)?;
    let row=sqlx::query("SELECT p.root_hash,a.report FROM projects p JOIN assessments a ON a.project=p.id WHERE p.id=? AND a.status='complete' AND a.id=?")
.bind(id).bind(run).fetch_optional(&s.db).await.map_err(internal)?.ok_or_else(missing)?;
    let (_, bytes) = verified_file(root, &row, index).await?;
    Ok((
        [
            ("content-type", "application/octet-stream"),
            ("cache-control", "no-store"),
            ("x-content-type-options", "nosniff"),
        ],
        bytes,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn scan_restart_freeze_replay_and_reject_drift() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("input");
        std::fs::create_dir_all(dir.join("batch")).unwrap();
        let file = dir.join("batch/a.json");
        std::fs::write(&file, r#"{"resourceType":"Patient","id":"never-store-me"}"#).unwrap();
        std::fs::write(dir.join("batch/b.csv"), "column\nnever-store-me").unwrap();
        std::fs::write(dir.join("batch/c.json"), "never-store-me").unwrap();
        std::fs::write(dir.join("outside.json"), "{}").unwrap();
        let root = Root::open(&dir).unwrap();
        assert!(root.scan("../").is_err());
        let db = tmp.path().join("db");
        let mut s = Studio {
            db: open(db.clone()).await.unwrap(),
            source: Some(Arc::new(root)),
            workers: Arc::new(Semaphore::new(1)),
        };
        let Json(project) = create(
            State(s.clone()),
            Json(NewProject {
                version: native::Version::R4,
                name: "demo".into(),
                folder: "batch".into(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(project["files"], 3);
        let id = project["id"].as_str().unwrap().to_owned();
        let Json(queued) = start(
            State(s.clone()),
            Path(id.clone()),
            Json(Start {
                origin: None,
                validate: false,
            }),
        )
        .await
        .unwrap();
        let run = queued["id"].as_i64().unwrap();
        let path = || Path((id.clone(), run));
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let Json(value) = report(State(s.clone()), path()).await.unwrap();
                match value["run"]["status"].as_str().unwrap() {
                    "complete" => break,
                    "queued" | "running" => tokio::time::sleep(Duration::from_millis(100)).await,
                    status => panic!("Unexpected status {status}"),
                }
            }
        })
        .await
        .unwrap();
        s.db.close().await;
        s.db = open(db).await.unwrap();
        let Json(value) = report(State(s.clone()), path()).await.unwrap();
        assert!(!value.to_string().contains("never-store-me"));
        assert_eq!(value["run"]["summary"]["problems"], 1);
        let graph = json!({"title":"test","nodes":[{"id":"a","type":"block","data":{"kind":"directory","label":"In"}},{"id":"b","type":"block","data":{"kind":"validate","label":"Check"}}],"edges":[{"source":"a","target":"b"}]});
        let body=json!({"format":"fhir-pipeline/frozen-1","topology":json!([[["a","directory"],["b","validate"]],[["a","b",""]]]).to_string(),"settings":{"a":{},"b":{}},"archives":{}}).to_string();
        let settings =
            json!({"body":body,"sha256":format!("{:x}",Sha256::digest(body.as_bytes()))})
                .to_string();
        let save = || {
            save_workflow(
                State(s.clone()),
                Path(id.clone()),
                Json(Workflow {
                    revision: 0,
                    graph: graph.clone(),
                    settings: settings.clone(),
                    frozen: true,
                }),
            )
        };
        let _ = save().await.unwrap();
        assert_eq!(save().await.unwrap_err().0, StatusCode::CONFLICT);
        let play = || {
            replay(
                State(s.clone()),
                Path(id.clone()),
                Json(Replay {
                    revision: 1,
                    snapshot: run,
                    file: 0,
                }),
            )
        };
        let Json(result) = play().await.unwrap();
        assert_eq!(result["valid"], true, "{result}");
        assert_eq!(result["checked"], 1);
        std::fs::write(file, r#"{"resourceType":"Patient","id":"never-store-it"}"#).unwrap();
        assert_eq!(play().await.unwrap_err().0, StatusCode::CONFLICT);
    }
}

#[cfg(test)]
pub fn test_studio() -> Studio {
    Studio {
        db: SqlitePool::connect_lazy("sqlite::memory:").unwrap(),
        source: None,
        workers: Arc::new(Semaphore::new(1)),
    }
}
