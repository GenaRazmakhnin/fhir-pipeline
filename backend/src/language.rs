//! Per-request R4 completion through OctoFHIR LSP. Never open source documents here.
use axum::{Json, http::StatusCode};
use octofhir_fhirpath::{
    evaluator::create_function_registry,
    lsp::{CompletionProvider, LspHandlers, SetContextParams},
};
use octofhir_fhirschema::{FhirSchemaModelProvider, FhirVersion, ModelFhirVersion, get_schemas};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{Arc, OnceLock};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Expression {
    expression: String,
    resource: String,
}
pub async fn complete(Json(input): Json<Expression>) -> Result<Json<Value>, StatusCode> {
    if input.expression.len() > 8192
        || input.resource.len() > 64
        || !input.resource.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    static MODEL: OnceLock<Arc<FhirSchemaModelProvider>> = OnceLock::new();
    let model = MODEL
        .get_or_init(|| {
            Arc::new(FhirSchemaModelProvider::new(
                get_schemas(FhirVersion::R4).clone(),
                ModelFhirVersion::R4,
            ))
        })
        .clone();
    let registry = Arc::new(create_function_registry());
    let mut handler = LspHandlers::new(
        CompletionProvider::new(model.clone(), registry.clone()),
        model,
        registry,
    );
    handler.set_context(SetContextParams {
        resource_type: (!input.resource.is_empty()).then_some(input.resource),
        constants: None,
    });
    let uri = "file:///studio.fhirpath";
    let expression = input.expression;
    let params = serde_json::from_value(
        json!({"textDocument":{"uri":uri,"languageId":"fhirpath","version":1,"text":expression}}),
    )
    .map_err(|_| StatusCode::BAD_REQUEST)?;
    handler.did_open(params).await;
    let position = json!({"line":expression.matches('\n').count(),"character":expression.rsplit('\n').next().unwrap_or_default().encode_utf16().count()});
    let params=serde_json::from_value(json!({"textDocument":{"uri":uri},"position":position,"context":if expression.ends_with('.') {json!({"triggerKind":2,"triggerCharacter":"."})}else{json!({"triggerKind":1})}})).map_err(|_|StatusCode::BAD_REQUEST)?;
    Ok(Json(json!(handler.completion(params).await)))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn r4_context_completion() {
        let Json(response) = complete(Json(Expression {
            expression: "Observation.".into(),
            resource: "Observation".into(),
        }))
        .await
        .unwrap();
        assert!(response.to_string().contains("subject"));
    }
}
