# FHIR Pipeline

Local React Flow studio with a Rust (Axum) API and an in-browser OctoFHIR R4 WASM runtime. Use synthetic data on a trusted development network. The API has no authentication.

## Run locally

Install stable Rust and Node.js 24. From the repository root run

```sh
npm ci
node scripts/generate-demo.mjs
FHIR_SOURCE_DIR=examples/sources npm run dev
```

Open [the editor](http://127.0.0.1:5173/) or [the demo comparison](http://127.0.0.1:5173/?coverage=patients-10000.json&baseline=patients-baseline.json).
The generator creates two git-ignored synthetic 10,000-Patient Bundles. The editor also works without these files.

Vite proxies `/api` to the local server on port 3000. Check [health](http://127.0.0.1:5173/api/health).
To use your own directory, set `FHIR_SOURCE_DIR` to its absolute path before starting the API. Alternatively run these in separate terminals.

```sh
npm run dev:api -- -- --source-dir /path/to/json
npm run dev:web
```

The directory browser includes JSON files up to eight folders deep and skips hidden files and symlinks. Limits are 16 MiB per file, 10,000 scanned directory entries, 256 JSON files and 64 MiB per aggregate scan. The completeness API limits reports to 250,000 resources, 64 types and 256 paths per type. Check skipped and truncated flags when interpreting reports.

## Draft a map from any source file

Start the API with `FHIR_AGENT=codex` and a signed-in Codex CLI. Open [Map sources](http://127.0.0.1:5173/?sources) for a fresh, session-only graph, or use the existing Directory block. Click **Map with Codex** beside a JSON file. This explicitly starts up to three agent calls. The first draft is empty, even if the graph already has an FML map. The normal **Run pipeline** action never starts Codex.

The input passes through the connected analysis, contract and masking blocks. A new one-click run refreshes inferred contracts. Manually selected rules remain in force. The agent receives structural paths and counts, optional aggregate date and gender format checks, the target profile URL, mapping goal and diagnostic hints. Revisions include the last draft. Use synthetic files and avoid sensitive keys. The schema scan is bounded and the agent receives at most 120 field paths. Check the prompt for omissions.

FHIR inputs are also mapped explicitly. Local validation of the original provides a baseline and lost field coverage blocks acceptance. For plain JSON inspect the proposed source-to-target decisions, assumptions and validation before applying. Ambiguous inputs may require clarification. Applying a draft replaces the active FML and reruns validation in memory. Source files and the FHIR server are unchanged.

## Quick demo

Choose **Auto-build**, select `person.json`, optionally load an R4 package and pick a profile. **Replace & run** replaces the layout and session settings, builds a single pipeline and runs through JSON Output locally. It uses the built-in Patient mapping for recognized JSON fields and passes FHIR through. Other shapes need an FML draft. The execution bar expands into individual steps. Open the conformance report from Validate or JSON Output.

- **Data contract** locks the observed paths on the first run. To demonstrate a failed contract, auto-build from `patients-10000.json`, edit the Patient rules, mark `birthDate` required, lock and run. The graph stops before masking with 5,000 missing dates. No dates are fabricated. New fields are excluded and reported. Check warnings, especially on inputs above the scan limits or keys containing dots. Bundle entry metadata is preserved. IG selection covers unconditional minimums only.
- **Mask fields** starts off. Try Pseudonymize or Minimize, review the path list, then rerun. HMAC tokens use an in-memory random key that changes on reload. Presets match common field names and can miss identifiers, extensions and free text. This is a demo transformation, with no guarantee of de-identification.
- **Improve FML with Codex** shows a live step sequence. Draft acceptance requires successful validation and no decline in populated field counts relative to the first output when comparable. Counts are grouped by resource type and leaf path. They cannot detect semantic changes or match people across records.
- **Freeze** pins the current mapping mode, FML, rules, masking and validation settings after successful validation. A different file can run against the same configuration. Editing and agent actions are disabled until Unfreeze. The lock lasts for this page session only. It does not deploy a worker or schedule jobs.

### Live repair demo

With the API running with `FHIR_AGENT=codex`, auto-build from the synthetic `person.json`. Open **FML Transform → Try broken FML**. This prepares a separate copy with the family name bound to birthDate. Review the outgoing metadata and click **Start iterations** to send the draft and diagnostic hints to Codex. The local validator should catch the invalid date. Inspect the proposed diff for a change to `p.dob`, verify the new validation result and check for unrelated edits before using the draft. The model response can vary. The on-canvas trace uses the free space in the starter layout. The bottom timeline is available in custom layouts.

### Review source errors and mapping decisions

Opening **Analyze source** scans directory files identified as containing FHIR. The browser loads them one at a time into memory and runs base R4 validation. Expand a file for grouped findings, counts and next steps. Plain JSON requires mapping first. The source check is separate from the selected target profile.

Open **FML Transform**. **Review & repair with Codex** evaluates FHIR pass-through as the baseline. For JSON, start from a suggested rule or an empty map. **Start iterations** sends the goal, draft, field paths, counts, profile URL and up to 12 grouped diagnostics per call. Review keys and FML literals before sharing them. The demo uses synthetic data only.

- Codex proposes source and target paths, changes, reasons and missing information. A request for more input stops that proposal. Try `invalid-patient.json` without a known date format. Review the complete diff for incidental edits. Explanations are model claims and may be incomplete.
- WASM executes each draft and validates the result. Issue deltas compare counts by normalized path, severity and message. A disappearing diagnostic alone does not prove a correct repair.
- **Use this draft** updates the graph's mapping and reruns the connected validation path. It never edits source files or sends resources. Open **Mapping history** on the transform, validation or output to inspect completed calls, including unresolved ones, the prompt, response, explanations and FML changes. History is held in page memory and cleared on reload, graph replacement or block removal. Cancelled and failed network requests are not logged.

## Manual workflow

1. Click **Directory** and **Analyze source**. Inspect the whole folder or select a synthetic file. Directory summaries and completeness reports are computed on the server. File selection for mapping loads the actual document into browser memory.
2. Open **Field completeness**. Select a file and a baseline. For the two demo Bundles, Patient.birthDate is 50% filled against 80% in the baseline. Select **Show changes** for a difference heatmap when the denominators match. Columns represent consecutive groups of 500 resources in file order. No identity matching takes place. A repeated field counts at most once per resource. Blank strings, nulls and empty containers are missing. False and zero count as present. Patient has a set of predefined R4 paths in addition to observed fields. Other resource types show observed paths. Missing optional fields are not conformance failures.
3. Select `person.json` and open **FML Transform**. Review the suggested Patient map and edit it with live diagnostics. Already structured FHIR resources default to pass-through. JSON Input remains available in the library for file drops and paste.
4. Run the pipeline. The header runs the data path to the first JSON Output. Each connected block can run its upstream chain. Only one incoming data edge and one IG per processor are supported. Load an optional local R4 .tgz in **IG Package** and choose the profile in **Validate**. No automatic dependency resolution or terminology binding checks. Review the paths, hints and issue counts. Try `invalid-patient.json` or `bundle.json`.
5. To enable optional **Codex** actions, install and sign into Codex CLI, then add `FHIR_AGENT=codex` to the API environment. The directory summary sends aggregate metadata only on request. **Improve FML with Codex** sends the visible draft, goal, profile URL, field paths and diagnostic hints. Review the payload for sensitive field names or code literals. The model receives no raw source document. Each loop allows up to three calls, runs local checks and keeps changes separate until accepted. Stopping the loop ignores pending results. An already submitted request can continue on the backend.
6. See [FHIR sandbox setup](FHIR-SANDBOX.md) for Docker or an external endpoint. **FHIR Server** requires a validated single resource or a collection Bundle and an explicit send action. A pipeline run alone never delivers data.

The browser saves and exports the graph layout. Source documents, maps, package bytes and reports are session-only. Download edited FML separately. The UI displays structural metadata and statistics. Source files remain unchanged. Only downstream blocks receive masked output when configured. Anyone with API access can retrieve source files, invoke configured agent reviews and request writes to the configured server.

## Checks

```sh
npm run build
node --test frontend/tests/*.mjs
cargo test --manifest-path backend/Cargo.toml --locked
cargo clippy --manifest-path backend/Cargo.toml --locked --all-targets -- -D warnings
```
