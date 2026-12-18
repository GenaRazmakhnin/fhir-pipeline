use super::*;
use assess::Report;
use regex::Regex;
pub type Routes = HashMap<String, usize>;

pub(super) fn predicate<'a>(p: &'a Value, name: &str) -> Result<&'a str> {
    let mut matches = list(&p["conditions"]).iter().filter(|c| c["name"] == name);
    let expression = text(&matches.next().context("Missing named condition")?["expression"]).trim();
    ensure!(matches.next().is_none() && !expression.is_empty());
    Ok(expression)
}
pub fn expand(map: &str, p: &Value) -> Result<String> {
    if !map.contains("@condition") {
        return Ok(map.into());
    }
    let pattern = Regex::new(
        r#"(?s)'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|//[^\r\n]*|/\*.*?\*/|@condition\b(?:\s*\(\s*([A-Za-z_]\w*)\s*\))?"#,
    )?;
    let mut result = String::new();
    let mut pos = 0;
    for m in pattern.captures_iter(map) {
        let hit = m.get(0).unwrap();
        if !hit.as_str().starts_with('@') {
            continue;
        }
        let expr = predicate(p, m.get(1).context("Condition name")?.as_str())?;
        let code = pattern.replace_all(expr, |caps: &regex::Captures<'_>| {
            if caps[0].starts_with(['\'', '`']) {
                " "
            } else {
                ";"
            }
        });
        ensure!(
            !code.contains([';', '\'', '"', '`']) && !code.contains("->") && !code.contains("/*")
        );
        let mut depth = 0;
        for ch in code.chars() {
            if ch == '(' {
                depth += 1
            } else if ch == ')' {
                depth -= 1;
                ensure!(depth >= 0)
            }
        }
        ensure!(depth == 0);
        result.push_str(&map[pos..hit.start()]);
        result.push_str(&format!("({expr})"));
        ensure!(result.len() <= 1024 * 1024);
        pos = hit.end();
    }
    result.push_str(&map[pos..]);
    Ok(result)
}

pub fn definitions(p: &Value, extra: &Value, archives: &Value) -> Result<Vec<Value>> {
    let mut resources = Vec::new();
    let mut hashes = HashSet::new();
    let mut budget = 64 * 1024 * 1024;
    for key in list(&p["packages"])
        .iter()
        .chain(extra.as_str().map(|_| extra))
    {
        let key = key.as_str().context("Missing IG")?;
        if hashes.insert(key) {
            resources.extend(engine::package(key, archives, &mut budget)?)
        }
    }
    for d in list(&p["derived"]) {
        let kind = text(&d["type"]);
        let mut elements = vec![json!({"id":kind,"path":kind})];
        for field in list(&d["required"]) {
            let name = text(field);
            let path = if name.starts_with(&format!("{kind}.")) {
                name.into()
            } else {
                format!("{kind}.{name}")
            };
            elements.push(json!({"id":path,"path":path,"min":1}));
        }
        ensure!(elements.len() > 1);
        resources.push(json!({"resourceType":"StructureDefinition","url":d["url"],"name":format!("Derived{kind}"),"title":d["name"],"status":"draft","abstract":false,"kind":"resource","type":kind,"derivation":"constraint","baseDefinition":d["base"],"differential":{"element":elements}}))
    }
    Ok(resources)
}

fn collect<'a>(v: &'a mut Value, out: &mut Vec<&'a mut Value>) {
    if let Value::Array(a) = v {
        for item in a {
            collect(item, out)
        }
    } else if v["resourceType"].is_string() {
        out.push(v)
    }
}
pub async fn check(
    data: &mut Value,
    policy: &Value,
    resources: &[Value],
    extra: Option<&str>,
    report: &mut Report,
    declare: bool,
    before: &Routes,
) -> Result<Routes> {
    let mut rules: Vec<_> = list(&policy["rules"])
        .iter()
        .filter(|r| r["enabled"] == true)
        .cloned()
        .collect();
    if let Some(url) = extra {
        let kind = resources
            .iter()
            .find(|r| r["url"] == url && r["resourceType"] == "StructureDefinition")
            .context("Missing validation profile")?["type"]
            .clone();
        let group = if rules.iter().any(|r| r["type"] == kind) {
            "common"
        } else {
            "specific"
        };
        rules.push(json!({"type":kind,"profile":url,"group":group,"id":"validate-block","expression":"true"}));
    }
    if rules.is_empty() {
        return Ok(Routes::new());
    }
    let ctx = ValidationContext::build(resources).await?;
    let mode = policy["mode"].as_str().unwrap_or("unique");
    ensure!(matches!(mode, "unique" | "first" | "collect"));
    let mut ids = HashSet::new();
    for r in &mut rules {
        let id = text(&r["id"]).to_owned();
        ensure!(
            !id.is_empty()
                && ids.insert(id)
                && matches!(text(&r["group"]), "specific" | "common" | "fallback")
        );
        if let Some(name) = r["condition"].as_str() {
            r["expression"] = json!(predicate(policy, name)?)
        }
        ensure!(r["expression"].is_string());
        ctx.resolve(text(&r["profile"]), text(&r["type"])).await?;
    }
    let mut prior = before.clone();
    for pass in 0..=usize::from(declare) {
        let mut routes = Routes::new();
        let mut stack = vec![];
        collect(data, &mut stack);
        report.assignments = 0;
        report.matches.clear();
        report.failed_by_rule.clear();
        report.guides.clear();
        for sd in resources {
            if sd["resourceType"] == "StructureDefinition" {
                report.owners.insert(
                    text(&sd["url"]).into(),
                    sd["_studioGuide"]
                        .as_str()
                        .unwrap_or("Local profiles")
                        .into(),
                );
            }
        }
        for rule in &rules {
            if let Some(guide) = report.owners.get(text(&rule["profile"])) {
                report.guides.entry(guide.clone()).or_default();
            }
        }
        report.profile_checked = 0;
        report.profile_failed = 0;
        report.unmatched = 0;
        report.conflicts = 0;
        while let Some(r) = stack.pop() {
            let kind = text(&r["resourceType"]).to_owned();
            let applicable: Vec<_> = rules.iter().filter(|rule| rule["type"] == kind).collect();
            if !applicable.is_empty() {
                let mut common = vec![];
                let mut hits = vec![];
                for group in ["common", "specific", "fallback"] {
                    if group == "fallback" && !hits.is_empty() {
                        break;
                    }
                    for rule in applicable.iter().filter(|rule| rule["group"] == group) {
                        if ctx.matches(text(&rule["expression"]), r).await? {
                            *report
                                .matches
                                .entry(text(&rule["id"]).to_owned())
                                .or_default() += 1;
                            if group == "common" {
                                common.push(*rule)
                            } else {
                                hits.push(*rule)
                            }
                        }
                    }
                }
                if hits.is_empty() {
                    report.unmatched += 1;
                    report.finding(
                        policy["strict"] == true,
                        &kind,
                        1,
                        "No specific profile matched",
                        "Review the decision table.",
                    )
                } else if mode == "unique" && hits.len() > 1 {
                    report.conflicts += 1;
                    report.finding(
                        true,
                        &kind,
                        1,
                        "Multiple profile rules matched",
                        "Disambiguate conditions.",
                    )
                } else {
                    if mode == "first" {
                        hits.truncate(1)
                    }
                    common.extend(hits)
                }
                let mut urls = std::collections::BTreeSet::new();
                for rule in &common {
                    *routes.entry(text(&rule["id"]).into()).or_default() += 1;
                    urls.insert(text(&rule["profile"]));
                }
                report.profile_checked += usize::from(!urls.is_empty());
                let initial_errors = report.errors;
                let mut outcomes = BTreeMap::new();
                for &url in &urls {
                    let prior_errors = report.errors;
                    report.assignments += 1;
                    let validation = ctx
                        .validator
                        .validate(r, vec![kind.clone(), url.into()])
                        .await;
                    for (error, issue) in validation.errors.into_iter().map(|i| (true, i)).chain(
                        validation
                            .warnings
                            .into_iter()
                            .map(|i| (i.error_type == "FS1002", i)),
                    ) {
                        // Keep schema paths and error codes, never the validator's raw message or values.
                        let field = |s: &str| {
                            s.starts_with(|c: char| c.is_ascii_alphabetic())
                                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                        };
                        let mut path = kind.clone();
                        for part in issue.path.iter().filter_map(Value::as_str) {
                            let name = part.split('[').next().unwrap_or_default();
                            if name != kind && field(name) {
                                path.push('.');
                                path.push_str(name);
                            }
                        }
                        let missing = issue
                            .message
                            .as_deref()
                            .and_then(|m| m.strip_prefix("Required element '"))
                            .and_then(|s| s.split_once("' is missing"))
                            .map(|(k, _)| k)
                            .filter(|k| field(k));
                        let (message, hint) = if let Some(name) = missing {
                            path.push('.');
                            path.push_str(name);
                            (
                                "Required field is missing",
                                "Check the profile minimum cardinality and source data.",
                            )
                        } else if issue.expected.as_ref().is_some_and(|t| t == "date") {
                            ("Invalid FHIR date", "Check the source format.")
                        } else if issue.error_type == "FS1014" {
                            (
                                "Profile value constraint failed",
                                "Check the fixed value or coding.",
                            )
                        } else {
                            (
                                issue.error_type.as_str(),
                                "Check profile constraints and dependencies.",
                            )
                        };
                        report.record(error, &path, 1, message, hint, url);
                    }
                    let guide = report
                        .owners
                        .get(url)
                        .cloned()
                        .unwrap_or_else(|| "Local profiles".into());
                    *outcomes.entry(guide).or_insert(false) |= report.errors > prior_errors;
                    if report.errors > prior_errors {
                        for rule in &common {
                            if rule["profile"] == url {
                                *report
                                    .failed_by_rule
                                    .entry(text(&rule["id"]).into())
                                    .or_default() += 1;
                            }
                        }
                    }
                }
                for (guide, failed) in outcomes {
                    let counts = report
                        .guides
                        .entry(guide)
                        .or_default()
                        .entry(kind.clone())
                        .or_default();
                    counts[0] += 1;
                    counts[1] += usize::from(failed);
                }
                report.profile_failed += usize::from(report.errors > initial_errors);
                if declare && pass == 0 && !urls.is_empty() {
                    ensure!(r["meta"].is_null() || r["meta"].is_object());
                    if r["meta"]["profile"].is_null() {
                        r["meta"]["profile"] = json!([])
                    }
                    let a = r["meta"]["profile"]
                        .as_array_mut()
                        .context("Invalid meta.profile")?;
                    for url in urls {
                        if !a.iter().any(|x| x == url) {
                            a.push(json!(url))
                        }
                    }
                }
            }
            if kind == "Bundle"
                && let Some(entries) = r.get_mut("entry").and_then(Value::as_array_mut)
            {
                for e in entries {
                    if let Some(v) = e.get_mut("resource") {
                        collect(v, &mut stack)
                    }
                }
            }
        }
        for (id, n) in &prior {
            let lost = n.saturating_sub(routes.get(id).copied().unwrap_or_default());
            report.finding(
                true,
                "Resource",
                lost,
                "Profile route lost",
                "Review contract, masking and mapping.",
            );
        }
        if extra.is_some() && !routes.contains_key("validate-block") {
            report.finding(
                true,
                "Resource",
                1,
                "No resources match this profile",
                "Select the matching resource type.",
            )
        }
        if !declare || pass == 1 || report.errors > 0 {
            return Ok(routes);
        }
        prior = routes;
        *report = assess::validate(data).await?;
    }
    unreachable!()
}
