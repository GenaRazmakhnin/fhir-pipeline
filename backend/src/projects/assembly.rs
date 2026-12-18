//! Append-only assembly of an unmapped, single-source graph via local MCP.
use super::*;

const BLOCKS: &[(&str, &str, &str)] = &[
    (
        "directory",
        "Directory",
        "Pin the selected file to this branch.",
    ),
    (
        "summary",
        "Analyze source",
        "Inspect field coverage and structure without exposing values.",
    ),
    (
        "contract",
        "Data contract",
        "Select profiles with FHIRPath before mapping.",
    ),
    (
        "transform",
        "FML Transform",
        "Start with no FML. Pass the input through for a baseline.",
    ),
    (
        "validate",
        "Validate",
        "Check the result against the selected FHIR release.",
    ),
    (
        "output",
        "JSON Output",
        "Prepare the validated resource for review.",
    ),
    (
        "server",
        "FHIR Server",
        "Manual delivery only. No write during validation or replay.",
    ),
];

pub(super) fn build(path: &str, blocks: &[&str]) -> Option<(Value, String, Value)> {
    let mut graph = json!({"title":"Source repair","nodes":[],"edges":[]});
    let mut rows = vec![];
    let mut links = vec![];
    let mut settings = json!({});
    let mut steps = vec![];
    let mut prev = None;
    for (i, &kind) in blocks.iter().enumerate() {
        let rank = BLOCKS.iter().position(|b| b.0 == kind)?;
        if (i == 0 && rank != 0)
            || prev.is_some_and(|p| rank <= p)
            || (kind == "output" && blocks[..i].last() != Some(&"validate"))
            || (kind == "server" && blocks[..i].last() != Some(&"output"))
        {
            return None;
        }
        prev = Some(rank);
        let (_, label, detail) = BLOCKS[rank];
        let mut data = json!({"kind":kind,"label":label,"folded":rank>=4});
        let mut row = vec![kind, kind];
        if i == 0 {
            data["sourcePath"] = json!(path);
            row.push(path);
        } else {
            let from = blocks[i - 1];
            links.push([from, kind, ""]);
            graph["edges"]
                .as_array_mut()?
                .push(json!({"id":format!("{from}-{kind}"),"source":from,"target":kind}));
        }
        rows.push(row);
        settings[kind] = json!({});
        let (x, y) = if !blocks.contains(&"contract") && kind == "transform" {
            (532, 0)
        } else {
            match rank {
                0 => (0, 0),
                1 => (266, 0),
                2 => (532, 0),
                3 => (798, 0),
                _ => (266 * (6 - rank), 230),
            }
        };
        graph["nodes"]
            .as_array_mut()?
            .push(json!({"id":kind,"type":"block","data":data,"position":{"x":x,"y":y}}));
        steps.push(
            json!({"node":kind,"title":format!("Add {label}"),"detail":detail,"error":false}),
        );
    }
    rows.sort();
    links.sort();
    let body=json!({"format":"fhir-pipeline/frozen-1","topology":json!([rows,links]).to_string(),"settings":settings,"archives":{}}).to_string();
    let envelope = json!({"body":body,"sha256":format!("{:x}",Sha256::digest(body.as_bytes()))});
    Some((graph, envelope.to_string(), json!(steps)))
}

impl Studio {
    pub async fn append_block(
        &self,
        project: &str,
        snapshot: u64,
        file: usize,
        revision: u8,
        kind: &str,
    ) -> Result<Value> {
        let invalid = || {
            error(
                StatusCode::CONFLICT,
                "Use an empty project or a matching, unmapped MCP draft. Check block order and revision.",
            )
        };
        let row=sqlx::query("SELECT p.root_hash,a.report,w.graph,w.settings,w.frozen FROM projects p
          JOIN assessments a ON p.id=a.project LEFT JOIN workflows w ON w.project=p.id AND w.revision=?
          WHERE p.id=? AND a.id=? AND a.status='complete'")
            .bind(revision).bind(project).bind(snapshot as i64).fetch_optional(&self.db).await.map_err(internal)?.ok_or_else(missing)?;
        let report = decode(&row, "report");
        if report["files"][file]["problem"].is_string() {
            return Err(invalid());
        }
        let (path, _) =
            verified_file(self.source.clone().ok_or_else(conflict)?, &row, file).await?;
        let old = decode(&row, "graph");
        let mut blocks = vec![];
        if revision != 0 {
            for n in old["nodes"].as_array().ok_or_else(invalid)? {
                blocks.push(n["data"]["kind"].as_str().ok_or_else(invalid)?);
            }
            let (g, s, _) = build(&path, &blocks).ok_or_else(invalid)?;
            if blocks.len() != usize::from(revision)
                || g != old
                || row.get::<bool, _>("frozen")
                || s != row.get::<String, _>("settings")
            {
                return Err(invalid());
            }
        }
        blocks.push(kind);
        let (graph, settings, steps) = build(&path, &blocks).ok_or_else(invalid)?;
        let next = i64::from(revision) + 1;
        let mut tx = self.db.begin().await.map_err(internal)?;
        let saved=sqlx::query("INSERT OR IGNORE INTO workflows(project,revision,graph,settings,frozen)
            SELECT id,?,?,?,0 FROM projects WHERE id=? AND (SELECT COALESCE(max(revision),0) FROM workflows WHERE project=?)=?
            AND NOT EXISTS(SELECT 1 FROM broadcasts WHERE project=? AND state='running')")
            .bind(next).bind(graph.to_string()).bind(settings).bind(project).bind(project).bind(revision).bind(project)
            .execute(&mut *tx).await.map_err(internal)?;
        if saved.rows_affected() != 1 {
            return Err(invalid());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let time = chrono::Utc::now().timestamp_millis();
        let frame = json!({"id":id,"project":project,"revision":next,"snapshot":snapshot,"file":file,"path":path,"updated":time,"started":time,"state":"passed","assembly":true,"graph":graph,"steps":steps});
        sqlx::query("INSERT INTO broadcasts(id,project,snapshot,revision,state,updated,frame) VALUES(?,?,?,?,'passed',?,?)")
            .bind(&id).bind(project).bind(snapshot as i64).bind(next).bind(time).bind(frame.to_string()).execute(&mut *tx).await.map_err(internal)?;
        tx.commit().await.map_err(internal)?;
        Ok(json!({"revision":next,"trace":id,"blocks":blocks,"path":path,"mapped":false}))
    }
}

#[cfg(test)]
#[tokio::test]
async fn build_empty_pipeline_without_importing_fml() {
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

    assert!(s.append_block("p", 1, 0, 0, "server").await.is_err());
    for (i, (kind, _, _)) in BLOCKS.iter().enumerate() {
        let row = s.append_block("p", 1, 0, i as u8, kind).await.unwrap();
        assert_eq!(row["revision"], i + 1);
        assert!(s.append_block("p", 1, 0, i as u8, kind).await.is_err());
    }
    let settings: String = sqlx::query_scalar("SELECT settings FROM workflows WHERE revision=7")
        .fetch_one(&s.db)
        .await
        .unwrap();
    let env: Value = serde_json::from_str(&settings).unwrap();
    let body: Value = serde_json::from_str(env["body"].as_str().unwrap()).unwrap();
    assert_eq!(body["settings"]["transform"], json!({}));
    let receipt = s
        .preview(json!({"project":"p","snapshot":1,"revision":7,"file":0,"paceMs":0}))
        .await
        .unwrap();
    assert_eq!(receipt["state"], "passed");
}
