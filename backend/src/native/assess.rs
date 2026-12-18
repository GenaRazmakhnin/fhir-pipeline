use super::*;
pub fn parse(path: &str, bytes: &[u8]) -> Result<Value> {
    let raw = std::str::from_utf8(bytes)?.trim_start_matches('\u{feff}');
    let ext = path.rsplit('.').next().unwrap_or("").to_lowercase();
    if ext == "json" {
        return Ok(serde_json::from_str(raw)?);
    }
    let mut items = Vec::new();
    if matches!(ext.as_str(), "csv" | "tsv") {
        let mut reader = csv::ReaderBuilder::new()
            .delimiter(if ext == "csv" { b',' } else { b'\t' })
            .from_reader(raw.as_bytes());
        let mut names = Vec::new();
        let mut used = HashSet::new();
        for (i, k) in reader.headers()?.iter().enumerate() {
            ensure!(i < 4096);
            let base = if k.trim().is_empty() {
                format!("column_{}", i + 1)
            } else {
                k.trim().to_string()
            };
            let mut name = base.clone();
            let mut n = 2;
            while !used.insert(name.clone()) {
                name = format!("{base}_{n}");
                n += 1
            }
            names.push(name);
        }
        for row in reader.records() {
            ensure!(items.len() < 250000);
            let row = row?;
            items.push(Value::Object(
                names
                    .iter()
                    .cloned()
                    .zip(row.iter().map(|v| json!(v)))
                    .collect(),
            ));
        }
    } else {
        ensure!(matches!(ext.as_str(), "jsonl" | "ndjson"));
        for line in raw
            .split(['\n', '\r'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            ensure!(items.len() < 250000);
            items.push(serde_json::from_str(line)?);
        }
    }
    Ok(Value::Array(items))
}
#[derive(Default)]
struct Field {
    quality: crate::sources::FieldQuality,
    types: BTreeMap<&'static str, usize>,
    last: usize,
    present: usize,
    buckets: Vec<u16>,
}
#[derive(Default)]
struct Profile {
    fields: BTreeMap<String, Field>,
    truncated: bool,
}
impl Profile {
    fn visit(&mut self, v: &Value, path: &str, i: usize, depth: usize) -> bool {
        if path.len() > 160
            || depth > 64
            || self.fields.len() >= 256 && !self.fields.contains_key(path)
        {
            self.truncated = true;
            return filled(v);
        }
        if !path.is_empty() {
            let field = self.fields.entry(path.into()).or_default();
            let kind = field.quality.observe(v, i + 1, false);
            *field.types.entry(kind).or_default() += 1;
        }
        let mut present = false;
        match v {
            Value::Object(o) => {
                for (k, x) in o {
                    let k = k
                        .replace('\\', "\\\\")
                        .replace('.', "\\.")
                        .replace('[', "\\[");
                    let p = if path.is_empty() {
                        k
                    } else {
                        format!("{path}.{k}")
                    };
                    present |= self.visit(x, &p, i, depth + 1);
                }
            }
            Value::Array(a) => {
                for x in a {
                    present |= self.visit(x, &format!("{path}[]"), i, depth + 1)
                }
            }
            _ => present = filled(v),
        }
        if present
            && let Some(f) = self.fields.get_mut(path)
            && f.last != i + 1
        {
            f.present += 1;
            f.last = i + 1;
            f.buckets.resize(i / 500 + 1, 0);
            f.buckets[i / 500] += 1;
        }
        present
    }
}
fn tables<'a>(v: &'a Value, prefix: &str, depth: usize, out: &mut Vec<(String, &'a [Value])>) {
    if depth >= 5 {
        return;
    }
    if let Some(o) = v.as_object() {
        for (k, val) in o {
            if out.len() >= 32 {
                break;
            }
            let key = if prefix.is_empty() {
                k.clone()
            } else {
                format!("{prefix}.{k}")
            };
            if key.len() > 120 {
                continue;
            }
            if let Some(a) = val.as_array() {
                if a.iter().any(Value::is_object) || a.is_empty() && o.len() == 1 {
                    out.push((key, a))
                }
            } else {
                tables(val, &key, depth + 1, out)
            }
        }
    }
}
#[derive(Default)]
pub struct Report {
    pub by_type: BTreeMap<String, [usize; 2]>,
    pub guides: BTreeMap<String, BTreeMap<String, [usize; 2]>>,
    pub owners: BTreeMap<String, String>,
    pub checked: usize,
    pub errors: usize,
    pub warnings: usize,
    pub assignments: usize,
    pub profile_checked: usize,
    pub profile_failed: usize,
    pub unmatched: usize,
    pub conflicts: usize,
    pub failed_by_rule: HashMap<String, usize>,
    pub matches: HashMap<String, usize>,
    affected: HashSet<String>,
    pub(super) findings: BTreeMap<(String, String, String, String), Value>,
    groups: Vec<Value>,
    shapes: Vec<Value>,
}
impl Report {
    pub fn profile_stats(&self) -> Value {
        json!({"checked":self.profile_checked,"failed":self.profile_failed,
               "unmatched":self.unmatched,"conflicts":self.conflicts})
    }

    // Compare the same base checks as a directory assessment. IG decisions
    // remain separate, and no record or individual identifier is broadcast.
    pub fn live_matrix(&self, data: &Value) -> Value {
        let mut links = Report::default();
        references(data, &mut links);
        let findings: Vec<_> = self
            .findings
            .values()
            .chain(links.findings.values())
            .collect();
        json!({"fhirVersion":Version::current(),"byType":self.by_type,"checked": self.checked, "affected":self.affected.len(),
            "errors":self.errors, "warnings":self.warnings+links.warnings,"findings":findings})
    }

    pub fn finding(&mut self, error: bool, path: &str, n: usize, msg: &str, hint: &str) {
        self.record(error, path, n, msg, hint, "");
    }
    pub fn record(
        &mut self,
        error: bool,
        path: &str,
        n: usize,
        msg: &str,
        hint: &str,
        profile: &str,
    ) {
        if n == 0 {
            return;
        }
        if error {
            self.errors += n
        } else {
            self.warnings += n
        }
        let severity = if error { "error" } else { "warning" };
        let entry = self
            .findings
            .entry((severity.into(), path.into(), msg.into(), profile.into()))
            .or_insert_with(
                || json!({"path":path,"severity":severity,"message":msg,"hint":hint,"count":0}),
            );
        if !profile.is_empty() {
            entry["profile"] = json!(profile);
        }
        entry["count"] = json!(entry["count"].as_u64().unwrap() + n as u64);
    }
    fn profile(&mut self, prefix: &str, items: &[Value]) {
        let mut profile = Profile::default();
        let mut seen = HashSet::new();
        let mut blank = 0;
        for (i, v) in items.iter().enumerate() {
            if !profile.visit(v, if v.is_object() { "" } else { "$" }, i, 0) {
                blank += 1
            }
            let mut canonical = v.clone();
            canonical.sort_all_objects();
            seen.insert(Sha256::digest(canonical.to_string()));
        }
        let label = if prefix.is_empty() { "JSON" } else { prefix };
        let total = items.len();
        self.finding(
            false,
            label,
            blank,
            "Empty records",
            "Review records containing only empty values.",
        );
        self.finding(
            false,
            label,
            total - seen.len(),
            "Duplicate records",
            "Check whether repeated observations are expected.",
        );
        self.finding(
            false,
            label,
            usize::from(total == 0),
            "Empty table",
            "No records to profile.",
        );
        self.finding(
            false,
            label,
            usize::from(profile.truncated),
            "Partial profile",
            "Field, path or depth limit reached.",
        );
        let mut fields = Vec::new();
        for (k, mut f) in profile.fields {
            let path = if prefix.is_empty() {
                k.clone()
            } else {
                format!("{prefix}.{k}")
            };
            let counts = f
                .types
                .iter()
                .filter(|(t, _)| **t != "null")
                .map(|(_, n)| *n);
            self.finding(
                false,
                &path,
                counts.clone().sum::<usize>() - counts.max().unwrap_or_default(),
                "Inconsistent types",
                "Check non-null values against the expected type.",
            );
            self.shapes.push(json!({"path":path,"types":f.types.keys().collect::<Vec<_>>(),"total":total,"present":f.present}));
            f.buckets.resize(total.div_ceil(500), 0);
            fields.push(json!({"path":k,"present":f.present,"buckets":f.buckets,"quality":f.quality.summary()}));
        }
        self.groups.push(json!({"type":if prefix.is_empty(){"JSON".to_string()}else{format!("JSON · {prefix}")},"total":total,"bucketSize":500,"fields":fields}));
    }
}
fn calendar(s: &str) -> bool {
    let date = match s.len() {
        4 => format!("{s}-01-01"),
        7 => format!("{s}-01"),
        10 => s.into(),
        _ => return false,
    };
    !date.starts_with("0000")
        && chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_ok_and(|d| d.to_string() == date)
}
pub async fn validate(data: &Value) -> Result<Report> {
    let ctx = ValidationContext::base().await?;
    let mut report = Report::default();
    let mut resource_types = HashMap::new();
    let mut invalid_dates = HashSet::new();
    let mut stack: Vec<_> = rows(data)
        .iter()
        .enumerate()
        .map(|(i, v)| (v, i.to_string(), true))
        .collect();
    if stack.is_empty() {
        report.finding(
            true,
            "Input",
            1,
            "Empty input",
            "Provide at least one resource",
        )
    }
    while let Some((r, owner, root)) = stack.pop() {
        let kind = text(&r["resourceType"]);
        if kind.is_empty() {
            report.finding(
                true,
                "Input.resourceType",
                1,
                "Missing resourceType",
                "Map to a FHIR resource.",
            );
            continue;
        }
        report.checked += 1;
        resource_types.insert(owner.clone(), kind.to_string());
        report.by_type.entry(kind.to_string()).or_default()[0] += 1;
        if root {
            let result = ctx.validator.validate(r, vec![kind.to_owned()]).await;
            for (err, issues) in [(true, result.errors), (false, result.warnings)] {
                for issue in issues {
                    let mut path = kind.to_owned();
                    let mut location = owner.clone();
                    let mut target = r;
                    let mut entry = None;
                    for (i, segment) in issue.path.iter().enumerate() {
                        if i == 0 && segment == kind {
                            continue;
                        }
                        if let Some(index) = segment.as_u64().or_else(|| text(segment).parse().ok())
                        {
                            path.push_str("[]");
                            entry = Some(index);
                            continue;
                        }
                        if let Some(index) = text(segment)
                            .strip_prefix("entry[")
                            .and_then(|s| s.strip_suffix(']'))
                            .and_then(|s| s.parse::<u64>().ok())
                        {
                            path.push_str(".entry[]");
                            entry = Some(index);
                            continue;
                        }
                        if segment == "resource"
                            && let Some(idx) = entry.take()
                            && let Some(inner) = target["entry"]
                                .get(idx as usize)
                                .and_then(|e| e.get("resource"))
                        {
                            target = inner;
                            location.push_str(&format!("/{idx}"));
                            path = text(&inner["resourceType"]).to_owned();
                            continue;
                        }
                        path.push('.');
                        let mut name = text(segment);
                        if let Some((field, idx)) = name.split_once('[')
                            && idx.ends_with(']')
                        {
                            name = field;
                            path.push_str(name);
                            path.push_str("[]");
                        } else {
                            path.push_str(name);
                        }
                    }
                    let missing = issue
                        .message
                        .as_deref()
                        .and_then(|m| m.strip_prefix("Required element '"))
                        .and_then(|s| s.split_once("' is missing"))
                        .map(|(k, _)| k);
                    let (msg, hint) = if let Some(k) = missing {
                        path.push('.');
                        path.push_str(k);
                        (
                            "Required field is missing",
                            "Map the required element or check for missing source fields.",
                        )
                    } else if issue.expected.as_ref().is_some_and(|t| t == "date") {
                        (
                            "Invalid FHIR date",
                            "Use YYYY-MM-DD or a valid partial FHIR date.",
                        )
                    } else {
                        (
                            issue.error_type.as_str(),
                            "Check the target path against the selected schema.",
                        )
                    };
                    if path == "Patient.birthDate" {
                        invalid_dates.insert(location.clone());
                    }
                    if err {
                        report.affected.insert(location);
                    }
                    report.finding(err, &path, 1, msg, hint);
                }
            }
        }
        if kind == "Bundle" {
            for (i, e) in list(&r["entry"]).iter().enumerate() {
                if let Some(v) = e.get("resource") {
                    stack.push((v, format!("{owner}/{i}"), false))
                }
            }
        }
        if kind == "Patient" {
            if let Some(g) = r.get("gender")
                && !matches!(text(g), "male" | "female" | "other" | "unknown")
            {
                report.affected.insert(owner.clone());
                report.finding(
                    true,
                    "Patient.gender",
                    1,
                    "Invalid administrative gender",
                    "Map to male, female, other or unknown.",
                );
            }
            if let Some(s) = r["birthDate"].as_str()
                && !calendar(s)
                && !invalid_dates.contains(&owner)
            {
                report.affected.insert(owner);
                report.finding(
                    true,
                    "Patient.birthDate",
                    1,
                    "Invalid calendar date",
                    "Check year, month and day.",
                );
            }
        }
    }
    for owner in &report.affected {
        if let Some(kind) = resource_types.get(owner) {
            report.by_type.entry(kind.clone()).or_default()[1] += 1;
        }
    }
    Ok(report)
}
pub async fn assess(path: &str, size: usize, v: &Value) -> Result<Value> {
    inspect(path, size, v, true).await
}
pub async fn inspect(path: &str, size: usize, v: &Value, validate_base: bool) -> Result<Value> {
    let items = rows(v);
    let known = |r: &Value| engine::known(text(&r["resourceType"]));
    let has = items.iter().any(known);
    let (fhir, generic): (Vec<_>, Vec<_>) = items.iter().cloned().partition(|r| {
        known(r) || has && r.get("resourceType").is_some() && text(&r["resourceType"]).is_empty()
    });
    let kind = if fhir.is_empty() {
        "JSON"
    } else if !generic.is_empty() {
        "Mixed"
    } else if fhir.iter().all(|r| r["resourceType"] == "Bundle") {
        "Bundle"
    } else {
        "FHIR"
    };
    let mut report = Report::default();
    let mut records = items.len();
    if !fhir.is_empty() {
        let data = Value::Array(fhir);
        if validate_base {
            report = validate(&data).await?;
            references(&data, &mut report);
        }
        report.groups = list(&crate::sources::coverage(&data)).to_vec();
    }
    if !generic.is_empty() || items.is_empty() {
        let mut wrapped = vec![];
        if !has {
            tables(v, "", 0, &mut wrapped)
        }
        if wrapped.is_empty() {
            report.profile("", &generic)
        } else {
            records = 0;
            for (p, a) in wrapped {
                records += a.len();
                report.profile(&p, a)
            }
        }
        report.finding(
            false,
            "resourceType",
            generic
                .iter()
                .filter(|v| v.get("resourceType").is_some())
                .count(),
            "Unrecognized resource type",
            "These records are profiled as generic JSON.",
        );
        if has {
            report.finding(
                false,
                "JSON",
                generic.len(),
                "Mixed input",
                "Non-FHIR rows are excluded from FHIR validation.",
            )
        }
    }
    Ok(
        json!({"validated":validate_base,"fhirVersion":Version::current(),"path":path,"size":size,"kind":kind,"records":records,"checked":report.checked,"affected":report.affected.len(),"errors":report.errors,"warnings":report.warnings,"groups":report.groups,"findings":report.findings.into_values().collect::<Vec<_>>(),"shapes":report.shapes}),
    )
}

// Only compare identifiers in memory. Relative references may point outside the batch.
fn references(data: &Value, report: &mut Report) {
    fn add(set: &mut HashSet<String>, r: &Value) {
        if let (Some(t), Some(id)) = (r["resourceType"].as_str(), r["id"].as_str()) {
            set.insert(format!("{t}/{id}"));
        }
    }
    fn fields(
        v: &Value,
        path: &str,
        keys: &HashSet<String>,
        contained: &HashSet<String>,
        report: &mut Report,
    ) {
        match v {
            Value::Array(a) => {
                for x in a {
                    fields(x, path, keys, contained, report)
                }
            }
            Value::Object(o) => {
                for (k, x) in o {
                    fields(x, &format!("{path}.{k}"), keys, contained, report)
                }
            }
            Value::String(s) if path.ends_with(".reference") => {
                if keys.contains(s) || contained.contains(s) {
                    return;
                }
                static LOCAL: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
                    regex::Regex::new(
                        r"^(?:#|(?i:urn:(uuid|oid):)|[A-Z][A-Za-z0-9]*/[A-Za-z0-9.-]+$)",
                    )
                    .unwrap()
                });
                if LOCAL.is_match(s) {
                    report.finding(false,path,1,"No local match","Check contained IDs, resource type and ID, or Bundle fullUrl. Relative targets can also exist on the server.")
                }
            }
            _ => (),
        }
    }
    fn visit(
        r: &Value,
        keys: &HashSet<String>,
        parent: Option<&HashSet<String>>,
        report: &mut Report,
    ) {
        let Some(kind) = r["resourceType"].as_str() else {
            return;
        };
        let mut local = HashSet::new();
        if kind == "Bundle" {
            for e in list(&r["entry"]) {
                add(&mut local, &e["resource"]);
                if let Some(url) = e["fullUrl"].as_str() {
                    local.insert(url.into());
                }
            }
            for e in list(&r["entry"]) {
                visit(&e["resource"], &local, None, report);
            }
        }
        let keys = if kind == "Bundle" { &local } else { keys };
        let mut contained = HashSet::new();
        if parent.is_some() {
            contained.insert("#".to_owned());
        }
        for c in list(&r["contained"]) {
            if let Some(id) = c["id"].as_str() {
                contained.insert(format!("#{id}"));
            }
        }
        if let Some(parent) = parent {
            contained.extend(parent.iter().cloned());
        }
        for c in list(&r["contained"]) {
            visit(c, keys, Some(&contained), report)
        }
        for (key, x) in r.as_object().unwrap() {
            if key != "contained" && !(key == "entry" && kind == "Bundle") {
                fields(x, &format!("{kind}.{key}"), keys, &contained, report)
            }
        }
    }
    let mut keys = HashSet::new();
    for r in rows(data) {
        add(&mut keys, r)
    }
    for r in rows(data) {
        visit(r, &keys, None, report)
    }
}
