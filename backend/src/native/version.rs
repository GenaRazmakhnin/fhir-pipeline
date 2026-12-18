// The runtime scope is local to a single project job, including its async continuations.
use fml_check::Release;
use octofhir_fhirschema::FhirVersion;
use rmcp::schemars;
#[derive(
    Clone,
    Copy,
    Debug,
    Default,
    serde::Deserialize,
    serde::Serialize,
    rmcp::schemars::JsonSchema,
    PartialEq,
    Eq,
)]
pub enum Version {
    #[default]
    R4,
    R4B,
    R5,
    R6,
}

tokio::task_local! { pub static VERSION: Version; }
impl Version {
    pub fn current() -> Self {
        VERSION.try_with(|v| *v).unwrap_or_default()
    }
    pub fn from_report(report: &serde_json::Value) -> anyhow::Result<Self> {
        Ok(match report.get("fhirVersion") {
            None => Self::R4,
            Some(v) => serde_json::from_value(v.clone())?,
        })
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::R4 => "R4",
            Self::R4B => "R4B",
            Self::R5 => "R5",
            Self::R6 => "R6",
        }
    }
    pub fn prefix(self) -> &'static str {
        match self {
            Self::R4 => "4.0.",
            Self::R4B => "4.3.",
            Self::R5 => "5.0.",
            Self::R6 => "6.0.",
        }
    }
    pub fn schema(self) -> FhirVersion {
        match self {
            Self::R4 => FhirVersion::R4,
            Self::R4B => FhirVersion::R4B,
            Self::R5 => FhirVersion::R5,
            Self::R6 => FhirVersion::R6,
        }
    }
    pub fn fml(self) -> Release {
        match self {
            Self::R4 => Release::R4,
            Self::R4B => Release::R4B,
            Self::R5 => Release::R5,
            Self::R6 => Release::R6,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::{engine, inspect};
    use serde_json::json;
    #[tokio::test]
    async fn isolated_schema_sets_and_analysis_without_validation() {
        let input = json!({"resourceType":"Observation","status":"final"});
        for version in [Version::R4, Version::R4B, Version::R5, Version::R6] {
            VERSION
                .scope(version, async {
                    let scan = inspect("a.json", 1, &input, false).await.unwrap();
                    assert_eq!(scan["checked"], 0);
                    assert_eq!(scan["errors"], 0);
                    assert!(!scan["groups"].as_array().unwrap().is_empty());
                    assert_eq!(
                        engine::known("ActorDefinition"),
                        matches!(version, Version::R5 | Version::R6)
                    );
                    let checked = inspect("a.json", 1, &input, true).await.unwrap();
                    assert_eq!(checked["checked"], 1);
                    assert_eq!(checked["fhirVersion"], version.label());
                    assert!(checked["errors"].as_u64().unwrap() > 0);
                })
                .await;
        }
        assert_eq!(Version::current(), Version::R4);
    }
}
