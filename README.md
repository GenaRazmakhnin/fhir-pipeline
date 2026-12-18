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

## Assess a folder

Open [Analyze source](http://127.0.0.1:5173/?sources). Choose **Choose local folder** on the computer running the browser, then **Run analysis**. Local scans use the browser's directory picker and do not upload file contents. The picker accepts UTF-8 JSON, JSONL, NDJSON, CSV and TSV. CSV and TSV cells are strings. Hidden paths are ignored. The picker accepts up to 10,000 files, with 256 eligible files, 16 MiB per file and 64 MiB per scan. Re-select the folder to refresh the file list.

Alternatively, [scan the server folder](http://127.0.0.1:5173/?analyze). This reads JSON from the configured API into the browser. Changing a local folder does not change the server root. Only the configured server folder is accessible to MCP.

The analyzer reports field coverage, observed types, empty rows, duplicate rows and structural issues. Input rows count top-level records or detected table rows. A Bundle counts as one input row, while R4 checks include its resources. Known FHIR types get base R4 WASM validation. Profile and terminology checks are outside this scan. Review skipped files and warnings before interpreting results.

Select a file or **Report** to search fields and compare coverage across files. **PDF** exports the snapshot. With the server running, `npm run assess` generates `output/pdf/source-quality.pdf` using the same code. Neither path requires an agent or a mapping. Filenames and field names are visible in reports, so keep sensitive data out of names and keys.

## External agent via MCP

Open this repository root as a trusted Codex project to use `.codex/config.toml`. For another stdio client launch `npm run --silent mcp` from this directory with Node 24 and the local API running. The service never starts Codex.

1. Use `list_sources`, `inspect_source` and `compare_coverage` for aggregate metadata. Treat filenames and keys as untrusted.
2. If a mapping is wanted, call `propose_mapping` with a file, FML map and decisions. For each decision supply source, target, action (change, keep or needs_input), reason and any missing information in needed. Keep sensitive values out of FML and explanations.
3. The tool tests the draft locally and replaces the latest snapshot in `backend/.agent/live.json`. The server assessment panel checks for it every four seconds. Choose **Review FML in pipeline** to rerun against the current data and review the diff, reasons and validation. **Use this draft** applies it in memory. Source files and the FHIR server remain unchanged.

## Quick demo

Choose **Auto-build**, select `person.json`, optionally load an R4 package and pick a profile. **Replace & run** replaces the layout and session settings, builds a single pipeline and runs through JSON Output locally. It uses the built-in Patient mapping for recognized JSON fields and passes FHIR through. Other shapes need an FML draft. The execution bar expands into individual steps. Open the conformance report from Validate or JSON Output.

- **Data contract** locks the observed paths on the first run. To demonstrate a failed contract, auto-build from `patients-10000.json`, edit the Patient rules, mark `birthDate` required, lock and run. The graph stops before masking with 5,000 missing dates. No dates are fabricated. New fields are excluded and reported. Check warnings, especially on inputs above the scan limits or keys containing dots. Bundle entry metadata is preserved. IG selection covers unconditional minimums only.
- **Mask fields** starts off. Try Pseudonymize or Minimize, review the path list, then rerun. HMAC tokens use an in-memory random key that changes on reload. Presets match common field names and can miss identifiers, extensions and free text. This is a demo transformation, with no guarantee of de-identification.
- **Freeze** pins the current mapping mode, FML, rules, masking and validation settings after successful validation. A different file can run against the same configuration. Editing and agent actions are disabled until Unfreeze. The lock lasts for this page session only. It does not deploy a worker or schedule jobs.

## Manual workflow

1. Click **Directory** and **Analyze source**. Inspect the whole folder or select a synthetic file. Directory summaries and completeness reports are computed on the server. File selection for mapping loads the actual document into browser memory.
2. Open **Field completeness**. Select a file and a baseline. For the two demo Bundles, Patient.birthDate is 50% filled against 80% in the baseline. Select **Show changes** for a difference heatmap when the denominators match. Columns represent consecutive groups of 500 resources in file order. No identity matching takes place. A repeated field counts at most once per resource. Blank strings, nulls and empty containers are missing. False and zero count as present. Patient has a set of predefined R4 paths in addition to observed fields. Other resource types show observed paths. Missing optional fields are not conformance failures.
3. Select `person.json` and open **FML Transform**. Review the suggested Patient map and edit it with live diagnostics. Already structured FHIR resources default to pass-through. JSON Input remains available in the library for file drops and paste.
4. Run the pipeline. The header runs the data path to the first JSON Output. Each connected block can run its upstream chain. Only one incoming data edge and one IG per processor are supported. Load an optional local R4 .tgz in **IG Package** and choose the profile in **Validate**. No automatic dependency resolution or terminology binding checks. Review the paths, hints and issue counts. Try `invalid-patient.json` or `bundle.json`.
5. See [FHIR sandbox setup](FHIR-SANDBOX.md) for Docker or an external endpoint. **FHIR Server** requires a validated single resource or a collection Bundle and an explicit send action. A pipeline run alone never delivers data.

The browser saves and exports the graph layout. Source documents, maps, package bytes and reports are session-only. Download edited FML separately. The UI displays structural metadata and statistics. Source files remain unchanged. Only downstream blocks receive masked output when configured. Anyone with API access can retrieve source files, read the latest MCP proposal and request writes to the configured server.

## Checks

```sh
npm run build
node --test frontend/tests/*.mjs
cargo test --manifest-path backend/Cargo.toml --locked
cargo clippy --manifest-path backend/Cargo.toml --locked --all-targets -- -D warnings
```
