//! All workflow execution is local. No remote schema resolution, source logging or delivery.
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::Arc,
};
mod version;
pub use version::{VERSION, Version};
mod assess;
mod engine;
mod filters;
mod policy;
mod trace;
mod workflow;
use engine::ValidationContext;
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn rows(v: &Value) -> &[Value] {
    if v.is_array() {
        list(v)
    } else {
        std::slice::from_ref(v)
    }
}
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn hash(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
fn filled(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::String(s) => !s.trim().is_empty(),
        Value::Array(a) => a.iter().any(filled),
        Value::Object(o) => o.values().any(filled),
        _ => true,
    }
}
pub use assess::{assess, inspect, parse};
pub(crate) use engine::package;
pub(crate) use workflow::{branch, snapshot};
pub(crate) async fn inspect_policy(
    path: &str,
    bytes: &[u8],
    policy: &Value,
    archives: &Value,
) -> Result<Value> {
    let mut data = parse(path, bytes)?;
    let base = assess::validate(&data).await?.live_matrix(&data);
    let defs = policy::definitions(policy, &Value::Null, archives)?;
    let mut profiles = HashSet::new();
    for sd in defs.iter().filter(|d| {
        d["resourceType"] == "StructureDefinition"
            && d["kind"] == "resource"
            && d["derivation"] == "constraint"
    }) {
        ensure!(profiles.insert((text(&sd["type"]), text(&sd["url"]))));
    }
    for rule in list(&policy["rules"]) {
        ensure!(profiles.contains(&(text(&rule["type"]), text(&rule["profile"]))));
    }
    let mut report = assess::Report::default();
    let routes = policy::check(
        &mut data,
        policy,
        &defs,
        None,
        &mut report,
        false,
        &Default::default(),
    )
    .await?;
    let rules:Vec<_>=list(&policy["rules"]).iter().map(|r|{
      let id=text(&r["id"]);
      json!({"id":id,"matched":report.matches.get(id).copied().unwrap_or(0),"failed":report.failed_by_rule.get(id).copied().unwrap_or(0),"assigned":routes.get(id).copied().unwrap_or(0)})
    }).collect();
    Ok(
        json!({"base":base,"guides":report.guides,"owners":report.owners.iter().filter(|(url,_)|list(&policy["rules"]).iter().any(|r|r["profile"]==***url)).collect::<BTreeMap<_,_>>(),"resources":report.profile_stats(),"rules":rules,"assignments":report.assignments,"errors":report.errors,"warnings":report.warnings,"findingsTruncated":false,"findings":report.findings.values().collect::<Vec<_>>() }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn r4_preview() {
        let patient = json!({"resourceType":"Patient","birthDate":"31/12/2000"});
        let a = assess("source.json", 20, &patient).await.unwrap();
        assert_eq!(a["checked"], 1, "{a}");
        assert_eq!(a["errors"], 1, "{a}");
        assert!(!a.to_string().contains("31/12"));
        let output=engine::transform(r#"map "http://example.org/Repair" = "Repair"
 uses "http://hl7.org/fhir/StructureDefinition/Patient" as target
 group Main(source src, target tgt : Patient) {
 src.birthDate as d where (d.toString().matches('^[0-9]{2}/[0-9]{2}/[0-9]{4}$')) -> tgt.birthDate = (d.substring(6, 4) & '-' & d.substring(3, 2) & '-' & d.substring(0, 2));
 }"#,&patient,&[]).await.unwrap();
        assert_eq!(output["birthDate"], "2000-12-31");
        assert_eq!(assess::validate(&output).await.unwrap().errors, 0);
    }
}
pub use trace::Trace;
pub use workflow::{accepted_settings, run, run_captured};

#[cfg(test)]
mod regression {
    use super::*;
    #[tokio::test]
    async fn aggregate_only() {
        let input = parse("a.csv", b"col,col,\r\nsecret,1,2\r\nsecret,1,2\r\n").unwrap();
        assert_eq!(input[0]["col_2"], "1");
        let report = assess("a.csv", 42, &input).await.unwrap();
        assert_eq!(report["warnings"], 1);
        assert!(!report.to_string().contains("secret"));
        assert!(parse("a.jsonl", b"{}\ninvalid").is_err());
        let input = json!({"resourceType":"Bundle","type":"collection","entry":[{"resource":{"resourceType":"Patient","birthDate":"2001-02-29"}},{"resource":{"resourceType":"Patient","birthDate":"31/12/2001"}}]});
        let report = assess("x", 42, &input).await.unwrap();
        assert_eq!(report["checked"], 3);
        assert_eq!(report["affected"], 2, "{}", report["findings"]);
        assert_eq!(report["errors"], 2, "{}", report["findings"]);
    }
    #[test]
    fn masks_and_contract() {
        let mut data = json!({"resourceType":"Patient","id":"a","name":[{"family":"x","given":["y"]}],"birthDate":"2000-02-28","other":1,"link":[{"other":{"reference":"Patient/a"}}]});
        let config = json!({"rules":[{"type":"Patient","enabled":true,"required":["name.family"],"pass":["name","name.family","birthDate","link","link.other","link.other.reference"]}]});
        assert_eq!(filters::contract(&mut data, &config).unwrap(), 0);
        assert!(data.get("other").is_none() && data["name"][0].get("given").is_none());
        filters::mask(&mut data,&json!({"linkIds":true,"rules":{"Patient.birthDate":"shift","Patient.name.family":"remove"},"shiftDays":1})).unwrap();
        assert_eq!(data["birthDate"], "2000-02-29");
        assert_eq!(
            data["link"][0]["other"]["reference"],
            format!("Patient/{}", text(&data["id"]))
        );
        assert!(data.get("name").is_none());
    }
    #[tokio::test]
    async fn ig_routes() {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let bytes = include_bytes!("../../../frontend/src/fixtures/hl7.fhir.us.core-6.1.0.tgz");
        let key = hash(bytes);
        let archive = json!({key.clone():STANDARD.encode(bytes)});
        let mut data = json!({"resourceType":"Observation","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"8867-4"}]}});
        let policy = json!({"packages":[key],"mode":"unique","conditions":[{"name":"hr","expression":"code.coding.where(code='8867-4').exists()"}],"rules":[{"type":"Observation","id":"pulse","profile":"http://hl7.org/fhir/us/core/StructureDefinition/us-core-heart-rate","condition":"hr","enabled":true,"group":"specific"}]});
        let defs = policy::definitions(&policy, &Value::Null, &archive).unwrap();
        let mut report = assess::validate(&data).await.unwrap();
        let routes = policy::check(
            &mut data,
            &policy,
            &defs,
            None,
            &mut report,
            false,
            &Default::default(),
        )
        .await
        .unwrap();
        let mut lab = json!({"resourceType":"Observation","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"718-7"}]},"subject":{"reference":"Patient/test"},"effectiveDateTime":"2026-01-01","valueQuantity":{"value":10,"unit":"g/dL"}});
        let lab_url = "http://hl7.org/fhir/us/core/StructureDefinition/us-core-observation-lab";
        let contract = json!({"rules":[{"type":"Observation","id":"lab","enabled":true,"expression":"true","group":"specific","profile":lab_url}]});
        let mut checked = assess::validate(&lab).await.unwrap();
        assert_eq!(checked.errors, 0);
        policy::check(
            &mut lab,
            &contract,
            &defs,
            None,
            &mut checked,
            false,
            &Default::default(),
        )
        .await
        .unwrap();
        assert!(
            checked
                .findings
                .values()
                .any(|f| f["path"] == "Observation.category" && f["profile"] == lab_url)
        );
        assert_eq!(checked.profile_failed, 1);
        assert_eq!(routes["pulse"], 1);
        assert_eq!(report.profile_checked, 1);
        assert_eq!(report.profile_failed, 1);
        assert_eq!(report.failed_by_rule["pulse"], 1);
        assert!(report.errors > 0);
        assert_eq!(
            policy::expand("'@condition(hr)' @condition(hr)", &policy).unwrap(),
            "'@condition(hr)' (code.coding.where(code='8867-4').exists())"
        );
        assert!(policy::expand("@condition(missing)", &policy).is_err());
    }
}
