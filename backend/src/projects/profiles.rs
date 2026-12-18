//! Local MCP reads metadata and proposes revisioned profile policies. No input values leave the API.
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rmcp::schemars;
use serde::Serialize;
use std::collections::{BTreeSet, HashSet};

const CORE: &str = "hl7.fhir.us.core-6.1.0.tgz";
const MAX: usize = 16 * 1024 * 1024;
fn bad(msg: &str) -> Error {
    error(StatusCode::BAD_REQUEST, msg)
}
fn valid_name(name: &str) -> bool {
    !name.starts_with('.')
        && name.ends_with(".tgz")
        && name.len() <= 160
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
fn read(name: &str) -> Result<Vec<u8>> {
    if name == CORE {
        return Ok(
            include_bytes!("../../../frontend/src/fixtures/hl7.fhir.us.core-6.1.0.tgz").to_vec(),
        );
    }
    let invalid = || bad("Choose a local .tgz from list_ig_profiles (16 MiB maximum).");
    if !valid_name(name) {
        return Err(invalid());
    }
    let path = data_dir().join("igs").join(name);
    let meta = path.symlink_metadata().map_err(|_| invalid())?;
    if !meta.is_file() || meta.len() > MAX as u64 {
        return Err(invalid());
    }
    std::fs::read(path).map_err(|_| invalid())
}
fn pin(name: &str, archives: &mut Value) -> Result<String> {
    if name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit()) && archives[name].is_string()
    {
        return Ok(name.into());
    }
    let bytes = read(name)?;
    let key = format!("{:x}", Sha256::digest(&bytes));
    archives[&key] = json!(STANDARD.encode(bytes));
    Ok(key)
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Catalog {
    #[serde(default)]
    pub fhir_version: native::Version,
    pub package: Option<String>,
    pub resource_type: Option<String>,
    pub offset: Option<usize>,
}
pub async fn catalog(p: Catalog) -> Result<Value> {
    spawn_blocking(move || native::VERSION.sync_scope(p.fhir_version, || catalog_local(p)))
        .await
        .map_err(internal)?
}
fn catalog_local(p: Catalog) -> Result<Value> {
    let Some(name) = p.package else {
        let mut names = BTreeSet::new();
        if p.fhir_version == native::Version::R4 {
            names.insert(CORE.to_string());
        }
        if let Ok(files) = std::fs::read_dir(data_dir().join("igs")) {
            for f in files.flatten() {
                let s = f.file_name().to_string_lossy().into_owned();
                if valid_name(&s) && f.file_type().is_ok_and(|t| t.is_file()) {
                    names.insert(s);
                }
            }
        }
        return Ok(json!({"packages":names,"customFolder":".pipeline-studio/igs"}));
    };
    let mut archives = json!({});
    let hash = pin(&name, &mut archives)?;
    let defs = native::package(&hash, &archives, &mut (64 * 1024 * 1024))
        .map_err(|_| bad("Invalid, incompatible or oversized FHIR package"))?;
    let mut profiles=defs.iter().filter(|d|d["resourceType"]=="StructureDefinition" && d["kind"]=="resource" && d["derivation"]=="constraint" && d["url"].is_string() && p.resource_type.as_ref().is_none_or(|t|d["type"]==**t))
        .map(|d|json!({"type":d["type"],"name":d["name"],"url":d["url"],"base":d["baseDefinition"]})).collect::<Vec<_>>();
    profiles.sort_by_cached_key(|d| d["url"].to_string());
    let start = p.offset.unwrap_or(0).min(profiles.len());
    let end = (start + 100).min(profiles.len());
    Ok(
        json!({"package":name,"hash":hash,"total":profiles.len(),"offset":start,"next":(end<profiles.len()).then_some(end),"profiles":&profiles[start..end]}),
    )
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    pub project: String,
    pub revision: i64,
}
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    id: String,
    label: String,
    #[serde(rename = "type")]
    kind: String,
    profile: String,
    group: String,
    #[serde(default)]
    expression: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    condition: Option<String>,
    #[serde(default = "enabled")]
    enabled: bool,
}
fn enabled() -> bool {
    true
}
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Condition {
    name: String,
    expression: String,
}

fn resolve_rules(policy: &Value, rules: &mut [Rule]) -> Result<()> {
    let mut conditions = std::collections::HashMap::new();
    let valid = |expr: &str| {
        !expr.trim().is_empty()
            && expr.len() <= 8192
            && octofhir_fhirpath::parser::parse_expression(expr.trim()).is_ok()
    };
    for c in policy["conditions"].as_array().into_iter().flatten() {
        let name = c["name"].as_str().unwrap_or_default();
        let expr = c["expression"].as_str().unwrap_or_default();
        if name.is_empty()
            || name.len() > 64
            || !name
                .bytes()
                .enumerate()
                .all(|(i, b)| b == b'_' || b.is_ascii_alphabetic() || (i > 0 && b.is_ascii_digit()))
            || !valid(expr)
            || conditions.insert(name, expr).is_some()
        {
            return Err(bad(
                "Check condition names, uniqueness and FHIRPath syntax.",
            ));
        }
    }
    for rule in rules {
        if let Some(name) = &rule.condition {
            rule.expression = conditions
                .get(name.as_str())
                .ok_or_else(|| bad("Unknown named condition."))?
                .to_string();
        } else if !valid(&rule.expression) {
            return Err(bad("Invalid FHIRPath expression."));
        }
    }
    Ok(())
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Configure {
    pub project: String,
    pub revision: i64,
    pub snapshot: i64,
    pub file: u8,
    pub packages: Vec<String>,
    pub rules: Vec<Rule>,
    pub conditions: Option<Vec<Condition>>,
    pub mode: String,
    pub strict: bool,
    pub declare: Option<bool>,
    #[serde(default)]
    pub save: bool,
}
fn identifiers(graph: &Value) -> Vec<&str> {
    graph["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|n| n["data"]["kind"] == "contract")
        .filter_map(|n| n["id"].as_str())
        .collect()
}
impl Studio {
    pub async fn inspect_contract(&self, p: Inspect) -> Result<Value> {
        let row = sqlx::query(
            "SELECT graph,settings,frozen FROM workflows WHERE project=? AND revision=?",
        )
        .bind(&p.project)
        .bind(p.revision)
        .fetch_optional(&self.db)
        .await
        .map_err(internal)?
        .ok_or_else(missing)?;
        let graph = decode(&row, "graph");
        let config = native::snapshot(&graph, row.get("settings")).map_err(internal)?;
        let contracts=identifiers(&graph).into_iter().map(|id|{
      let state=&config["settings"][id];
      json!({"node":id,"policy":state["policy"],"declare":state["declare"],"fieldsLocked":state.get("contract").is_some()})
    }).collect::<Vec<_>>();
        Ok(
            json!({"revision":p.revision,"frozen":row.get::<bool,_>("frozen"),"contracts":contracts}),
        )
    }
    pub async fn configure_contract(&self, p: Configure) -> Result<Value> {
        let _permit = self
            .workers
            .try_acquire()
            .map_err(|_| bad("Analysis busy. Retry shortly."))?;
        if !(0..=1_000_000).contains(&p.revision)
            || p.packages.len() > 16
            || p.rules.len() > 128
            || p.conditions.as_ref().is_some_and(|v| v.len() > 128)
            || !matches!(p.mode.as_str(), "unique" | "first" | "collect")
        {
            return Err(bad("Check revision, mode, package count and rule count."));
        }
        let mut ids = HashSet::new();
        for r in &p.rules {
            if !ids.insert(&r.id)
                || !matches!(r.group.as_str(), "specific" | "common" | "fallback")
                || [&r.id, &r.label, &r.kind, &r.profile]
                    .iter()
                    .any(|s| s.trim().is_empty() || s.len() > 8192)
            {
                return Err(bad(
                    "Each rule needs a unique id, label, type, profile URL, group and FHIRPath expression.",
                ));
            }
        }
        let row=sqlx::query("SELECT p.root_hash,a.report,w.graph,w.settings,w.frozen FROM projects p JOIN assessments a ON p.id=a.project LEFT JOIN workflows w ON w.project=p.id AND w.revision=? WHERE p.id=? AND a.id=? AND a.status='complete'")
      .bind(p.revision).bind(&p.project).bind(p.snapshot).fetch_optional(&self.db).await.map_err(internal)?.ok_or_else(missing)?;
        let index = usize::from(p.file);
        let (path, bytes) =
            verified_file(self.source.clone().ok_or_else(conflict)?, &row, index).await?;
        let report = decode(&row, "report");
        let file = &report["files"][index];
        let version = native::Version::from_report(&report).map_err(internal)?;
        if !matches!(file["kind"].as_str(), Some("FHIR" | "Bundle")) {
            return Err(bad("Select a FHIR file or Bundle from the assessment."));
        }
        let (graph, encoded) = if p.revision == 0 {
            let (g, s, _) = assembly::build(
                &path,
                &[
                    "directory",
                    "summary",
                    "contract",
                    "transform",
                    "validate",
                    "output",
                ],
            )
            .ok_or_else(|| internal(()))?;
            (g, s)
        } else {
            if row.get::<Option<bool>, _>("frozen") != Some(false) {
                return Err(bad("Select an existing draft revision."));
            }
            (decode(&row, "graph"), row.get::<String, _>("settings"))
        };
        let mut config = native::snapshot(&graph, &encoded).map_err(internal)?;
        let chain =
            native::branch(&graph, &path).map_err(|_| bad("File is not bound to this branch."))?;
        let mut targets = chain.iter().filter(|n| n["data"]["kind"] == "contract");
        let id = targets
            .next()
            .and_then(|n| n["id"].as_str())
            .ok_or_else(|| bad("Add a Data contract block to the selected branch first."))?
            .to_owned();
        if targets.next().is_some()
            || chain.iter().take_while(|n| n["id"] != id).any(|n| {
                !matches!(
                    n["data"]["kind"].as_str(),
                    Some("input" | "directory" | "summary")
                )
            })
        {
            return Err(bad(
                "Use one Data contract directly after source or analysis.",
            ));
        }
        let validate_node = chain
            .iter()
            .rev()
            .find(|n| n["data"]["kind"] == "validate")
            .and_then(|n| n["id"].as_str())
            .unwrap_or(&id)
            .to_owned();
        let node = id.clone();
        let input = path.clone();
        let prepare = move || -> Result<_> {
            if !config["archives"].is_object() {
                return Err(bad("Invalid package archive store."));
            }
            let archives = &mut config["archives"];
            let mut keys = Vec::new();
            for name in p.packages {
                let hash = pin(&name, archives)?;
                if !keys.contains(&hash) {
                    keys.push(hash)
                }
                if archives.as_object().is_none_or(|a| {
                    a.values()
                        .map(|v| v.as_str().map_or(0, str::len))
                        .sum::<usize>()
                        > 24 * 1024 * 1024
                }) {
                    return Err(bad("Pinned packages exceed the draft size limit."));
                }
            }
            let state = &mut config["settings"][&node];
            let mut policy = state
                .get("policy")
                .cloned()
                .unwrap_or_else(|| json!({"derived":[],"conditions":[]}));
            policy["packages"] = json!(keys);
            policy["mode"] = json!(p.mode);
            policy["strict"] = json!(p.strict);
            if let Some(conditions) = p.conditions {
                policy["conditions"] = json!(conditions);
            }
            let mut rules = p.rules;
            resolve_rules(&policy, &mut rules)?;
            policy["rules"] = json!(rules);
            state["policy"] = policy.clone();
            if let Some(declare) = p.declare {
                state["declare"] = json!(declare)
            }
            let result = tokio::runtime::Handle::current()
            .block_on(native::inspect_policy(&input,&bytes,&policy,&config["archives"]))
            .map_err(|_|bad("Check package dependencies, profile type, canonical URL and boolean FHIRPath expressions."))?;
            let body = config.to_string();
            let encoded =
                json!({"sha256":format!("{:x}",Sha256::digest(body.as_bytes())),"body":body})
                    .to_string();
            Ok((policy, result, encoded))
        };
        let (policy, mut preview, encoded) =
            spawn_blocking(move || native::VERSION.sync_scope(version, prepare))
                .await
                .map_err(internal)??;
        let base = preview
            .as_object_mut()
            .unwrap()
            .remove("base")
            .ok_or_else(missing)?;
        let file = &base;
        let mut output = json!({"revision":p.revision,"saved":false,"node":id,"base":{"byType":file["byType"],"fhirVersion":version,"findings":file["findings"],"affected":file["affected"],"checked":file["checked"],"errors":file["errors"],"warnings":file["warnings"]},"profiles":preview,"packages":policy["packages"]});
        if !p.save {
            return Ok(output);
        }
        let next = p.revision + 1;
        let mut tx = self.db.begin().await.map_err(internal)?;
        let saved=sqlx::query("INSERT OR IGNORE INTO workflows(project,revision,graph,settings,frozen) SELECT id,?,?,?,0 FROM projects WHERE id=? AND (SELECT COALESCE(max(revision),0) FROM workflows WHERE project=?)=? AND NOT EXISTS(SELECT 1 FROM broadcasts WHERE project=? AND state='running')")
       .bind(next).bind(graph.to_string()).bind(encoded).bind(&p.project).bind(&p.project).bind(p.revision).bind(&p.project).execute(&mut *tx).await.map_err(internal)?;
        if saved.rows_affected() != 1 {
            return Err(error(
                StatusCode::CONFLICT,
                "Draft changed or preview running. Check list_versions.",
            ));
        }
        let trace = uuid::Uuid::new_v4().to_string();
        let time = chrono::Utc::now().timestamp_millis();
        let mut steps=graph["nodes"].as_array().ok_or_else(missing)?.iter().map(|n|json!({"node":n["id"],"title":n["data"]["label"],"detail":"Draft block","error":false})).collect::<Vec<_>>();
        steps.push(json!({
            "node":validate_node, "title":format!("Input · FHIR {}",version.label()),
            "detail":format!("{} checked · {} errors · {} warnings",file["checked"],file["errors"],file["warnings"]),
            "error":file["errors"]!=0
        }));
        let mut routes = vec![];
        for (rule, counts) in policy["rules"]
            .as_array()
            .into_iter()
            .flatten()
            .zip(preview["rules"].as_array().into_iter().flatten())
        {
            if rule["enabled"] == false {
                continue;
            }
            let slug = rule["profile"]
                .as_str()
                .unwrap_or_default()
                .rsplit('/')
                .next()
                .unwrap_or_default();
            let title = format!(
                "{} · {} assigned · {} failed",
                slug, counts["assigned"], counts["failed"]
            );
            steps.push(json!({
                "node":id,"title":title,
                "detail":format!("{} matched · {} assigned · {}",counts["matched"],counts["assigned"],rule["expression"].as_str().unwrap_or_default()),
                "error":counts["failed"]!=0
            }));
            routes.push(
                json!({"id":rule["id"],"matched":counts["matched"],"profile":rule["profile"],"expression":rule["expression"],"assigned":counts["assigned"],"failed":counts["failed"]}),
            );
        }
        let resources = &preview["resources"];
        let issues = preview["errors"] != 0 || file["errors"] != 0;
        let state = if issues
            || resources["checked"] == 0
            || resources["unmatched"] != 0
            || preview["warnings"] != 0
            || file["warnings"] != 0
        {
            "review"
        } else {
            "passed"
        };
        steps.push(json!({
            "node":validate_node, "title":format!("Input validation · {} + IG",version.label()),
            "detail":format!("{} base errors · {} profile and routing errors · {} IG warnings",file["errors"],preview["errors"],preview["warnings"]),
            "error":issues
        }));
        let routing = json!({"node":validate_node,"guides":preview["guides"],"owners":preview["owners"],"base":output["base"],"resources":resources,
            "routes":routes,"findings":preview["findings"],"errors":preview["errors"],"warnings":preview["warnings"]});
        let frame = json!({"id":trace,"project":p.project,"revision":next,"snapshot":p.snapshot,
            "file":index,"path":path,"updated":time,"started":time,"state":state,
            "assembly":true,"graph":graph,"steps":steps,"routing":routing});
        sqlx::query("INSERT INTO broadcasts(id,project,snapshot,revision,state,updated,frame) VALUES(?,?,?,?,?,?,?)")
            .bind(&trace).bind(&p.project).bind(p.snapshot).bind(next).bind(state)
            .bind(time).bind(frame.to_string()).execute(&mut *tx).await.map_err(internal)?;
        tx.commit().await.map_err(internal)?;
        output["saved"] = json!(true);
        output["revision"] = json!(next);
        output["trace"] = json!(trace);
        output["studioPath"] = json!(format!(
            "/?project={}&editor&run={}&file={}&version={}&contractType=",
            p.project, p.snapshot, index, next
        ));
        Ok(output)
    }
}

#[cfg(test)]
#[tokio::test]
async fn preview_save_and_reuse_pinned_contract() {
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
    let report = json!({"files":[{"path":"a.json","hash":format!("{:x}",Sha256::digest(data)),"size":data.len(),"kind":"FHIR","checked":1,"errors":0,"warnings":0}]});
    sqlx::query(
        "INSERT INTO assessments(project,status,report,origin) VALUES ('p','complete',?,'studio')",
    )
    .bind(report.to_string())
    .execute(&s.db)
    .await
    .unwrap();

    assert!(!valid_name("../unsafe.tgz"));
    let catalog = catalog_local(Catalog {
        fhir_version: native::Version::R4,
        package: Some(CORE.into()),
        resource_type: Some("Patient".into()),
        offset: None,
    })
    .unwrap();
    let mut params = json!({
        "project":"p","revision":0,"snapshot":1,"file":0,"packages":[CORE],
        "conditions":[{"name":"dated","expression":"birthDate.exists()"}],
        "rules":[{"id":"date","type":"Patient","label":"Dated patients","group":"specific",
        "profile":"http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient","condition":"dated"}],
        "mode":"unique","strict":true
    });
    let request = |data: &Value| serde_json::from_value::<Configure>(data.clone()).unwrap();
    let preview = s.configure_contract(request(&params)).await.unwrap();
    assert_eq!(preview["saved"], false);
    assert_eq!(preview["profiles"]["rules"][0]["matched"], 1);
    assert!(!preview.to_string().contains("2000-02-29"));
    params["save"] = json!(true);
    let saved = s.configure_contract(request(&params)).await.unwrap();
    assert_eq!(saved["revision"], 1);
    let row = sqlx::query("SELECT state,frame FROM broadcasts WHERE project='p'")
        .fetch_one(&s.db)
        .await
        .unwrap();
    assert_eq!(row.get::<String, _>("state"), "review");
    let frame = decode(&row, "frame");
    assert_eq!(frame["routing"]["resources"]["failed"], 1);
    assert_eq!(frame["routing"]["node"], "validate");
    assert!(s.configure_contract(request(&params)).await.is_err());
    let inspected = s
        .inspect_contract(Inspect {
            project: "p".into(),
            revision: 1,
        })
        .await
        .unwrap();
    let policy = &inspected["contracts"][0]["policy"];
    assert_eq!(policy["packages"][0], catalog["hash"]);
    assert_eq!(policy["rules"][0]["expression"], "birthDate.exists()");
    params["revision"] = json!(1);
    params["save"] = json!(false);
    params["packages"] = policy["packages"].clone();
    params.as_object_mut().unwrap().remove("conditions");
    assert_eq!(
        s.configure_contract(request(&params)).await.unwrap()["profiles"],
        preview["profiles"]
    );
    params["rules"][0]["condition"] = json!("unknown");
    assert!(s.configure_contract(request(&params)).await.is_err());
    params["rules"] = policy["rules"].clone();
    std::fs::write(&file, b"{}").unwrap();
    assert!(s.configure_contract(request(&params)).await.is_err());
}
