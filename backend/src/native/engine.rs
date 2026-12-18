use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use fml_check::{CoreDefinitions, PackageDefinitions};
use fml_engine::{ConceptMapSet, Engine, FhirPathExpressions, MapSet};
use octofhir_fhirpath::{
    Collection, EvaluationContext, FhirPathEngine, evaluator::create_function_registry,
};
use octofhir_fhirschema::{
    FhirSchemaModelProvider, FhirValidator, InMemorySchemaProvider, SchemaProvider,
    StructureDefinition, get_schemas, translate,
};
use std::io::Read;

pub fn known(t: &str) -> bool {
    get_schemas(Version::current().schema())
        .get(t)
        .is_some_and(|s| s.kind == "resource")
        && t.starts_with(|c: char| c.is_ascii_uppercase())
        && t.bytes().all(|b| b.is_ascii_alphanumeric())
}
pub fn package(key: &str, archives: &Value, budget: &mut u64) -> Result<Vec<Value>> {
    let bytes = STANDARD.decode(text(&archives[key]))?;
    ensure!(hash(&bytes) == key);
    let mut tar = Vec::new();
    flate2::read::GzDecoder::new(&bytes[..])
        .take(*budget + 1)
        .read_to_end(&mut tar)?;
    *budget = budget.checked_sub(tar.len() as u64).context("IG limit")?;
    let mut manifest = false;
    let mut guide = String::new();
    let mut resources = Vec::new();
    for e in tar::Archive::new(&tar[..]).entries()? {
        let e = e?;
        if !e.header().entry_type().is_file() {
            continue;
        }
        let raw = e.path_bytes().into_owned();
        let Some(name) = std::str::from_utf8(&raw)?
            .trim_start_matches("./")
            .strip_prefix("package/")
        else {
            continue;
        };
        if name.contains('/') || name.starts_with('.') || !name.ends_with(".json") {
            continue;
        }
        let r: Value = serde_json::from_reader(e)?;
        if name == "package.json" {
            ensure!(!manifest && r["name"].is_string() && r["version"].is_string());
            if let Some(versions) = r.get("fhirVersions").or_else(|| r.get("fhir-version-list")) {
                ensure!(
                    list(versions)
                        .iter()
                        .any(|v| text(v).starts_with(Version::current().prefix()))
                );
            } else {
                ensure!(Version::current() == Version::R4, "Missing IG release");
            }
            guide = format!("{} {}", text(&r["name"]), text(&r["version"]));
            manifest = true;
        } else if matches!(
            text(&r["resourceType"]),
            "StructureDefinition" | "StructureMap" | "ConceptMap"
        ) {
            if let Some(v) = r["fhirVersion"].as_str() {
                ensure!(
                    v.starts_with(Version::current().prefix()),
                    "Conflicting IG version"
                );
            }
            resources.push(r)
        }
    }
    ensure!(manifest);
    for resource in &mut resources {
        if resource["resourceType"] == "StructureDefinition" {
            resource["_studioGuide"] = json!(guide);
        }
    }
    Ok(resources)
}

pub struct ValidationContext {
    pub validator: FhirValidator,
    provider: Arc<InMemorySchemaProvider>,
    model: Arc<FhirSchemaModelProvider>,
    path: Arc<FhirPathEngine>,
}
impl ValidationContext {
    pub async fn base() -> Result<&'static Self> {
        static BASE: [tokio::sync::OnceCell<ValidationContext>; 4] =
            [const { tokio::sync::OnceCell::const_new() }; 4];
        BASE[Version::current() as usize]
            .get_or_try_init(|| Self::build(&[]))
            .await
    }
    pub async fn build(resources: &[Value]) -> Result<Self> {
        let mut schemas = get_schemas(Version::current().schema()).clone();
        ensure!(!schemas.is_empty(), "FHIR release not embedded");
        let mut urls: HashSet<_> = schemas.values().map(|s| s.url.clone()).collect();
        for r in resources
            .iter()
            .filter(|r| r["resourceType"] == "StructureDefinition")
        {
            let def: StructureDefinition = serde_json::from_value(r.clone())?;
            ensure!(
                def.url.contains(':') && !def.url.contains('|') && urls.insert(def.url.clone())
            );
            let schema = translate(def, None).map_err(|_| anyhow::anyhow!("Invalid IG"))?;
            schemas.insert(schema.url.clone(), schema);
        }
        let mut provider = InMemorySchemaProvider::new();
        for (k, s) in &schemas {
            let schema = Arc::new(s.clone());
            provider.add_schema(k, schema.clone());
            provider.add_schema(&s.url, schema.clone());
            if let Some(v) = &s.version {
                provider.add_schema(format!("{}|{v}", s.url), schema);
            }
        }
        let provider = Arc::new(provider);
        let model = Arc::new(FhirSchemaModelProvider::new(
            schemas,
            Version::current().schema().into(),
        ));
        let path = Arc::new(
            FhirPathEngine::new(Arc::new(create_function_registry()), model.clone())
                .await
                .map_err(|_| anyhow::anyhow!("FHIRPath initialization"))?,
        );
        let validator = FhirValidator::new_with_fhirpath(provider.clone(), path.clone());
        Ok(Self {
            validator,
            provider,
            model,
            path,
        })
    }
    pub async fn resolve(&self, url: &str, kind: &str) -> Result<()> {
        let mut seen = HashSet::new();
        let mut schema = self
            .provider
            .get_schema(url)
            .await
            .context("Missing profile")?;
        ensure!(schema.type_name == kind);
        loop {
            ensure!(seen.insert(schema.url.clone()));
            let Some(base) = schema.base.as_deref() else {
                ensure!(schema.derivation.as_deref() != Some("constraint"));
                break;
            };
            schema = self
                .provider
                .get_schema(base)
                .await
                .context("Missing base")?;
        }
        Ok(())
    }
    pub async fn matches(&self, expr: &str, r: &Value) -> Result<bool> {
        if expr.trim().is_empty() {
            return Ok(true);
        }
        let input = Collection::from_json_resource(r.clone(), Some(self.model.clone()))
            .await
            .map_err(|_| anyhow::anyhow!("Invalid resource"))?;
        let ctx = EvaluationContext::new(input, self.model.clone(), None, None, None);
        let result = self
            .path
            .evaluate(expr, &ctx)
            .await
            .map_err(|_| anyhow::anyhow!("Invalid FHIRPath"))?;
        let mut iter = result.value.iter();
        let Some(x) = iter.next() else {
            return Ok(false);
        };
        ensure!(iter.next().is_none());
        x.to_json_value().as_bool().context("Expected Boolean")
    }
}

pub async fn transform(source: &str, input: &Value, resources: &[Value]) -> Result<Value> {
    ensure!(!source.is_empty() && source.len() <= 1024 * 1024);
    let mut defs = PackageDefinitions::new(CoreDefinitions::new(Version::current().fml()));
    let mut maps = MapSet::new();
    let mut concepts = ConceptMapSet::new();
    let mut seen = HashSet::new();
    for r in resources {
        ensure!(seen.insert((text(&r["resourceType"]), text(&r["url"]))));
        if defs
            .add(r)
            .map_err(|_| anyhow::anyhow!("Invalid FML definition"))?
        {
            continue;
        }
        if r["resourceType"] == "StructureMap" {
            maps.add(
                fml_model::from_json(r.clone())
                    .map_err(|_| anyhow::anyhow!("Invalid StructureMap"))?,
            );
        } else {
            concepts.add(r.clone());
        }
    }
    let parsed = fml_syntax::parse(source);
    ensure!(
        !parsed
            .diagnostics()
            .iter()
            .chain(&fml_check::check(&parsed.tree(), &defs))
            .any(|d| d.severity == fml_syntax::Severity::Error),
        "Invalid FML"
    );
    let compiled = fml_model::compile(source);
    ensure!(
        !compiled
            .diagnostics
            .iter()
            .any(|d| d.severity == fml_syntax::Severity::Error)
    );
    let expressions = FhirPathExpressions::with_templates(
        Version::current().fml(),
        defs.template_profiles().clone(),
    )
    .await
    .map_err(|_| anyhow::anyhow!("FHIRPath initialization"))?;
    let engine = Engine::new(&defs, expressions)
        .with_maps(&maps)
        .with_concept_maps(&concepts);
    let mut out = Vec::new();
    for r in rows(input) {
        let result = engine
            .transform(&compiled.map, r)
            .await
            .map_err(|_| anyhow::anyhow!("FML execution failed"))?;
        ensure!(result.warnings.is_empty() && result.produced.is_empty());
        ensure!(
            result.target["resourceType"].is_string()
                && result.target.as_object().is_some_and(|o| o.len() > 1)
        );
        out.push(result.target);
    }
    if input.is_array() {
        Ok(Value::Array(out))
    } else {
        out.pop().context("Missing output")
    }
}
