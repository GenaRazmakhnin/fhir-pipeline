use super::*;

pub(crate) fn snapshot(graph: &Value, settings: &str) -> Result<Value> {
    let env: Value = serde_json::from_str(settings)?;
    let body = env["body"].as_str().context("Missing frozen graph")?;
    ensure!(env["sha256"] == hash(body.as_bytes()));
    let config: Value = serde_json::from_str(body)?;
    ensure!(config["format"] == "fhir-pipeline/frozen-1");
    let mut nodes: Vec<_> = list(&graph["nodes"])
        .iter()
        .map(|n| {
            let mut item = vec![text(&n["id"]), kind(n)];
            if let Some(path) = n["data"].get("sourcePath") {
                item.push(text(path));
            }
            item
        })
        .collect();
    let mut edges: Vec<_> = list(&graph["edges"])
        .iter()
        .map(|e| {
            [
                text(&e["source"]),
                text(&e["target"]),
                text(&e["targetHandle"]),
            ]
        })
        .collect();
    ensure!(nodes.len() <= 128 && edges.len() <= 256);
    let ids: HashSet<_> = nodes.iter().map(|n| n[0]).collect();
    ensure!(ids.len() == nodes.len() && !ids.contains(""));
    ensure!(
        edges
            .iter()
            .all(|e| ids.contains(e[0]) && ids.contains(e[1]))
    );
    for id in ids {
        let state = &config["settings"][id];
        ensure!(state.is_object());
        for field in ["pass", "declare"] {
            ensure!(state.get(field).is_none_or(Value::is_boolean))
        }
        for field in ["profile", "map", "archive"] {
            ensure!(state.get(field).is_none_or(Value::is_string))
        }
        if let Some(policy) = state.get("policy") {
            ensure!(
                policy["rules"].is_array()
                    && policy["strict"].is_boolean()
                    && policy["packages"].is_array()
                    && policy["derived"].is_array()
            );
            ensure!(
                list(&policy["rules"])
                    .iter()
                    .all(|r| r["enabled"].is_boolean())
            );
        }
    }
    nodes.sort_by_cached_key(|a| a.join(","));
    edges.sort_by_cached_key(|a| a.join(","));
    let topology: Value = serde_json::from_str(text(&config["topology"]))?;
    ensure!(topology == json!([nodes, edges]));
    Ok(config)
}
fn kind(n: &Value) -> &str {
    text(&n["data"]["kind"])
}
// Data chains are independent. IG context and delivery links never carry
// records during preview or replay. Bindings select a chain, never a disk path.
pub(crate) fn branch<'a>(graph: &'a Value, path: &str) -> Result<Vec<&'a Value>> {
    let nodes = list(&graph["nodes"]);
    let active: HashMap<_, _> = nodes
        .iter()
        .filter(|n| !matches!(kind(n), "server" | "ig"))
        .map(|n| (text(&n["id"]), n))
        .collect();
    let mut sources = HashMap::new();
    for node in nodes {
        let binding = node["data"].get("sourcePath");
        if binding.is_some() {
            ensure!(kind(node) == "directory");
        }
        if matches!(kind(node), "input" | "directory") {
            let key = if let Some(binding) = binding {
                let name = binding.as_str().context("Invalid source binding")?;
                ensure!(name.split('/').all(|part| !matches!(part, "" | "." | "..")));
                Some(name)
            } else {
                None
            };
            ensure!(
                sources.insert(key, text(&node["id"])).is_none(),
                "Duplicate source binding"
            );
        }
    }
    let selected = *sources
        .get(&Some(path))
        .or_else(|| sources.get(&None))
        .context("No matching source")?;
    let mut next = HashMap::new();
    let mut incoming = HashSet::new();
    for e in list(&graph["edges"]) {
        let from = text(&e["source"]);
        let to = text(&e["target"]);
        if e["targetHandle"] == "context" {
            ensure!(nodes.iter().any(|n| n["id"] == from && kind(n) == "ig"));
            continue;
        }
        if !active.contains_key(to) {
            continue;
        }
        ensure!(
            active.contains_key(from) && next.insert(from, to).is_none(),
            "Data fork"
        );
        ensure!(incoming.insert(to), "Data merge");
    }
    let mut seen = HashSet::new();
    let mut chain = vec![];
    for &source in sources.values() {
        let mut current = source;
        loop {
            ensure!(seen.insert(current), "Cycle or cross-branch link");
            if source == selected {
                chain.push(active[current]);
            }
            let Some(&id) = next.get(current) else { break };
            current = id;
        }
    }
    ensure!(seen.len() == active.len(), "Orphan node");
    Ok(chain)
}

// Promote only the transform evaluated by the stored trace. Resolve automatic
// pass-through on sibling FHIR lanes; replay must never infer a mapping.
pub fn accepted_settings(
    graph: &Value,
    settings: &str,
    frame: &Value,
    files: &Value,
) -> Result<(String, Vec<usize>)> {
    let mut config = snapshot(graph, settings)?;
    let path = text(&frame["path"]);
    let file = frame["file"].as_u64().context("Missing file")? as usize;
    ensure!(files[file]["path"] == path && files[file]["problem"].is_null());
    let draft = &frame["draft"];
    let code = text(&draft["map"]);
    ensure!(!code.trim().is_empty() && code.len() <= 65536);
    let proposal = &frame["steps"][draft["step"].as_u64().context("Missing proposal")? as usize];
    let target = text(&proposal["node"]);
    let mut indices = vec![];
    let mut applied = false;
    for source in list(&graph["nodes"])
        .iter()
        .filter(|n| matches!(kind(n), "directory" | "input"))
    {
        let index = if let Some(pin) = source["data"]["sourcePath"].as_str() {
            list(files)
                .iter()
                .position(|f| f["path"] == pin)
                .context("Missing pinned file")?
        } else {
            file
        };
        let entry = &files[index];
        ensure!(entry["problem"].is_null());
        let chain = branch(graph, text(&entry["path"]))?;
        ensure!(
            chain[0]["id"] == source["id"],
            "No verified input for unbound branch"
        );
        for n in chain.iter().filter(|n| kind(n) == "transform") {
            let id = text(&n["id"]);
            let state = &mut config["settings"][id];
            if index == file && id == target {
                ensure!(!applied);
                state["map"] = json!(code);
                state["pass"] = json!(false);
                applied = true;
            } else if state.get("pass").is_none() && state.get("map").is_none() {
                ensure!(matches!(text(&entry["kind"]), "FHIR" | "Bundle"));
                state["pass"] = json!(true);
            }
        }
        indices.push(index);
    }
    ensure!(applied);
    let body = config.to_string();
    Ok((
        json!({"body":body,"sha256":hash(body.as_bytes())}).to_string(),
        indices,
    ))
}

pub async fn run(
    graph: &Value,
    settings: &str,
    path: &str,
    bytes: &[u8],
    t: &mut Trace,
) -> Result<Value> {
    run_captured(graph, settings, path, bytes, t, &mut Value::Null).await
}

pub async fn run_captured(
    graph: &Value,
    settings: &str,
    path: &str,
    bytes: &[u8],
    t: &mut Trace,
    output: &mut Value,
) -> Result<Value> {
    let nodes = list(&graph["nodes"]);
    let edges = list(&graph["edges"]);
    let config = snapshot(graph, settings)?;
    let chain = branch(graph, path)?;
    if !t.draft.is_null() {
        ensure!(chain.iter().filter(|n| kind(n) == "transform").count() == 1);
    }
    let source = text(&chain[0]["id"]);
    t.step(source, "Read snapshot", path, false).await?;
    let mut data = parse(path, bytes)?;
    let mut before = Value::Null;
    let mut leaves = HashMap::new();
    if t.enabled() {
        let summary = chain
            .iter()
            .find(|n| kind(n) == "summary")
            .map(|n| text(&n["id"]))
            .unwrap_or(source);
        t.step(
            summary,
            "Check source",
            &format!("Structure and base FHIR {}", Version::current().label()),
            false,
        )
        .await?;
        before = assess(path, bytes.len(), &data).await?;
        leaves = trace::leaves(&data);
        t.frame["fhirVersion"] = json!(Version::current());
        t.frame["before"] = json!({"checked":before["checked"],"errors":before["errors"],"warnings":before["warnings"]});
        let bad = before["errors"] != 0;
        let detail = list(&before["findings"])
            .first()
            .map(|f| format!("{} · {}", text(&f["path"]), text(&f["message"])))
            .unwrap_or_else(|| format!("{} records", before["records"]));
        t.step(
            summary,
            if bad {
                "Input failed validation"
            } else {
                "Source analyzed"
            },
            &detail,
            bad,
        )
        .await?;
    }
    let archives = &config["archives"];
    let mut steps = Vec::new();
    let mut policy = &Value::Null;
    let mut declare = false;
    let mut routes = policy::Routes::new();
    let mut validated = None;
    let mut matrix = None;
    for node in chain {
        let id = text(&node["id"]);
        let state = &config["settings"][id];
        ensure!(state.is_object());
        let mut contexts = edges
            .iter()
            .filter(|e| e["target"] == id && e["targetHandle"] == "context");
        let archive = if let Some(edge) = contexts.next() {
            let ig = text(&edge["source"]);
            ensure!(
                contexts.next().is_none() && nodes.iter().any(|n| n["id"] == ig && kind(n) == "ig")
            );
            &config["settings"][ig]["archive"]
        } else {
            &Value::Null
        };
        let k = kind(node);
        steps.push(k);
        match k {
            "input" | "directory" | "summary" | "output" => {}
            "contract" => {
                ensure!(steps.iter().filter(|&&s| s == "contract").count() == 1);
                t.problem = "Review contract and profile rules.";
                policy = &state["policy"];
                declare = state["declare"] == true;
                let count = list(&policy["rules"]).len();
                t.step(
                    id,
                    "Check data contract",
                    &format!("{count} profile rules"),
                    false,
                )
                .await?;
                if count > 0 {
                    let defs = policy::definitions(policy, &Value::Null, archives)?;
                    routes = policy::check(
                        &mut data,
                        policy,
                        &defs,
                        None,
                        &mut assess::Report::default(),
                        false,
                        &routes,
                    )
                    .await?;
                }
                // A draft can be previewed before the field allowlist is locked.
                // A frozen replay must always carry its explicit contract.
                let violations = if t.enabled() && state.get("contract").is_none() {
                    0
                } else {
                    filters::contract(&mut data, &state["contract"])?
                };
                if violations > 0 {
                    return Ok(json!({"valid":false,"steps":steps,"violations":violations}));
                }
                validated = None;
            }
            "mask" => {
                if !state["mask"].is_null() {
                    t.problem = "Review masking policy.";
                    t.step(id, "Apply masking rules", "", false).await?;
                    filters::mask(&mut data, &state["mask"])?;
                }
                validated = None;
            }
            "transform" => {
                t.problem = "FML execution failed. Check the mapping and source types.";
                let candidate = !t.draft.is_null();
                if candidate {
                    let basis = if state["pass"] == true {
                        "pass"
                    } else if text(&state["map"]).is_empty() {
                        "new"
                    } else if text(&state["map"]).trim() == text(&t.draft["map"]).trim() {
                        "same"
                    } else {
                        "replacement"
                    };
                    let d = list(&t.draft["decisions"])
                        .iter()
                        .find(|d| d["action"] == "change")
                        .context("Missing change")?;
                    let detail = format!("{} → {}", text(&d["source"]), text(&d["target"]));
                    t.frame["draft"] = json!({"map":t.draft["map"],"decisions":t.draft["decisions"],"step":list(&t.frame["steps"]).len(),"basis":basis});
                    t.step(id, "MCP proposes FML", &detail, false).await?;
                }
                // Match the editor's automatic pass-through for unmapped FHIR drafts.
                let auto_pass = t.enabled()
                    && state.get("pass").is_none()
                    && state.get("map").is_none()
                    && match &data {
                        Value::Array(rows) => {
                            !rows.is_empty()
                                && rows.iter().all(|r| !text(&r["resourceType"]).is_empty())
                        }
                        row => !text(&row["resourceType"]).is_empty(),
                    };
                if !candidate && (state["pass"] == true || auto_pass) {
                    t.step(id, "Pass through", "No transformation", false)
                        .await?
                } else {
                    t.step(
                        id,
                        "Execute FML",
                        if candidate {
                            "Preview only"
                        } else {
                            "Saved mapping"
                        },
                        false,
                    )
                    .await?;
                    let src = if candidate {
                        text(&t.draft["map"])
                    } else {
                        text(&state["map"])
                    };
                    let map = policy::expand(src, policy)?;
                    let defs = policy::definitions(policy, archive, archives)?;
                    data = engine::transform(&map, &data, &defs).await?;
                }
                validated = None;
            }
            "validate" => {
                t.problem = "Validation failed. Check the selected IG and dependencies.";
                t.step(
                    id,
                    "Validate output",
                    &format!("{} and configured profiles", Version::current().label()),
                    false,
                )
                .await?;
                let mut report = assess::validate(&data).await?;
                matrix = t.enabled().then(|| report.live_matrix(&data));
                let base_errors = report.errors;
                let mut assigned = policy::Routes::new();
                let extra = state["profile"].as_str().filter(|s| !s.is_empty());
                if extra.is_some() || list(&policy["rules"]).iter().any(|r| r["enabled"] == true) {
                    if let Some(url) = extra {
                        let ig = archive.as_str().context("Missing IG")?;
                        ensure!(
                            engine::package(ig, archives, &mut (64 * 1024 * 1024))?
                                .iter()
                                .any(|r| r["url"] == url
                                    && r["resourceType"] == "StructureDefinition")
                        );
                    }
                    let defs = policy::definitions(
                        policy,
                        if extra.is_some() {
                            archive
                        } else {
                            &Value::Null
                        },
                        archives,
                    )?;
                    assigned = policy::check(
                        &mut data,
                        policy,
                        &defs,
                        extra,
                        &mut report,
                        declare,
                        &routes,
                    )
                    .await?;
                }
                if t.enabled() {
                    let mut profiles = Vec::new();
                    for rule in list(&policy["rules"])
                        .iter()
                        .filter(|rule| rule["enabled"] == true)
                    {
                        let key = text(&rule["id"]);
                        let expression = match rule["condition"].as_str() {
                            Some(name) => policy::predicate(policy, name)?,
                            None => text(&rule["expression"]),
                        };
                        profiles.push(json!({
                            "id":key, "profile":rule["profile"], "expression":expression,
                            "inputAssigned":routes.get(key).copied().unwrap_or(0),
                            "matched":report.matches.get(key).copied().unwrap_or(0),
                            "assigned":assigned.get(key).copied().unwrap_or(0),
                            "failed":report.failed_by_rule.get(key).copied().unwrap_or(0)
                        }));
                    }
                    if let Some(url) = extra {
                        profiles.push(json!({"profile":url,"assigned":assigned.get("validate-block").copied().unwrap_or(0),"failed":report.failed_by_rule.get("validate-block").copied().unwrap_or(0)}));
                    }
                    let base = matrix.as_mut().context("Missing validation matrix")?;
                    base["fhirVersion"] = json!(Version::current());
                    let findings = report
                        .findings
                        .values()
                        .filter(|f| {
                            f.get("profile").is_some()
                                || !list(&base["findings"]).iter().any(|b| b == *f)
                        })
                        .collect::<Vec<_>>();
                    t.frame["outputValidation"] = json!({"node":id,"output":true,"base":base,"guides":report.guides,
                        "owners":report.owners.iter().filter(|(url,_)|profiles.iter().any(|r|r["profile"]==***url)).collect::<BTreeMap<_,_>>(),
                        "resources": report.profile_stats(), "routes":profiles, "findings":findings,
                        "errors":report.errors.saturating_sub(base_errors),"warnings":report.warnings});
                    t.frame["after"] = json!({"baseErrors":base_errors,"profiles":report.profile_stats(),"checked":report.checked,"errors":report.errors,"assignments":report.assignments});
                    t.step(
                        id,
                        if report.errors == 0 {
                            "Validation passed"
                        } else {
                            "Validation issues"
                        },
                        &format!("Output · {} checked · {} base errors · {} of {} failed IG · {} unmatched · {} total errors", report.checked,base_errors, report.profile_failed, report.profile_checked,report.unmatched,report.errors),
                        report.errors != 0,
                    )
                    .await?;
                }
                validated = Some((id, report));
            }
            _ => bail!("Unsupported node"),
        }
    }
    let (id, r) = validated.context("Missing final validation")?;
    if t.enabled() {
        t.frame["matrix"] = matrix.unwrap_or_default();
        trace::compare(&mut t.frame, &before, leaves, &data);
        let kept = t.frame["kept"].as_f64();
        t.step(
            id,
            "Compare completeness",
            &kept
                .map(|k| format!("{k:.2}% retained"))
                .unwrap_or_else(|| "No comparable fields".into()),
            kept.is_some_and(|k| k < 100.),
        )
        .await?;
    }
    if !t.enabled()
        && r.errors == 0
        && r.checked == 1
        && data.is_object()
        && data["resourceType"] != "Bundle"
        && data["resourceType"].is_string()
    {
        *output = data;
    }
    Ok(
        json!({"fhirVersion":Version::current(),"steps":steps,"valid":r.errors==0,"checked":r.checked,"errors":r.errors,"warnings":r.warnings,"assignments":r.assignments}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn frozen_mapping_uses_native_fml_and_stops_before_delivery() {
        let graph = json!({"nodes":[{"id":"a","data":{"kind":"directory"}},{"id":"b","data":{"kind":"transform"}},{"id":"c","data":{"kind":"validate"}},{"id":"d","data":{"kind":"server"}}],"edges":[{"source":"a","target":"b"},{"source":"b","target":"c"},{"source":"c","target":"d"}]});
        let topology = json!([
            [
                ["a", "directory"],
                ["b", "transform"],
                ["c", "validate"],
                ["d", "server"]
            ],
            [["a", "b", ""], ["b", "c", ""], ["c", "d", ""]]
        ]);
        let map = r#"map "http://example.org/Test" = "Test"
 uses "http://hl7.org/fhir/StructureDefinition/Patient" as target
 group Main(source src, target tgt : Patient) { src.dob as d -> tgt.birthDate = d; }"#;
        let body=json!({"format":"fhir-pipeline/frozen-1","topology":topology.to_string(),"settings":{"a":{},"b":{"pass":false,"map":map},"c":{},"d":{}},"archives":{}}).to_string();
        let settings = json!({"body":body,"sha256":hash(body.as_bytes())}).to_string();
        for (input, valid) in [
            (r#"{"dob":"2000-02-29"}"#, true),
            (r#"{"dob":"2001-02-29"}"#, false),
        ] {
            let out = run(
                &graph,
                &settings,
                "input.json",
                input.as_bytes(),
                &mut Trace::default(),
            )
            .await
            .unwrap();
            assert_eq!(out["valid"], valid);
            assert_eq!(out["steps"], json!(["directory", "transform", "validate"]));
            assert!(!out.to_string().contains("dob"));
        }
        assert!(snapshot(&graph, &settings.replace("dob", "birth")).is_err());
    }
    fn two_sources() -> (Value, String) {
        let topology = json!([
            [
                ["a", "directory"],
                ["b", "summary"],
                ["c", "transform"],
                ["d", "validate"],
                ["e", "directory", "lab/in.json"],
                ["f", "summary"],
                ["g", "transform"],
                ["h", "validate"]
            ],
            [
                ["a", "b", ""],
                ["b", "c", ""],
                ["c", "d", ""],
                ["e", "f", ""],
                ["f", "g", ""],
                ["g", "h", ""]
            ]
        ]);
        let mut graph = json!({"nodes":[],"edges":[]});
        for row in list(&topology[0]) {
            let mut node = json!({"id":row[0], "data":{"kind":row[1]}});
            if !row[2].is_null() {
                node["data"]["sourcePath"] = row[2].clone();
            }
            graph["nodes"].as_array_mut().unwrap().push(node);
        }
        for row in list(&topology[1]) {
            graph["edges"]
                .as_array_mut()
                .unwrap()
                .push(json!({"source":row[0],"target":row[1]}));
        }
        let body = json!({
            "format":"fhir-pipeline/frozen-1","topology":topology.to_string(),
            "settings":{"a":{},"b":{},"c":{"map":"invalid"},"d":{},"e":{},"f":{},"g":{"pass":true},"h":{}},
            "archives":{}
        }).to_string();
        (
            graph,
            json!({"body":body,"sha256":hash(body.as_bytes())}).to_string(),
        )
    }

    #[test]
    fn bindings_fail_closed_on_drift_ambiguity_or_cross_links() {
        let (mut graph, settings) = two_sources();
        assert_eq!(branch(&graph, "other/in.json").unwrap()[0]["id"], "a");
        graph["nodes"][0]["data"]["sourcePath"] = json!("other/in.json");
        assert!(snapshot(&graph, &settings).is_err());
        assert!(branch(&graph, "in.json").is_err());
        for binding in [
            json!("lab/in.json"),
            json!(""),
            json!("../in.json"),
            json!(null),
        ] {
            graph["nodes"][0]["data"]["sourcePath"] = binding;
            assert!(branch(&graph, "lab/in.json").is_err());
        }
        graph["nodes"][0]["data"]
            .as_object_mut()
            .unwrap()
            .remove("sourcePath");
        graph["nodes"][4]["data"]
            .as_object_mut()
            .unwrap()
            .remove("sourcePath");
        assert!(branch(&graph, "in.json").is_err());
        graph["nodes"][4]["data"]["sourcePath"] = json!("lab/in.json");
        graph["edges"][2]["target"] = json!("h");
        assert!(branch(&graph, "lab/in.json").is_err());
    }

    #[tokio::test]
    async fn bound_replay_and_live_draft_isolate_other_transforms() {
        let (graph, settings) = two_sources();
        let patient = br#"{"resourceType":"Patient","birthDate":"2000-02-29"}"#;
        let result = run(
            &graph,
            &settings,
            "lab/in.json",
            patient,
            &mut Trace::default(),
        )
        .await
        .unwrap();
        assert_eq!(result["valid"], true);
        assert_eq!(
            result["steps"],
            json!(["directory", "summary", "transform", "validate"])
        );
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql("PRAGMA foreign_keys=OFF;")
            .execute(&db)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/004.sql"))
            .execute(&db)
            .await
            .unwrap();
        let args = json!({"project":"demo","snapshot":1,"revision":1,"file":0,"paceMs":0,"draft":{
            "map": r#"map "http://example.org/Test" = "Test"
 uses "http://hl7.org/fhir/StructureDefinition/Patient" as target
 group Main(source src, target tgt : Patient) { src.birthDate as d -> tgt.birthDate = d; }"#,
            "decisions":[{"action":"change","reason":"Keep date","target":"Patient.birthDate"}]
        }});
        let mut trace = Trace::live(db, &args, "lab/in.json", &graph).unwrap();
        let result = run(&graph, &settings, "lab/in.json", patient, &mut trace)
            .await
            .unwrap();
        assert_eq!(result["valid"], true);
        assert_eq!(trace.frame["graph"]["nodes"].as_array().unwrap().len(), 8);
        assert_eq!(trace.frame["matrix"]["checked"], 1);
        assert_eq!(trace.frame["matrix"]["types"], json!(["Patient"]));
        assert_eq!(trace.frame["matrix"]["findings"], json!([]));
        assert!(!trace.frame["matrix"].to_string().contains("2000-02-29"));
        let visited: HashSet<_> = list(&trace.frame["steps"])
            .iter()
            .map(|s| text(&s["node"]))
            .collect();
        assert_eq!(visited, HashSet::from(["e", "f", "g", "h"]));
        assert_eq!(trace.finish(&result).await.unwrap()["state"], "passed");
    }
}
