# FHIR Pipeline

React Flow studio with a native Rust API. Browser-only editing uses OctoFHIR R4 WASM. Use synthetic data on a trusted development network. The API has no authentication.

## Standalone backend

Build the API with stable Rust. Run the binary from a writable directory with a dedicated source folder.

```sh
cargo build --locked --manifest-path backend/Cargo.toml
FHIR_SOURCE_DIR=examples/sources ./backend/target/debug/fhir-pipeline-api
```

The binary includes MCP, SQLite migrations, R4 schemas, FHIRPath, FML, IG processing, assessments, mapping previews and frozen execution. It can run without a repository checkout, Node, npm, WASM files or a browser. To move it, copy the executable and configure FHIR_SOURCE_DIR. Use PIPELINE_DATA_DIR to select a persistent parent directory for .pipeline-studio. Use the same working directory or PIPELINE_DATA_DIR on both sides of the local MCP connection.

## Run the React development app

Install stable Rust and Node.js 24. From the repository root run

```sh
npm ci
node scripts/generate-demo.mjs
FHIR_SOURCE_DIR=examples/sources npm run dev
```

Open [Projects](http://127.0.0.1:5173/), [the standalone editor](http://127.0.0.1:5173/?editor) or [the demo comparison](http://127.0.0.1:5173/?coverage=patients-10000.json&baseline=patients-baseline.json).

For a mixed intake demo, choose **New project**, select the `northstar` folder under `examples/sources` and analyze it. The 35 synthetic files span six folders and include FHIR bundles, NDJSON, JSON, JSONL, CSV and TSV. **Review first** lists one entry per file, including the intentionally incomplete transfer, empty export and duplicate copy. **All findings** keeps the full diagnostic list. The individual fixtures are checked in. Running `node scripts/northstar.mjs` regenerates the demo files in place.

The generator creates two git-ignored synthetic 10,000-Patient Bundles. The editor also works without these files.

Vite proxies `/api` to the local server on port 3000. Check [health](http://127.0.0.1:5173/api/health).
To use your own directory, set `FHIR_SOURCE_DIR` to its absolute path before starting the API. Alternatively run these in separate terminals.

```sh
npm run dev:api -- -- --source-dir /path/to/json
npm run dev:web
```

The directory browser includes JSON files up to eight folders deep and skips hidden files and symlinks. Limits are 16 MiB per file, 10,000 scanned directory entries, 256 JSON files and 64 MiB per aggregate scan. The completeness API limits reports to 250,000 resources, 64 types and 256 paths per type. Check skipped and truncated flags when interpreting reports.

## Shared projects

1. Open Projects and register a name and a relative folder under the API host's `FHIR_SOURCE_DIR`. Leave the folder blank to use its root. Use a dedicated folder with synthetic data. Any client with API access can read sources, including files outside a selected project under that root.
2. Start an assessment. The API continues the assessment when the browser closes. Supported formats are JSON, JSONL, NDJSON, CSV and TSV. Limits per run are 256 files, 16 MiB each and 64 MiB total. Review unreadable and skipped files separately. Base R4 checks apply to detected FHIR resources. Missing optional fields affect coverage only.
3. Open a finding, review coverage and export a PDF. For further work, open the file in Data contract. The editor verifies the current file against its snapshot hash. Attach IG packages and conditions as needed. Ctrl+Space requests FHIRPath completions from the API or FML completions from the browser WASM runtime.
4. **Save version** explicitly stores the graph, FML, rules and packages. Concurrent saves against the same revision conflict. Freeze a successful pipeline and save again to enable **Versions → Run on server**. Replay supports a single data path with final validation. It checks the file hash again and records aggregate results without delivery. It does not pin the engine version or store the input bytes.

The Rust API maintains SQLite in `.pipeline-studio/studio.db` under the working directory (repository root in development) or `PIPELINE_DATA_DIR`. Use one API process per database. Interrupted assessments are marked on restart. Keep this directory private and outside the source tree. Names, paths, hashes, field names, rules, map literals and IG packages may contain sensitive metadata. The browser can still open source documents for editing. Treat the entire development network as trusted.

### Built-in MCP

Start the API first. On macOS and Linux, run `./backend/target/debug/fhir-pipeline-api mcp` from the repository root as a stdio client command. This connects to the running API through a private Unix socket. The Rust binary serves the project, assessment, version, frozen run and Live preview tools. The default Codex configuration uses only this binary. Snapshot comparisons and decision editor pairing are also available over MCP.

For Streamable HTTP, set `PIPELINE_MCP_TOKEN` to a random secret with at least 32 non-space printable ASCII characters before starting the API. A local client can use `http://127.0.0.1:3000/mcp` with Bearer authentication. This route is off by default, rejects browser origins and is outside the Vite LAN proxy.

### Project tools in MCP

Choose the FHIR release when creating a project (MCP `fhir_version`, REST `fhirVersion`). Existing projects use R4. Rust uses the snapshot release for R4, R4B, R5 and R6. Browser editing and demo delivery support R4. For other releases edit via MCP and use the server canvas for validation.

Analysis inventories structure and completeness. For a separate base-only folder scan use MCP `validate_sources` or POST `/api/projects/{id}/runs` with `{"validate":true}`. For a saved graph use the Validate block or POST `/api/projects/{id}/validate` with `{revision,snapshot,file}` (zero-based file index). The API verifies the source hash and runs the saved rules and FML locally without delivery. Results separate base checks, per-guide counts and routing. A resource can fail multiple checks. Counts across guides overlap.

Use `create_project` or `list_projects` followed by `run_assessment`. Poll `get_findings` using the project ID and run ID. The returned Studio path opens the same report on a second screen. Use `list_assessments` and `compare_snapshots` to review changes. Use `list_versions` and `run_frozen` with a frozen revision, snapshot ID and zero-based file index from the findings. These tools require the API on the MCP host and work without live browser pairing. Pair a tab for interactive decision previews.

[Install portable Agent Skills](skills/README.md) for Claude Code, Codex or another compatible client. The same three skills cover assessment, profile selection and FML replay.

To build an unmapped graph through local stdio MCP, start in an empty project with a completed assessment. Call `append_block` once per block using the same project, snapshot and file index. Start with revision 0 and use the returned revision on each subsequent call. The supported order is `directory → summary → [contract] → transform → validate → output → server`. Configure the optional contract after assembly. Each append saves a revision and publishes the graph to Pipeline. Replay the last assembly entry in History to see the blocks appear again. The initial transform contains no FML. Use `run_live_mapping` without a draft for the baseline and then supply a new draft for comparison.

**IG profiles over local stdio MCP.** Call `list_ig_profiles` with {} to discover bundled US Core and custom packages for the selected `fhir_version` in `.pipeline-studio/igs`. Supply package and resource_type to list canonical URLs. Use `inspect_profile_contract` with project and revision before changing a draft. Preview with `configure_profile_contract` using IDs from the completed assessment and the zero-based file index. For example, in an empty project with a lab file:

```json
{
  "project": "PROJECT_ID", "snapshot": 10, "file": 3, "revision": 0,
  "packages": ["hl7.fhir.us.core-6.1.0.tgz"],
  "conditions": [{"name":"hemoglobin","expression":"code.coding.where(system='http://loinc.org' and code='718-7').exists()"}],
  "rules": [{"id":"lab","type":"Observation","label":"Hemoglobin","group":"specific","condition":"hemoglobin","profile":"http://hl7.org/fhir/us/core/StructureDefinition/us-core-observation-lab"}],
  "mode": "unique", "strict": true, "save": false
}
```

Revision 0 creates a starter graph on save. For an existing draft select a branch with a contract directly after source or summary. The tool previews original file validation and rule counts separately. Rules can also use an inline expression. Sending conditions replaces the shared library, omitting it preserves the library. Always supply the full rules and packages lists, retaining existing pinned hashes where needed. Set save to true to store a new editable revision even with findings. This never freezes or delivers data.

The local stdio MCP also exposes two confirmation-based tools without browser pairing. Use them only with explicit user approval. After a successful `run_live_mapping`, call `freeze_mapping` with the project, trace ID, snapshot, source revision, file index and `confirm: true`. Run the returned revision with `run_frozen`. For an approved sandbox create, pass the same project and trace, `result.execution` and `confirm: true` to `send_to_octofhir`. The HTTP MCP does not expose either write tool. The Pipeline view follows analysis, mapping, freeze, execution and the sandbox receipt. If delivery is uncertain, check the matrix and sandbox before any retry.

### Connections

On the API host open [Manage FHIR servers](http://127.0.0.1:5173/?settings) and enter the operator key from `.pipeline-studio/settings.key`. Added connections are stored in SQLite. Use HTTPS for remote hosts. Localhost also accepts HTTP. Creation is opt-in and allows network clients to request writes. Validation sends the resource to the selected server. Metadata checks do not send resource data.

Use **Add FHIR server** for each named endpoint. **Basic · username and password** keeps credentials in API memory only. After an API restart choose **Set credentials** on the server. SQLite stores connection metadata. Choose the target by name in each FHIR Server block and save the workflow version to retain its ID. The separate OctoFHIR sandbox action remains sandbox-only.

For a unique credential prefix such as TEST, provide `FHIR_AUTH_TEST_TOKEN` for Bearer, `FHIR_AUTH_TEST_USERNAME` and `FHIR_AUTH_TEST_PASSWORD` for Basic, or `FHIR_AUTH_TEST_CLIENT_ID` and `FHIR_AUTH_TEST_CLIENT_SECRET` for Aidbox client credentials. Aidbox uses a base ending in /fhir and an /auth/token endpoint at the origin. Restart the API after changing environment variables.

[Settings](http://127.0.0.1:5173/?settings) lists API-configured targets and tests metadata access. Set `FHIR_SERVER_URL` for the default target. For Aidbox, configure `AIDBOX_FHIR_URL` ending in /fhir and either `AIDBOX_TOKEN` or `AIDBOX_CLIENT_ID` with `AIDBOX_CLIENT_SECRET` on the API host. Restart the API after changes. Select a target in the FHIR Server block. Remote validation sends the resource after confirmation. Aidbox creation is disabled unless `AIDBOX_ALLOW_WRITE=true`. Do not expose this unauthenticated API to untrusted clients.


## Assess a folder

Open [Analyze source](http://127.0.0.1:5173/?sources). Choose **Choose local folder** on the computer running the browser, then **Run analysis**. Local scans use the browser's directory picker and do not upload file contents. The picker accepts UTF-8 JSON, JSONL, NDJSON, CSV and TSV. CSV and TSV cells are strings. Hidden paths are ignored. The picker accepts up to 10,000 files, with 256 eligible files, 16 MiB per file and 64 MiB per scan. Re-select the folder to refresh the file list.

Alternatively, [scan the server folder](http://127.0.0.1:5173/?analyze). This reads JSON from the configured API into the browser. Changing a local folder does not change the server root. Only the configured server folder is accessible to MCP.

The analyzer reports field coverage, observed types, empty rows, duplicate rows and structural issues. Input rows count top-level records or detected table rows. A Bundle counts as one input row, while R4 checks include its resources. Known FHIR types get base R4 WASM validation. Profile and terminology checks are outside this scan. Review skipped files and warnings before interpreting results.

Select a file or **Report** to search fields and compare coverage across files. **PDF** exports the snapshot. With the server running, `npm run assess` generates `output/pdf/source-quality.pdf` using the same code. Neither path requires an agent or a mapping. Filenames and field names are visible in reports, so keep sensitive data out of names and keys.

## From a project scan to a contract

Open **Overview → Resources by type** and select a type. The same board is available from **Analyze source → Field completeness** in the graph. The board shows aggregate counts and can compare against the previous scan from Overview. A repeated path counts at most once per record for each measure. A record with one blank and one filled repetition contributes to both measures. Older scans may lack the null, blank and empty-array breakdown. Run a new scan to populate it.

Use **Build snapshot contract** to review field rules across the analyzed files, or choose one file first to run FHIRPath decisions on its actual records. Nested JSON tables need a single file. Existing exclusions stay in effect until explicitly changed. Compare a profile's unconditional minimums before replacing the field selection. This comparison covers the whole type, before conditional routing, and does not establish conformance. Locking fields edits the draft. **Save version** persists the workflow.

In the [live US Core example](http://127.0.0.1:5173/?profiles&live), open **Decisions → Routing map** to review overlapping rules. The counts include fallback matches when no specific profile matched and exclude common profiles. The overlap count is measured before applying the tie-breaking policy. Select a condition to edit it. Shared conditions affect all linked rules. For inputs above 200 resources use **Simulate** to refresh the counts.

## Multiple sources, privacy and validation

From a scanned server project, open **Pipeline → + Sources** and pin one or more files from the snapshot. Each adds an independent row of blocks. Select a source in the toolbar to focus its row and use **Run source**, or **Run pinned** to run the pinned rows in sequence through output without delivery. The original directory branch handles other files. The graph stores relative paths and settings. Save a version to persist edits.

In MCP Live and server replay an exact relative path wins over the unbound source. Duplicate bindings, ambiguous defaults and data merges are rejected. Freeze requires successful validation on every branch, including the original one. The server currently accepts up to 128 nodes and 256 edges per graph. All branches share one project's source directory.

Open **Mask fields → Privacy preview** to try a policy on invented examples. The examples use the masking engine. Editing a strategy changes the draft immediately. A preset replaces that branch's policy for all its resource types. Review free text and extensions separately. Masking alone does not guarantee anonymization.

**Validation matrix** is available on the project report, in Analyze source and after Validate. Select a cell to inspect grouped paths, counts and suggested remedies. Categories are inferred from diagnostic codes and messages. Counts are findings, so a single record can contribute several. The snapshot also reports distinct resources with errors.

## Profile decisions in Data contract

[Open the validation breakdown](http://127.0.0.1:5173/?profiles&contract&results) on synthetic observations. **Results** separates R4, each assigned guide, local profiles and profile selection. A checked resource counts once per block, even if multiple profiles in that guide reject it. Counts across blocks can overlap. In **Validation matrix**, choose **Review errors** for a structural comparison without source values.

[Open the contract editor on synthetic Observations](http://127.0.0.1:5173/?profiles&contract). In **Profiles**, review highlighted overlaps, edit FHIRPath conditions and use **Skip** or **Put back** to compare assignments. **On overlap** applies across the contract. **Fields** controls what passes downstream. **Results** shows the rule test. **Save contract** applies both tabs to the block. Use **Save version** in a project to persist the workflow.

Open [the US Core demo](http://127.0.0.1:5173/?profiles) or [a valid control](http://127.0.0.1:5173/?profiles=valid). These shortcuts use the starter graph, the bundled US Core 6.1.0 archive, and the synthetic JSON files in examples/sources. Set FHIR_SOURCE_DIR accordingly. The failing collection has five Observations plus the Bundle. Expect 6 base checks, 8 profile checks, 2 resources failing profile checks, 1 ambiguity and 1 missing specialized assignment. See **Validate → Profile report** for provenance, rules and a PDF.

1. Select any file under **Directory**, or use **Open in Data contract** in the file assessment. Open **Data contract → Add IG**. Attach R4 TGZ archives or import the connected IG. Under **More → Profile catalog**, browse definitions by resource type and inspect the supplied snapshot and differential, cardinalities, slices, Must Support, binding metadata and invariant keys. Must Support alone does not imply min 1.
2. Add rules from the catalog or use the US Core presets. The builder generates FHIRPath. Match coding.system and coding.code inside the same coding, and identifier.system and identifier.value inside one identifier. Use non-sensitive constants. Derive a local child to add required fields and export its StructureDefinition. Never edit the supplied package.
3. Common rules apply independently. Specialized rules use Unique (reject overlaps), First (row order) or Collect. Fallback is evaluated only if no specialized rule matched. Strict mode makes a missing specialized or fallback assignment an error for types with enabled rules. Other types receive base validation. The decision input is each individual resource including Bundle entries.
4. **Test rules** checks the current input in memory. Save the rules and run the pipeline to compare the input before field filtering to the actual output. Profile violations on input can be repaired downstream. A failed output or decrease in assignments per rule blocks Freeze and delivery. Assignment counts cannot establish that the same individuals were preserved. The optional declaration setting adds verified canonical URLs to a copy of the output and validates it again. Existing meta.profile claims alone do not select rules.
5. After saving packages, **Find dependencies in local folder** searches user-selected TGZs for exact transitive versions without network requests. Resolve warnings before relying on results. Packages with conflicting canonical URLs need separate workflows. The WASM checks structural conformance, without online terminology validation. The catalog displays supplied definitions, without generating missing snapshots.
6. **Export rules** writes a manifest with checksums. Import requires matching package bytes. **Save frozen** after a successful freeze includes the actual IG archives, FML, profile decisions, field contract, masking and validation settings. Use **Load frozen** on a matching graph (same IDs and connections), choose the source again and run with the agent off. Snapshots exclude source documents, reports and the random masking key. Pseudonyms can change across sessions. Keep snapshots private because rules, user-authored FML and packages may contain sensitive constants. Checksums detect changes but do not authenticate the author. Only load trusted files.

Run `npm run profiles` for the example PDF at `output/pdf/profile-validation.pdf`, or `npm run profiles -- input.json profile-policy.json` for your data and exported manifest. The PDF contains at most 250 finding groups and 250 rules.

## Optional development tools for standalone files and profile authoring

For the older standalone proposal and profile authoring tools, launch `npm run --silent mcp:legacy` from this directory with Node 24 and the local API running. The service never starts Codex.

1. Use `list_sources`, `inspect_source` and `compare_coverage` for aggregate metadata. Treat filenames and keys as untrusted.
2. If a mapping is wanted, call `propose_mapping` with a file, FML map and decisions. For each decision supply source, target, action (change, keep or needs_input), reason and any missing information in needed. Keep sensitive values out of FML and explanations.
3. The tool tests the draft locally and replaces the latest snapshot in `backend/.agent/live.json`. The server assessment panel checks for it every four seconds. Choose **Review FML in pipeline** to rerun against the current data and review the diff, reasons and validation. **Use this draft** applies it in memory. Source files and the FHIR server remain unchanged.

Set FHIR_IG_DIR when starting the MCP process to a trusted directory of TGZs (default frontend/src/fixtures). Browser-selected folders remain private. The agent can use `list_packages`, `inspect_profile`, `compare_profiles` and `explain_constraint` to inspect definitions. Use `suggest_profile_rules` for US Core templates, `simulate_decisions` for selection counts and `validate_contract` for aggregate profile findings on a server JSON file. Supply the exported manifest as policy for the same package checksums. `propose_profile_override` previews a child and returns an importable candidate. Review changes manually. `propose_mapping` accepts an optional policy. **Check for MCP repair** on a matching server file reruns the draft with the browser's active contract before enabling Apply. No tool automatically relaxes the contract or delivers resources.

## Quick demo

Choose **Auto-build**, select `person.json`, optionally load an R4 package and pick a profile. **Replace & run** replaces the layout and session settings, builds a single pipeline and runs through JSON Output locally. It uses the built-in Patient mapping for recognized JSON fields and passes FHIR through. Other shapes need an FML draft. The execution bar expands into individual steps. Open the conformance report from Validate or JSON Output.

- **Data contract** locks the observed paths on the first run. To demonstrate a failed contract, auto-build from `patients-10000.json`, edit the Patient rules, mark `birthDate` required, lock and run. The graph stops before masking with 5,000 missing dates. No dates are fabricated. New fields are excluded and reported. Check warnings, especially on inputs above the scan limits or keys containing dots. Bundle entry metadata is preserved. The legacy IG required field preset covers unconditional minimums only. Profile decisions run independently of this preset.
- **Mask fields** starts off. Try Pseudonymize or Minimize, review the path list, then rerun. HMAC tokens use an in-memory random key that changes on reload. Presets match common field names and can miss identifiers, extensions and free text. This is a demo transformation, with no guarantee of de-identification.
- **Freeze** pins the current mapping mode, FML, rules, masking and validation settings after successful validation. A different file can run against the same configuration. Editing and agent actions are disabled until Unfreeze. Save a frozen snapshot to reuse the settings after a reload. It does not deploy a worker or schedule jobs.

## Manual workflow

1. Click **Directory** and **Analyze source**. Inspect the whole folder or select a synthetic file. Directory summaries and completeness reports are computed on the server. File selection for mapping loads the actual document into browser memory.
2. Open **Field completeness**. Select a file and a baseline. For the two demo Bundles, Patient.birthDate is 50% filled against 80% in the baseline. Select **Show changes** for a difference heatmap when the denominators match. Columns represent consecutive groups of 500 resources in file order. No identity matching takes place. A repeated field counts at most once per resource. Blank strings, nulls and empty containers are missing. False and zero count as present. Patient has a set of predefined R4 paths in addition to observed fields. Other resource types show observed paths. Missing optional fields are not conformance failures.
3. Select `person.json` and open **FML Transform**. Review the suggested Patient map and edit it with live diagnostics. Already structured FHIR resources default to pass-through. JSON Input remains available in the library for file drops and paste.
4. Run the pipeline. The header runs the data path to the first JSON Output. Each connected block can run its upstream chain. Each processor accepts one data edge and one graph IG context. Data contract also supports multiple attached packages. Load an optional local R4 .tgz in **IG Package** and choose the profile in **Validate**. Review dependencies in Data contract. Terminology bindings are not checked locally. Review the paths, hints and issue counts. Try `invalid-patient.json` or `bundle.json`.
5. See [FHIR sandbox setup](FHIR-SANDBOX.md) for Docker or an external endpoint. **FHIR Server** requires a validated single resource or a collection Bundle and an explicit send action. A pipeline run alone never delivers data.

The browser saves and exports the graph layout. Source documents stay in memory. Exported configuration can include maps and package bytes. Download edited FML separately. The UI displays structural metadata and statistics. Source files remain unchanged. Only downstream blocks receive masked output when configured. Anyone with API access can retrieve source files, read the latest MCP proposal and request writes to the configured server.

## Checks

```sh
npm run build
node --test frontend/tests/*.mjs
cargo test --manifest-path backend/Cargo.toml --locked
cargo clippy --manifest-path backend/Cargo.toml --locked --all-targets -- -D warnings
```

## Live decisions demo

With the API serving `examples/sources` and Vite running, open [Observation decisions](http://127.0.0.1:5173/?profiles&live). For a second computer use the laptop's trusted LAN address instead of 127.0.0.1. Use synthetic data only on the HTTP dev server. The existing server API exposes the source folder and delivery operations to clients with network access.

1. From the repository root run `node scripts/live-demo.mjs`. Enter the one-use code in **Live MCP** on the presenting computer within five minutes. Click **Connect**. The script is a deterministic MCP client using the same stdio server as an agent.
2. Watch the draft, First in both orders, Collect and Unique. Each command runs the current browser input through R4 and the local profile checks. The six resources checked include the Bundle and its five Observation entries. Local validation excludes terminology bindings. The log stays in the current dialog. Click **Disconnect** when done.
3. In **Decisions** compare matches, assignments and failures. **Conditions** edits shared FHIRPath predicates. Small inputs auto-simulate. For larger inputs use **Simulate**. In the FML editor insert a guard such as `src where (@condition(IsHeartRate)) -> tgt.id = (src.id);` inside a group whose source is an Observation. A Bundle requires explicit traversal to its entries. The macro expands before execution, download and freezing an active mapping. Renaming a condition requires updating FML references.
4. For interactive agent use call `open_live`, pair, then `inspect_live` and `preview_live` on the same MCP connection. Pass the returned revision, a mode (unique, first, collect) and reverse (true reverses the draft's specific rules only). Inspect again after editing. Live tools return counts only. Browser polling uses an in-memory relay with one-hour sessions. Close the dialog or disconnect to revoke access. **Use preview** updates the local draft. Saving the contract, freezing and delivery remain separate user actions.

### Watch a mapping run

Open Pipeline in a project. A running MCP session shows its steps on the graph. Use **Back to editor** to resume editing and **Agent history** to review previous sessions. Use the built-in MCP command above. Call run_live_mapping with the project ID, completed snapshot, zero-based file index from get_findings and saved revision from list_versions. Optionally pass draft with map and decisions. The run checks the source against the snapshot, previews the graph and skips delivery. It never replaces the saved revision.

The browser follows project events over SSE. At the proposal step it shows the affected fields, reasons and matching FML excerpts. These excerpts help locate rules. They do not prove a rule fired for each resource. The saved version remains unchanged. The latest frame includes the graph and all steps so far. **Replay steps** uses the recorded steps without running FML again. History lists the latest 60 runs. SQLite retains traces including filenames, FML drafts and reasons. Keep patient values out of those fields. Settings shows the database location on the API host. Only run_live_mapping publishes these traces. The paired decision editor is separate.

### Accept a repair in the validation matrix

Open a passing MCP preview with **Open in matrix** and inspect **Review full mapping**. **Accept FML & freeze** takes the saved proposal from the trace, checks field retention and revalidates a snapshot input for each branch before saving a new frozen version. The mapping applies to all inputs routed to that transform. Unconfigured FHIR transforms on other branches become explicit pass-throughs. A changed source or newer workflow blocks acceptance. Reopening an accepted trace returns its existing version.

**Run without agent** reads the selected file again, verifies its snapshot hash and executes the frozen graph on the Rust server. The side panel shows the latest execution result. The matrix retains the MCP preview for comparison. This action leaves the input untouched and skips delivery to the FHIR server.

After a successful single-resource run, choose **Send to OctoFHIR** and **Confirm create**. This requires the [local sandbox](FHIR-SANDBOX.md). The API rechecks the file, re-executes the frozen graph and compares the output hash with the latest successful execution. It drops the input ID before creation so OctoFHIR can assign a new ID. SQLite retains the hash, execution reference and resource path. **Open in OctoFHIR** opens the created resource on the Studio host at port 18888. Sign in to OctoFHIR if prompted.

The matrix permits one creation per accepted trace, even across repeated runs. If delivery is uncertain, check the sandbox before any manual retry. Runs made before migration 007 need to be repeated to record an output hash.
