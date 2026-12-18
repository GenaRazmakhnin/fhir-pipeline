use super::*;

fn snapshot(graph: &Value, settings: &str) -> Result<Value> {
    let env: Value = serde_json::from_str(settings)?;
    let body = env["body"].as_str().context("Missing frozen graph")?;
    ensure!(env["sha256"] == hash(body.as_bytes()));
    let config: Value = serde_json::from_str(body)?;
    ensure!(config["format"] == "fhir-pipeline/frozen-1");
    let mut nodes: Vec<_> = list(&graph["nodes"])
        .iter()
        .map(|n| [text(&n["id"]), text(&n["data"]["kind"])])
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
pub async fn run(
    graph: &Value,
    settings: &str,
    path: &str,
    bytes: &[u8],
    t: &mut Trace,
) -> Result<Value> {
    let nodes = list(&graph["nodes"]);
    let edges = list(&graph["edges"]);
    let active: Vec<_> = nodes
        .iter()
        .filter(|n| !matches!(kind(n), "server" | "ig"))
        .collect();
    let mut sources = active
        .iter()
        .filter(|n| matches!(kind(n), "input" | "directory"));
    let mut node = *sources.next().context("Missing source")?;
    ensure!(sources.next().is_none());
    let source = text(&node["id"]);
    t.step(source, "Read snapshot", path, false).await?;
    let mut data = parse(path, bytes)?;
    let mut before = Value::Null;
    let mut leaves = HashMap::new();
    if t.enabled() {
        let summary = nodes
            .iter()
            .find(|n| kind(n) == "summary")
            .map(|n| text(&n["id"]))
            .unwrap_or(source);
        t.step(summary, "Check source", "Structure and base FHIR R4", false)
            .await?;
        before = assess(path, bytes.len(), &data).await?;
        leaves = trace::leaves(&data);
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
    let config = snapshot(graph, settings)?;
    let archives = &config["archives"];
    let mut seen = HashSet::new();
    let mut steps = Vec::new();
    let mut policy = &Value::Null;
    let mut declare = false;
    let mut routes = policy::Routes::new();
    let mut validated = None;
    loop {
        let id = text(&node["id"]);
        ensure!(!id.is_empty() && seen.insert(id));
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
        let incoming = edges
            .iter()
            .filter(|e| e["target"] == id && e["targetHandle"] != "context")
            .count();
        ensure!(incoming == usize::from(id != source));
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
                let violations = filters::contract(&mut data, &state["contract"])?;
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
                if !candidate && state["pass"] == true {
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
                t.step(id, "Validate output", "R4 and configured profiles", false)
                    .await?;
                let mut report = assess::validate(&data).await?;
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
                    policy::check(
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
                    t.frame["after"] = json!({"checked":report.checked,"errors":report.errors,"assignments":report.assignments});
                    t.step(
                        id,
                        if report.errors == 0 {
                            "Validation passed"
                        } else {
                            "Validation issues"
                        },
                        &format!("{} checked · {} errors", report.checked, report.errors),
                        report.errors != 0,
                    )
                    .await?;
                }
                validated = Some((id, report));
            }
            _ => bail!("Unsupported node"),
        }
        let mut next = edges.iter().filter(|e| {
            e["source"] == id
                && e["targetHandle"] != "context"
                && !nodes
                    .iter()
                    .any(|n| n["id"] == e["target"] && kind(n) == "server")
        });
        let Some(edge) = next.next() else { break };
        ensure!(next.next().is_none());
        node = nodes
            .iter()
            .find(|n| n["id"] == edge["target"])
            .context("Missing node")?;
    }
    ensure!(seen.len() == active.len());
    let (id, r) = validated.context("Missing final validation")?;
    if t.enabled() {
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
    Ok(
        json!({"steps":steps,"valid":r.errors==0,"checked":r.checked,"errors":r.errors,"warnings":r.warnings,"assignments":r.assignments}),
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
}
