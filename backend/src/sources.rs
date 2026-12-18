//! Read-only access to JSON under an explicitly selected directory.
use axum::{
    Json, Router,
    extract::{Query, State, rejection::QueryRejection},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::get,
};
use cap_std::{ambient_authority, fs::Dir};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::task::spawn_blocking;

const MAX_BYTES: u64 = 16 * 1024 * 1024;
const DEPTH: usize = 8;
const MAX_SCAN_FILES: usize = 256;
const MAX_SCAN_BYTES: u64 = 64 * 1024 * 1024;

pub(crate) struct Root {
    pub(crate) key: String,
    directory: String,
    dir: Dir,
}

impl Root {
    pub(crate) fn open(path: &Path) -> std::io::Result<Self> {
        Ok(Self {
            key: {
                use sha2::{Digest, Sha256};
                format!(
                    "{:x}",
                    Sha256::digest(path.canonicalize()?.as_os_str().as_encoded_bytes())
                )
            },
            dir: Dir::open_ambient_dir(path, ambient_authority())?,
            directory: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        })
    }
}

pub(crate) type Source = Option<Arc<Root>>;
type Error = (StatusCode, Json<Value>);

fn err(status: StatusCode, message: &str) -> Error {
    (status, Json(json!({"error":message})))
}
fn not_found(_: std::io::Error) -> Error {
    err(StatusCode::NOT_FOUND, "Source not found or unreadable")
}

pub fn router() -> (Router, Source) {
    let mut args = env::args_os().skip(1);
    let path = if args.any(|arg| arg == "--source-dir") {
        Some(
            args.next()
                .expect("Expected a directory after --source-dir"),
        )
    } else {
        env::var_os("FHIR_SOURCE_DIR")
    };
    let root = path
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .map(|path| {
            let root = Root::open(&path)
                .unwrap_or_else(|e| panic!("Cannot open source directory {}: {e}", path.display()));
            println!("Serving JSON sources from {}", path.display());
            Arc::new(root)
        });
    (routes(root.clone()), root)
}

fn routes(root: Source) -> Router {
    Router::new()
        .route("/api/sources", get(list))
        .route("/api/sources/file", get(read))
        .route("/api/sources/summary", get(summary))
        .route("/api/sources/completeness", get(completeness))
        .with_state(root)
}

#[derive(Serialize)]
pub(crate) struct FileInfo {
    pub path: String,
    pub size: u64,
}

fn visible(segment: &str) -> bool {
    !segment.is_empty() && !segment.starts_with('.') && !segment.contains(['\\', ':', '\0'])
}

fn is_json(name: &str) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
}

fn collect(
    dir: &Dir,
    prefix: &str,
    depth: usize,
    budget: &mut usize,
    files: &mut Vec<FileInfo>,
    extended: bool,
) -> Result<(), Error> {
    for entry in dir.entries().map_err(not_found)? {
        *budget = budget.checked_sub(1).ok_or_else(|| {
            err(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Source directory exceeds 10000 entries",
            )
        })?;
        let entry = entry.map_err(not_found)?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !visible(&name) {
            continue;
        }
        let kind = entry.file_type().map_err(not_found)?;
        let path = format!("{prefix}{name}");
        if kind.is_dir() && depth < DEPTH {
            collect(
                &dir.open_dir(name).map_err(not_found)?,
                &format!("{path}/"),
                depth + 1,
                budget,
                files,
                extended,
            )?;
        } else if kind.is_file()
            && (is_json(&name)
                || (extended
                    && matches!(
                        name.rsplit_once('.')
                            .map(|(_, ext)| ext.to_ascii_lowercase())
                            .as_deref(),
                        Some("jsonl" | "ndjson" | "csv" | "tsv")
                    )))
        {
            files.push(FileInfo {
                path,
                size: entry.metadata().map_err(not_found)?.len(),
            });
        }
    }
    Ok(())
}

fn file_list(root: &Root) -> Result<Vec<FileInfo>, Error> {
    let mut files = Vec::new();
    collect(&root.dir, "", 0, &mut 10000, &mut files, false)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

async fn list(State(root): State<Source>) -> Result<impl IntoResponse, Error> {
    let files = spawn_blocking({
        let root = root.clone();
        move || root.as_deref().map(file_list).transpose()
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Cannot list sources"))??
    .unwrap_or_default();
    let result = Json(json!({
        "configured":root.is_some(),
        "directory":root.as_ref().map(|r|&r.directory),
        "files":files
    }));
    Ok(([(header::CACHE_CONTROL, "no-store")], result))
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Analysis {
    resource_types: BTreeMap<String, usize>,
    records: usize,
    entries: usize,
    fields: BTreeSet<String>,
    fields_truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl Analysis {
    fn visit(&mut self, path: &str, value: &Value) {
        let kind = match value {
            Value::Null => "null",
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::String(_) => "string",
            Value::Array(_) => "array",
            Value::Object(_) => "object",
        };
        if path.len() <= 256 {
            let field = format!("{path} · {kind}");
            if self.fields.len() < 100 {
                self.fields.insert(field);
            } else if !self.fields.contains(&field) {
                self.fields_truncated = true;
            }
        } else {
            self.fields_truncated = true;
        }
        match value {
            Value::Array(items) => {
                let next = format!("{path}[]");
                for item in items {
                    self.visit(&next, item);
                }
            }
            Value::Object(object) => {
                if let Some(t) = object.get("resourceType").and_then(Value::as_str)
                    && t.len() <= 64
                    && t.starts_with(|ch: char| ch.is_ascii_uppercase())
                    && t.bytes().all(|c| c.is_ascii_alphanumeric())
                {
                    if t == "Bundle" {
                        self.entries += object
                            .get("entry")
                            .and_then(Value::as_array)
                            .map_or(0, Vec::len);
                    }
                    *self.resource_types.entry(t.to_owned()).or_default() += 1;
                }
                for (key, item) in object {
                    if path.len() + key.len() > 256 {
                        self.fields_truncated = true;
                        continue;
                    }
                    self.visit(&format!("{path}.{key}"), item);
                }
            }
            _ => {}
        }
    }
}

fn directory_summary(root: &Root) -> Result<Value, Error> {
    let mut files = Vec::new();
    let mut skipped = 0;
    let mut remaining = MAX_SCAN_BYTES;
    for (index, file) in file_list(root)?.into_iter().enumerate() {
        let mut info = Analysis::default();
        if index >= MAX_SCAN_FILES || file.size > remaining {
            info.error = Some("Skipped: summary limit (256 files, 64 MiB)".into());
        } else if file.size > MAX_BYTES {
            info.error = Some("Skipped: JSON source exceeds 16 MiB".into());
        } else {
            remaining -= file.size;
            match read_json(&root.dir, &file.path) {
                Ok((_, value)) => {
                    info.records = value.as_array().map_or(1, Vec::len);
                    info.visit("$", &value);
                }
                Err((status, _)) => {
                    info.error = Some(
                        if status == StatusCode::UNPROCESSABLE_ENTITY {
                            "Invalid JSON"
                        } else {
                            "Cannot read JSON file"
                        }
                        .into(),
                    );
                }
            }
        }
        if info.error.is_some() {
            skipped += 1;
        }
        let mut details = json!(info);
        details["path"] = Value::String(file.path);
        details["size"] = json!(file.size);
        files.push(details);
    }
    Ok(json!({"directory":root.directory,"files":files,"skipped":skipped}))
}

async fn summary(State(root): State<Source>) -> Result<impl IntoResponse, Error> {
    let root =
        root.ok_or_else(|| err(StatusCode::NOT_FOUND, "Source directory is not configured"))?;
    let result = spawn_blocking(move || directory_summary(&root))
        .await
        .map_err(|_| {
            err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Cannot summarize sources",
            )
        })??;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(result)))
}

#[derive(Deserialize)]
struct Request {
    path: String,
}

fn read_json(root: &Dir, path: &str) -> Result<(Vec<u8>, Value), Error> {
    if !is_json(path) || !path.split('/').all(visible) || path.matches('/').count() > DEPTH {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "Expected a relative JSON file path",
        ));
    }
    let mut bytes = read_bytes(root, path)?;
    // Keep the original numeric literals and whitespace.
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        bytes.drain(..3);
    }
    let parsed = serde_json::from_slice::<Value>(&bytes)
        .map_err(|_| err(StatusCode::UNPROCESSABLE_ENTITY, "Invalid JSON"))?;
    Ok((bytes, parsed))
}
fn read_bytes(root: &Dir, path: &str) -> Result<Vec<u8>, Error> {
    // Reject symlinks in all components. Capability-relative operations also
    // confine open() to the root if a component changes after this check.
    let mut current = PathBuf::new();
    for part in path.split('/') {
        current.push(part);
        let meta = root.symlink_metadata(&current).map_err(not_found)?;
        if !meta.is_file() && !meta.is_dir() {
            return Err(err(StatusCode::NOT_FOUND, "Source is not a regular file"));
        }
    }
    let mut bytes = Vec::new();
    let file = root.open(path).map_err(not_found)?;
    let meta = file.metadata().map_err(not_found)?;
    if !meta.is_file() {
        return Err(err(StatusCode::NOT_FOUND, "Source is not a regular file"));
    }
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(not_found)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "JSON source exceeds 16 MiB",
        ));
    }
    Ok(bytes)
}

impl Root {
    pub(crate) fn scan(&self, folder: &str) -> Result<Vec<FileInfo>, Error> {
        if !folder.is_empty()
            && (!folder.split('/').all(visible) || folder.split('/').count() > DEPTH)
        {
            return Err(err(StatusCode::BAD_REQUEST, "Invalid relative folder"));
        }
        let mut dir = self.dir.try_clone().map_err(not_found)?;
        if !folder.is_empty() {
            for part in folder.split('/') {
                if !dir.symlink_metadata(part).map_err(not_found)?.is_dir() {
                    return Err(err(StatusCode::NOT_FOUND, "Not a directory"));
                }
                dir = dir.open_dir(part).map_err(not_found)?;
            }
        }
        let mut files = Vec::new();
        let prefix = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        collect(
            &dir,
            &prefix,
            folder.split('/').filter(|s| !s.is_empty()).count(),
            &mut 10000,
            &mut files,
            true,
        )?;
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(files)
    }
    // Only called for a path from scan().
    pub(crate) fn bytes(&self, file: &FileInfo) -> Result<Vec<u8>, Error> {
        read_bytes(&self.dir, &file.path)
    }
}
async fn read(
    State(root): State<Source>,
    query: Result<Query<Request>, QueryRejection>,
) -> Result<impl IntoResponse, Error> {
    let root =
        root.ok_or_else(|| err(StatusCode::NOT_FOUND, "Source directory is not configured"))?;
    let Query(Request { path }) =
        query.map_err(|_| err(StatusCode::BAD_REQUEST, "Expected path query parameter"))?;
    let (bytes, _) = spawn_blocking(move || read_json(&root.dir, &path))
        .await
        .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Cannot read source"))??;
    Ok((
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    ))
}

const PATIENT_FIELDS: &[&str] = &[
    "id",
    "meta",
    "implicitRules",
    "language",
    "text",
    "contained",
    "extension",
    "modifierExtension",
    "identifier",
    "identifier.system",
    "identifier.value",
    "active",
    "name",
    "name.family",
    "name.given",
    "telecom",
    "telecom.system",
    "telecom.value",
    "gender",
    "birthDate",
    "deceasedBoolean",
    "deceasedDateTime",
    "address",
    "address.line",
    "address.city",
    "address.state",
    "address.postalCode",
    "address.country",
    "maritalStatus",
    "multipleBirthBoolean",
    "multipleBirthInteger",
    "photo",
    "contact",
    "communication",
    "generalPractitioner",
    "managingOrganization",
    "link",
];

// Resolve field types from the embedded R4 schema, never from example literals.
fn schema_type(kind: &str, path: &str) -> Option<String> {
    let schemas = octofhir_fhirschema::get_schemas(octofhir_fhirschema::FhirVersion::R4);
    let mut schema = schemas.get(kind)?;
    let mut nested = None;
    let mut parts = path.split('.').peekable();
    while let Some(part) = parts.next() {
        let element = loop {
            if let Some(e) = nested
                .take()
                .or(schema.elements.as_ref())
                .and_then(|m| m.get(part))
            {
                break e;
            }
            let base = schema.base.as_deref()?.rsplit('/').next()?;
            schema = schemas.get(base)?;
        };
        let t = element.type_name.as_deref().unwrap_or("BackboneElement");
        if parts.peek().is_none() {
            return Some(if element.array == Some(true) {
                format!("{t}[]")
            } else {
                t.into()
            });
        }
        nested = element.elements.as_ref();
        schema = schemas.get(t)?;
    }
    None
}

const BUCKET_SIZE: usize = 500;

#[derive(Default)]
pub(crate) struct FieldQuality {
    observed: BTreeSet<&'static str>,
    nulls: RecordCount,
    blank: RecordCount,
    empty_arrays: RecordCount,
}

#[derive(Default)]
struct RecordCount {
    last: usize,
    total: usize,
}

impl RecordCount {
    fn add(&mut self, record: usize) {
        if self.last != record {
            self.last = record;
            self.total += 1;
        }
    }
}

impl FieldQuality {
    // The record is one-based. Count each kind of gap once per record,
    // even when another occurrence of this field has a populated value.
    pub(crate) fn observe(
        &mut self,
        value: &Value,
        record: usize,
        array_item: bool,
    ) -> &'static str {
        let kind = match value {
            Value::Null => {
                self.nulls.add(record);
                "null"
            }
            Value::String(s) => {
                if s.trim().is_empty() {
                    self.blank.add(record);
                }
                "string"
            }
            Value::Array(items) => {
                if items.is_empty() {
                    self.empty_arrays.add(record);
                }
                "array"
            }
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::Object(_) => "object",
        };
        if !array_item {
            self.observed.insert(kind);
        }
        kind
    }

    pub(crate) fn summary(&self) -> Value {
        json!({"observed":self.observed,"nulls":self.nulls.total,"blank":self.blank.total,"emptyArrays":self.empty_arrays.total})
    }
}

#[derive(Default)]
struct FieldCount {
    quality: FieldQuality,
    present: usize,
    last_record: usize,
    buckets: Vec<u16>,
}

#[derive(Default)]
struct Coverage {
    total: usize,
    fields: BTreeMap<String, FieldCount>,
    truncated: bool,
}

impl Coverage {
    fn add(&mut self, t: &str, resource: &serde_json::Map<String, Value>) {
        if self.total == 0 && t == "Patient" {
            for path in PATIENT_FIELDS {
                self.fields
                    .insert((*path).to_owned(), FieldCount::default());
            }
        }
        self.total += 1;
        for (key, value) in resource {
            if key == "resourceType" || (t == "Bundle" && key == "entry") {
                continue;
            }
            if key.len() > 160 {
                self.truncated = true;
                continue;
            }
            self.visit(&mut key.clone(), value, false);
        }
    }

    // Repeated arrays share a field path. A record contributes at most once
    // to each numerator, even across nested arrays and duplicate values.
    fn visit(&mut self, path: &mut String, value: &Value, array_item: bool) -> bool {
        let mut present = false;
        match value {
            Value::Null => {}
            Value::String(s) => present = !s.trim().is_empty(),
            Value::Bool(_) | Value::Number(_) => present = true,
            Value::Array(items) => {
                for item in items {
                    present |= self.visit(path, item, true);
                }
            }
            Value::Object(obj) => {
                for (key, item) in obj {
                    let len = path.len();
                    if len + 1 + key.len() > 160 {
                        self.truncated = true;
                        continue;
                    }
                    path.push('.');
                    path.push_str(key);
                    present |= self.visit(path, item, false);
                    path.truncate(len);
                }
            }
        }
        let count = if let Some(c) = self.fields.get_mut(path.as_str()) {
            c
        } else if self.fields.len() < 256 {
            self.fields.entry(path.clone()).or_default()
        } else {
            self.truncated = true;
            return present;
        };
        count.quality.observe(value, self.total, array_item);
        if present && count.last_record != self.total {
            count.present += 1;
            count.last_record = self.total;
            let bucket = (self.total - 1) / BUCKET_SIZE;
            count.buckets.resize(bucket + 1, 0);
            count.buckets[bucket] += 1;
        }
        present
    }
}

#[derive(Default)]
struct Report {
    groups: BTreeMap<String, Coverage>,
    records: usize,
    skipped: usize,
    truncated: bool,
}

impl Report {
    fn collect(&mut self, value: &Value) {
        match value {
            Value::Object(obj) => {
                if let Some(t) = obj.get("resourceType").and_then(Value::as_str)
                    && t.len() <= 64
                    && t.starts_with(|ch: char| ch.is_ascii_uppercase())
                    && t.bytes().all(|c| c.is_ascii_alphanumeric())
                {
                    if self.records < 250_000
                        && (self.groups.len() < 64 || self.groups.contains_key(t))
                    {
                        self.records += 1;
                        self.groups.entry(t.to_owned()).or_default().add(t, obj);
                    } else {
                        self.truncated = true;
                    }
                }
                for child in obj.values() {
                    self.collect(child)
                }
            }
            Value::Array(items) => {
                for item in items {
                    self.collect(item)
                }
            }
            _ => {}
        }
    }

    fn run(root: &Root, path: Option<String>) -> Result<Value, Error> {
        let mut report = Self::default();
        if let Some(path) = path {
            let (_, value) = read_json(&root.dir, &path)?;
            report.collect(&value);
        } else {
            let mut remaining = MAX_SCAN_BYTES;
            for (index, file) in file_list(root)?.into_iter().enumerate() {
                if index >= MAX_SCAN_FILES || file.size > MAX_BYTES || file.size > remaining {
                    report.skipped += 1;
                    continue;
                }
                remaining -= file.size;
                match read_json(&root.dir, &file.path) {
                    Ok((_, value)) => report.collect(&value),
                    Err(_) => report.skipped += 1,
                }
            }
        }
        Ok(report.finish())
    }
    fn finish(self) -> Value {
        let mut report = self;
        let mut groups = Vec::new();
        for (t, group) in report.groups {
            report.truncated |= group.truncated;
            let fields = group
                .fields
                .into_iter()
                .map(|(path, mut count)| {
                    count.buckets.resize(group.total.div_ceil(BUCKET_SIZE), 0);
                    json!({"path":path,"present":count.present,"buckets":count.buckets,"schemaType":schema_type(&t,&path),"quality":count.quality.summary()})
                })
                .collect::<Vec<_>>();
            groups.push(
                json!({"type":t,"total":group.total,"bucketSize":BUCKET_SIZE,"fields":fields}),
            );
        }
        json!({"groups":groups,"skipped":report.skipped,"truncated":report.truncated})
    }
}

#[derive(Deserialize)]
struct Scope {
    path: Option<String>,
}

async fn completeness(
    State(root): State<Source>,
    query: Result<Query<Scope>, QueryRejection>,
) -> Result<impl IntoResponse, Error> {
    let root =
        root.ok_or_else(|| err(StatusCode::NOT_FOUND, "Source directory is not configured"))?;
    let Query(Scope { path }) =
        query.map_err(|_| err(StatusCode::BAD_REQUEST, "Invalid path query"))?;
    let report = spawn_blocking(move || Report::run(&root, path))
        .await
        .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Cannot analyze sources"))??;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(report)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, to_bytes};
    use std::fs;
    use tower::ServiceExt;

    async fn request(app: &Router, path: &str) -> (StatusCode, Value) {
        let response = app
            .clone()
            .oneshot(axum::http::Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 65536).await.unwrap();
        let value = serde_json::from_slice::<Value>(&bytes).unwrap();
        if !status.is_success() {
            assert!(value["error"].is_string())
        }
        (status, value)
    }

    #[tokio::test]
    async fn no_directory_by_default() {
        let app = routes(None);
        assert_eq!(
            request(&app, "/api/sources").await.1,
            json!({"configured":false,"directory":null,"files":[]})
        );
        assert_eq!(
            request(&app, "/api/sources/file?path=foo.json").await.0,
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn list_and_read_only_visible_regular_json() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("input");
        fs::create_dir_all(path.join("nested")).unwrap();
        fs::write(path.join("nested/example 1.JSON"), "[1,2]").unwrap();
        fs::write(path.join(".secret.json"), "42").unwrap();
        fs::write(path.join("notes.txt"), "42").unwrap();
        fs::write(temp.path().join("outside.json"), "42").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(temp.path(), path.join("link")).unwrap();
        let app = routes(Some(Arc::new(Root::open(&path).unwrap())));
        assert_eq!(
            request(&app, "/api/sources").await.1,
            json!({"configured":true,"directory":"input","files":[{"path":"nested/example 1.JSON","size":5}]})
        );
        assert_eq!(
            request(&app, "/api/sources/file?path=nested%2Fexample%201.JSON")
                .await
                .1,
            json!([1, 2])
        );
        for file in [
            "%2e%2e%2Foutside.json",
            "/outside.json",
            "link/outside.json",
            ".secret.json",
            "notes.txt",
            "missing.json",
        ] {
            assert!(
                request(&app, &format!("/api/sources/file?path={file}"))
                    .await
                    .0
                    .is_client_error()
            );
        }
        fs::write(path.join("bad.json"), "{").unwrap();
        assert_eq!(
            request(&app, "/api/sources/file?path=bad.json").await.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        fs::File::create(path.join("big.json"))
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        assert_eq!(
            request(&app, "/api/sources/file?path=big.json").await.0,
            StatusCode::PAYLOAD_TOO_LARGE
        );
    }

    #[tokio::test]
    async fn summary_has_counts_and_paths_without_data_values() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path();
        fs::write(path.join("a.json"),json!([
            {"resourceType":"Bundle","entry":[
                {"resource":{"resourceType":"Patient","birthDate":"1990-05-14"}},
                {"resource":{"resourceType":"Bundle","entry":[{"resource":{"resourceType":"Observation"}}]}}
            ]},
            {"person":{"dob":"2001-10-10"}}
        ]).to_string()).unwrap();
        fs::write(path.join("b.json"), "{").unwrap();
        fs::File::create(path.join("c.json"))
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        let app = routes(Some(Arc::new(Root::open(path).unwrap())));
        let (status, value) = request(&app, "/api/sources/summary").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(value["skipped"], 2);
        let a = &value["files"][0];
        assert_eq!(a["records"], 2);
        assert_eq!(a["entries"], 3);
        assert_eq!(
            a["resourceTypes"],
            json!({"Bundle":2,"Patient":1,"Observation":1})
        );
        assert!(
            a["fields"]
                .as_array()
                .unwrap()
                .contains(&json!("$[].person.dob · string"))
        );
        assert!(!value.to_string().contains("1990-05-14"));
        assert!(!value.to_string().contains("2001-10-10"));
        assert_eq!(value["files"][1]["error"], "Invalid JSON");
        assert!(value["files"][2]["error"].is_string());
    }

    #[tokio::test]
    async fn completeness_counts_repeated_fields_once_per_resource() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path();
        fs::write(path.join("a.json"),json!({"resourceType":"Bundle","entry":[
            {"resource":{"resourceType":"Patient","birthDate":"1990-01-01","active":false,"name":[{"given":["A","B"]},{"given":["C"]}]}},
            {"resource":{"resourceType":"Patient","birthDate":"  ","active":null,"name":[{"given":[null,""]}],"telecom":[],"multipleBirthInteger":0,"address":{}}},
        ]}).to_string()).unwrap();
        fs::write(path.join("b.json"), r#"{"resourceType":"Patient"}"#).unwrap();
        fs::write(path.join("c.json"), "{").unwrap();
        let app = routes(Some(Arc::new(Root::open(path).unwrap())));
        let (status, report) = request(&app, "/api/sources/completeness?path=a.json").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(report["skipped"], 0);
        assert_eq!(report["groups"][0]["fields"], json!([]));
        let group = &report["groups"][1];
        assert_eq!(group["type"], "Patient");
        assert_eq!(group["total"], 2);
        for (path, expected) in [
            ("name.given", 1),
            ("name", 1),
            ("birthDate", 1),
            ("active", 1),
            ("gender", 0),
            ("telecom", 0),
            ("address", 0),
            ("multipleBirthInteger", 1),
        ] {
            assert!(
                group["fields"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|field| field["path"] == path
                        && field["present"] == expected
                        && field["buckets"] == json!([expected])),
                "bad count for {path}"
            );
        }
        assert_eq!(schema_type("Patient", "birthDate").as_deref(), Some("date"));
        assert_eq!(
            schema_type("Patient", "name.given").as_deref(),
            Some("string[]")
        );
        let (_, all) = request(&app, "/api/sources/completeness").await;
        assert_eq!(all["groups"][1]["total"], 3);
        assert_eq!(all["skipped"], 1);
    }

    #[test]
    fn gap_counts_ignore_repetition_and_never_store_literals() {
        let groups = coverage(&json!([
            {"resourceType":"Patient","name":[{"given":[null,null,"  ","secret"]},{"given":[]}]},
            {"resourceType":"Patient","name":[{"given":null}]}
        ]));
        let field = groups[0]["fields"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == "name.given")
            .unwrap();
        assert_eq!(field["present"], 1);
        assert_eq!(
            field["quality"],
            json!({"observed":["array","null"],"blank":1,"nulls":2,"emptyArrays":1})
        );
        assert!(!groups.to_string().contains("secret"));
    }

    #[test]
    fn ten_thousand_bundle_entries() {
        let mut report = Report::default();
        let entries = (0..10000)
            .map(|i| {
                if i % 2 == 0 {
                    json!({"resource":{"resourceType":"Patient","birthDate":"1990-01-01"}})
                } else {
                    json!({"resource":{"resourceType":"Patient"}})
                }
            })
            .collect::<Vec<_>>();
        let mut bundle = json!({"resourceType":"Bundle"});
        bundle["entry"] = Value::Array(entries);
        report.collect(&bundle);
        let patients = &report.groups["Patient"];
        assert_eq!(patients.total, 10000);
        assert_eq!(patients.fields["birthDate"].present, 5000);
        assert_eq!(patients.fields["birthDate"].buckets, vec![250; 20]);
    }
}

pub(crate) fn coverage(input: &Value) -> Value {
    let mut report = Report::default();
    report.collect(input);
    report.finish()["groups"].take()
}
