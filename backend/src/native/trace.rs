use super::*;
use sqlx::SqlitePool;
use tokio::time::{Duration, sleep};

#[derive(Default)]
pub struct Trace {
    db: Option<SqlitePool>,
    pub frame: Value,
    pub draft: Value,
    pub last: String,
    pub problem: &'static str,
    pace: u64,
}
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
impl Trace {
    pub fn live(db: SqlitePool, args: &Value, path: &str, graph: &Value) -> Result<Self> {
        let draft = args["draft"].clone();
        let pace = args["paceMs"].as_u64().unwrap_or(950);
        ensure!(pace <= 2000);
        if !draft.is_null() {
            let code = text(&draft["map"]).trim();
            let decisions = list(&draft["decisions"]);
            ensure!(
                code.len() <= 65536
                    && (code.starts_with("map ") || code.starts_with("///"))
                    && decisions.len() <= 64
                    && decisions.iter().any(|d| d["action"] == "change")
            );
            for d in decisions {
                ensure!(
                    text(&d["needed"]).is_empty()
                        && !text(&d["reason"]).trim().is_empty()
                        && !text(&d["target"]).trim().is_empty()
                        && text(&d["reason"]).len() <= 4800
                        && text(&d["source"]).len() <= 2048
                        && text(&d["target"]).len() <= 2048
                );
            }
        }
        let nodes = list(&graph["nodes"]);
        let edges = list(&graph["edges"]);
        ensure!(nodes.len() <= 128 && edges.len() <= 256);
        if !draft.is_null() {
            ensure!(
                nodes
                    .iter()
                    .filter(|n| n["data"]["kind"] == "transform")
                    .count()
                    == 1
            )
        }
        let nodes:Vec<_>=nodes.iter().map(|n|json!({"id":n["id"],"position":{"x":n["position"]["x"].as_f64().unwrap_or(0.),"y":n["position"]["y"].as_f64().unwrap_or(0.)},"data":{"kind":n["data"]["kind"],"folded":n["data"]["folded"]==true}})).collect();
        let edges:Vec<_>=edges.iter().map(|e|json!({"id":e["id"],"source":e["source"],"target":e["target"],"sourceHandle":e["sourceHandle"],"targetHandle":e["targetHandle"]})).collect();
        let frame = json!({"id":uuid::Uuid::new_v4(),"project":args["project"],"snapshot":args["snapshot"],"revision":args["revision"],"file":args["file"],"path":path,"started":now(),"state":"running","steps":[],"graph":{"nodes":nodes,"edges":edges}});
        Ok(Self {
            db: Some(db),
            frame,
            draft,
            pace,
            problem: "Check workflow and file.",
            ..Default::default()
        })
    }
    pub fn enabled(&self) -> bool {
        self.db.is_some()
    }
    async fn publish(&mut self, first: bool) -> Result<()> {
        let Some(db) = &self.db else { return Ok(()) };
        let time = now();
        self.frame["updated"] = json!(time);
        let f = &self.frame;
        let id = text(&f["id"]);
        let changed = if first {
            let project = text(&f["project"]);
            sqlx::query("UPDATE broadcasts SET state='interrupted',frame=json_set(frame,'$.state','interrupted') WHERE project=? AND state='running' AND updated<?").bind(project).bind(time-180000).execute(db).await?;
            sqlx::query("INSERT OR IGNORE INTO broadcasts(id,project,snapshot,revision,state,updated,frame) VALUES(?,?,?,?,'running',?,?)")
 .bind(id).bind(project).bind(f["snapshot"].as_i64()).bind(f["revision"].as_i64()).bind(time).bind(f.to_string()).execute(db).await?
        } else {
            sqlx::query(
                "UPDATE broadcasts SET state=?,updated=?,frame=? WHERE id=? AND state='running'",
            )
            .bind(text(&f["state"]))
            .bind(time)
            .bind(f.to_string())
            .bind(id)
            .execute(db)
            .await?
        };
        ensure!(changed.rows_affected() == 1, "Busy or interrupted");
        Ok(())
    }
    pub async fn step(&mut self, node: &str, title: &str, detail: &str, error: bool) -> Result<()> {
        if !self.enabled() {
            return Ok(());
        }
        self.last = node.into();
        let steps = self.frame["steps"].as_array_mut().unwrap();
        let first = steps.is_empty();
        steps.push(json!({"node":node,"title":title,"detail":detail,"error":error}));
        self.publish(first).await?;
        if self.pace > 0 {
            sleep(Duration::from_millis(
                self.pace * if title == "MCP proposes FML" { 3 } else { 1 },
            ))
            .await
        }
        Ok(())
    }
    pub async fn finish(&mut self, result: &Value) -> Result<Value> {
        let failed = result["failed"] == true || result["violations"].is_number();
        let passed =
            result["valid"] == true && self.frame["kept"].as_f64().is_none_or(|k| k >= 100.);
        if failed {
            ensure!(!self.last.is_empty());
            self.frame["steps"].as_array_mut().unwrap().push(json!({"node":self.last,"title":"Review stopped","detail":self.problem,"error":true}));
        }
        self.frame["state"] = json!(if failed {
            "failed"
        } else if passed {
            "passed"
        } else {
            "review"
        });
        self.publish(false).await?;
        let f = &self.frame;
        let mut out = json!({"id":f["id"],"state":f["state"],"studioPath":format!("/?project={}&watch",text(&f["project"])),"steps":list(&f["steps"]).len(),"before":f["before"],"after":f["after"],"kept":f["kept"],"coverage":f["coverage"]});
        if failed {
            out["problem"] = json!(self.problem)
        }
        Ok(out)
    }
}

// Count populated leaves once per resource. An unrelated new field cannot compensate for a lost one.
pub fn leaves(input: &Value) -> HashMap<String, usize> {
    fn walk(v: &Value, path: &str, seen: &mut HashSet<String>) {
        match v {
            Value::Object(o) => {
                for (k, x) in o {
                    walk(x, &format!("{path}.{k}"), seen)
                }
            }
            Value::Array(a) => {
                for x in a {
                    walk(x, path, seen)
                }
            }
            _ => {
                if filled(v) {
                    seen.insert(path.to_owned());
                }
            }
        }
    }
    let mut result = HashMap::new();
    let mut stack = rows(input).iter().collect::<Vec<_>>();
    while let Some(r) = stack.pop() {
        let Some(kind) = r["resourceType"].as_str() else {
            continue;
        };
        let mut seen = HashSet::new();
        for (k, v) in r.as_object().unwrap() {
            match k.as_str() {
                "resourceType" => (),
                "contained" => stack.extend(list(v)),
                "entry" if kind == "Bundle" => stack.extend(list(v).iter().map(|e| &e["resource"])),
                _ => walk(v, &format!("{kind}.{k}"), &mut seen),
            }
        }
        for path in seen {
            *result.entry(path).or_default() += 1
        }
    }
    result
}
pub fn compare(f: &mut Value, before: &Value, original: HashMap<String, usize>, output: &Value) {
    let after = leaves(output);
    let mut total = 0;
    let mut kept = 0;
    for (k, n) in original {
        total += n;
        kept += n.min(after.get(&k).copied().unwrap_or_default())
    }
    f["kept"] = json!((total > 0).then(|| 100. * kept as f64 / total as f64));
    let groups = crate::sources::coverage(output);
    let mut paths = HashSet::new();
    for d in list(&f["draft"]["decisions"]) {
        if d["action"] == "change" {
            paths.insert(text(&d["target"]));
        }
    }
    for x in list(&before["findings"]) {
        paths.insert(text(&x["path"]));
    }
    let mut coverage = vec![];
    for g in list(&before["groups"]) {
        let out = list(&groups)
            .iter()
            .find(|o| o["type"] == g["type"])
            .unwrap_or(&Value::Null);
        for field in list(&g["fields"]) {
            let path = format!("{}.{}", text(&g["type"]), text(&field["path"]));
            if paths.contains(path.as_str()) && coverage.len() < 12 {
                let count = list(&out["fields"])
                    .iter()
                    .find(|x| x["path"] == field["path"])
                    .and_then(|x| x["present"].as_u64())
                    .unwrap_or_default();
                coverage.push(json!({"path":path,"before":field["present"],"total":g["total"],"after":count,"outTotal":out["total"].as_u64().unwrap_or_default()}))
            }
        }
    }
    f["coverage"] = json!(coverage);
}
