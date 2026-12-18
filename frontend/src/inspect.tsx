import { ValidationSummary, ProfileFindings } from "./ValidationSummary";
import { ErrorMatrix } from "./ErrorMatrix";
import { addServerURL, type Connection } from "./Connections";
import { ProfileSummary } from "./ProfileSummary";
import { ProfileEditor } from "./ProfileEditor";
import { ProfileReport } from "./ProfileReport";
import { activePolicy } from "./profilePolicy";
import { DirectoryPicker } from "./DirectoryPicker";
import { Comparison } from "./Diagnostics";
import { snapshotContractGroups } from "./contract";

import MaskEditor from "./MaskEditor";
import ConformanceReport from "./ConformanceReport";
import { CoverageButton } from "./Heatmap";
import { Folder } from "./Folder";
import { Loop, History } from "./Loop";
import FmlEditor from "./FmlEditor";
import { useEffect, useState, useMemo, useRef } from "react";
import {
  FileJson,
  RefreshCw,
  Upload,
  X,
  Trash2,
  Play,
  Sparkles,
  ChevronRight,
  FolderOpen,
  FileUp,
} from "lucide-react";
import { Glyph, type Block } from "./blocks";
import { inventory, request } from "./inventory";
import { parse, type Runtime, type Report } from "./runtime";
import { inspectIG, propose } from "./engine";
import "./inspect.css";

function Download({ value, name }: { value: unknown; name: string }) {
  return (
    <button
      className="minor"
      onClick={() => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(
          new Blob([JSON.stringify(value, null, 2)], {
            type: "application/json",
          })
        );
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }}
    >
      Download JSON
    </button>
  );
}
function Preview({ value }: { value: unknown }) {
  const info = useMemo(() => inventory(value), [value]);
  return (
    <details className="structure">
      <summary>
        Structure · {info.paths.length} paths {info.sampled ? "(sampled)" : ""}
      </summary>
      <pre>{info.paths.join("\n")}</pre>
    </details>
  );
}

type Props = { node: Block; rt: Runtime; go: (id?: string) => void };
function Source({ node, rt }: Props) {
  const r = rt.records[node.id];
  const [mode, tab] = useState(
    node.data.kind === "directory" ? "Directory" : "Paste JSON"
  );
  const [list, update] = useState<{
    configured: boolean;
    directory: string;
    files: { path: string; size: number }[];
  }>();
  const [message, warn] = useState("");
  const [waiting, wait] = useState(false);
  const [filter, search] = useState("");
  const token = useRef(0);
  function accept(raw: string, name: string) {
    try {
      const input = parse(raw);
      rt.patch(node.id, { input, name, status: name });
      warn("");
    } catch (e) {
      warn("Invalid JSON. Check syntax and paste again.");
      rt.patch(node.id, { input: undefined, name: undefined });
    }
  }
  async function load(file: File | string) {
    const t = ++token.current;
    wait(true);
    warn("");
    try {
      if (typeof file !== "string" && file.size > 16 * 1024 * 1024)
        throw new Error("Maximum file size is 16 MiB.");
      const raw =
        typeof file === "string"
          ? JSON.stringify(
              await rt.scan.get(
                "sources/file?path=" + encodeURIComponent(file)
              ),
              null,
              2
            )
          : await file.text();
      if (t === token.current)
        accept(raw, typeof file === "string" ? file : file.name);
    } catch (e) {
      if (t === token.current) {
        rt.patch(node.id, { input: undefined, name: undefined });

        warn(String(e));
      }
    } finally {
      if (t === token.current) wait(false);
    }
  }
  function refresh() {
    warn("");
    rt.scan
      .get("sources")
      .then(update)
      .catch((e) => warn(String(e)));
  }
  useEffect(() => {
    if (mode === "Directory") refresh();
  }, [mode, rt.scan.get]);
  return (
    <>
      {node.data.kind === "input" && (
        <div className="tabs">
          {["Paste JSON", "Upload", "Directory"].map((m) => (
            <button
              key={m}
              className={mode === m ? "chosen" : ""}
              onClick={() => {
                tab(m);
                warn("");
              }}
            >
              {m}
            </button>
          ))}
        </div>
      )}
      {mode === "Paste JSON" && (
        <textarea
          readOnly
          aria-label="JSON input"
          placeholder="Paste JSON here. Only field names and counts will be shown."
          value=""
          onPaste={(e) => {
            e.preventDefault();
            accept(e.clipboardData.getData("text"), "Pasted JSON");
          }}
        />
      )}
      {mode === "Upload" && (
        <label
          className="drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer.files[0]) void load(e.dataTransfer.files[0]);
          }}
        >
          <FileUp />
          Drop a JSON file or click to browse
          <input
            hidden
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void load(file);
              e.target.value = "";
            }}
          />
        </label>
      )}
      {mode === "Directory" && (
        <>
          <DirectoryPicker rt={rt} source={node.id} />
          <div className="line">
            <FolderOpen size={17} />
            {list?.directory || "Backend directory"}
            <button title="Refresh files" onClick={refresh}>
              <RefreshCw />
            </button>
          </div>
          {list?.configured ? (
            <>
              <input
                className="field"
                type="search"
                placeholder="Find a file"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
              <div className="files">
                {list.files
                  .filter((f) =>
                    f.path.toLowerCase().includes(filter.toLowerCase())
                  )
                  .map((f) => (
                    <div key={f.path} className="source-choice">
                      <button
                        className={r?.name === f.path ? "chosen" : ""}
                        disabled={!!rt.busy}
                        onClick={() => {
                          const pinned = rt.pinnedSource(f.path);
                          if (pinned) rt.edit(pinned);
                          else void load(f.path);
                        }}
                      >
                        <FileJson />
                        <span title={f.path}>{f.path}</span>
                        <small>
                          {rt.pinnedSource(f.path)
                            ? "Pinned ↗"
                            : Math.ceil(f.size / 1024) + " KB"}
                        </small>
                      </button>
                    </div>
                  ))}
                {!list.files.length && <p>No supported files found.</p>}
              </div>
            </>
          ) : (
            list && (
              <p>
                Start the API with FHIR_SOURCE_DIR pointing to your JSON
                directory.
              </p>
            )
          )}
        </>
      )}
      {waiting && <p>Loading…</p>}
      {message && <p className="bad">{message}</p>}
      {r?.input !== undefined && (
        <>
          <div className="line source-name">
            {r.name}
            <button
              onClick={() => {
                rt.patch(node.id, { input: undefined, name: undefined });
              }}
            >
              Clear
            </button>
          </div>
          <CoverageButton data={r.input} />
          <Preview value={r.input} />
        </>
      )}
    </>
  );
}

function Review({
  rt,
  id,
  value,
  report,
}: {
  value: unknown;
  rt: Runtime;
  id: string;
  report?: Report;
}) {
  const info = useMemo(() => inventory(value), [value]);

  return (
    <>
      {!report && (
        <>
          <div className="stats">
            {[
              [info.records, "Top-level"],
              [info.bundles, "Bundles"],
              [info.entries, "Entries"],
            ].map(([n, k]) => (
              <div key={k}>
                <strong>{n}</strong>
                {k}
              </div>
            ))}
          </div>
          <h3>{info.fhir ? "FHIR inventory" : "Source inventory"}</h3>
          {info.counts.map(([k, n]) => (
            <div className="line" key={k}>
              {k}
              <b>{n}</b>
            </div>
          ))}
          {info.missing > 0 && (
            <p>
              {info.missing} item(s) without resourceType.{" "}
              {propose(value)
                ? "Patient mapping available."
                : "Review the source before mapping."}
            </p>
          )}
          <details>
            <summary>
              {info.paths.length} field paths {info.sampled ? "(sampled)" : ""}
            </summary>
            <pre>{info.paths.join("\n")}</pre>
          </details>
        </>
      )}
    </>
  );
}

function Findings({ report, previous }: { report: Report; previous?: Report }) {
  const [limit, showMore] = useState(100);
  const errors = report.issues.filter((i) => i.severity === "error").length;
  return (
    <>
      <div className={report.valid ? "good" : "bad"}>
        <b>
          {report.valid ? "Passed" : "Failed"} · {report.checked} checked
        </b>
        <br />
        {errors} {errors === 1 ? "error" : "errors"} ·{" "}
        {report.issues.length - errors} warnings
        {previous && (
          <div>
            Previous run · {previous.issues.length}{" "}
            {previous.issues.length === 1 ? "issue" : "issues"}
          </div>
        )}
      </div>
      {report.issues.slice(0, limit).map((i, index) => (
        <div className="issue" key={index}>
          <code>
            {i.severity} · {i.path}
          </code>
          <strong>{i.message}</strong>
          {i.hint}
        </div>
      ))}
      {report.issues.length > limit && (
        <button onClick={() => showMore(limit + 100)}>More issues · {report.issues.length - limit} remaining</button>
      )}
      <Download value={report} name="conformance.json" />
    </>
  );
}
function Server({ rt, node }: Props) {
  const [servers, update] = useState<Connection[]>([]);
  const [error, warn] = useState(""),
    [checking, wait] = useState(false);
  const [check, set] = useState<{ data: unknown; result: string }>();
  useEffect(() => {
    const refresh = () =>
      request("destination")
        .then((r) => {
          update(r.connections);
          warn("");
        })
        .catch(() => warn("Cannot load connections"));
    void refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const r = rt.records[node.id];
  const server = servers.find((t) => t.id === (r?.connection ?? "default"));
  return (
    <>
      <h3>FHIR connection</h3>
      <select
        className="field"
        aria-label="FHIR connection"
        value={r?.connection ?? "default"}
        disabled={!!rt.busy || rt.frozen || checking}
        onChange={(e) => {
          set(undefined);
          rt.patch(node.id, { connection: e.target.value });
        }}
      >
        {!servers.some((s) => s.id === "default") && (
          <option value="default">Select a server</option>
        )}
        {r?.connection && r.connection !== "default" && !server && (
          <option value={r.connection}>Connection unavailable</option>
        )}
        {servers.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}{t.locked ? " · credentials needed" : ""}
          </option>
        ))}
      </select>
      <p>{error || server?.url || "Connection unavailable"}</p>
      {server?.locked && <p role="alert">Set Basic credentials in Settings on the API host.</p>}
      <div className="ms-row">
        <a className="minor" href={addServerURL} target="_blank" rel="noopener noreferrer">+ Add FHIR server ↗</a>
        <a href="/settings" target="_blank" rel="noopener">Manage servers ↗</a>
      </div>
      <p>
        A collection Bundle is sent as one resource. Remote checks send the
        prepared payload without creating it.
      </p>
      <button
        className="minor"
        disabled={!server || server.locked || checking || !!rt.busy || r?.output === undefined}
        onClick={async () => {
          if (
            !server ||
            !confirm("Send this resource for validation to " + server.url + "?")
          )
            return;
          wait(true);
          set(undefined);
          try {
            const result = await request("destination", {
              connection: server.id,
              confirm: true,
              validate_only: true,
              resource: r.output,
            });
            set({
              data: r.output,
              result: result.valid
                ? "Remote check passed"
                : "Failed remote validation · " + result.errors + " errors",
            });
          } catch (e) {
            set({
              data: r.output,
              result: e instanceof Error ? e.message : "Remote check failed",
            });
          } finally {
            wait(false);
          }
        }}
      >
        {checking ? "Validating…" : "Check on server"}
      </button>
      {check && check.data === r?.output && <p role="status">{check.result}</p>}
      {r?.output !== undefined && <Preview value={r.output} />}
      <button
        className="primary"
        disabled={
          !server?.writable ||
          server.locked ||
          checking ||
          !!rt.busy ||
          r?.output === undefined ||
          !!r?.response
        }
        onClick={() => {
          if (confirm("Send this resource to " + server?.url + "?"))
            void rt.deliver(node);
        }}
      >
        <Upload />
        {server && !server.writable ? "Validation only" : "Send to server"}
      </button>
      {r?.response !== undefined && (
        <>
          <h3>Server response</h3>
          <div className="good">HTTP {String(r.response)} · Created</div>
        </>
      )}
    </>
  );
}

function RunSummary({ rt, node, go }: Props) {
  const path = rt.ancestors(node.id).reverse();
  const output = rt.records[node.id].output;
  const info = useMemo(() => inventory(output), [output]);
  return (
    <>
      <h3>Output overview</h3>
      <div className="result-types">
        {info.counts.map(([type, n]) => (
          <span key={type}>
            {type} · {n.toLocaleString()}
          </span>
        ))}
      </div>
      <div className="result-stages">
        {path.map((n) => {
          const r = rt.records[n.id];
          return (
            <button key={n.id} onClick={() => go(n.id)}>
              <Glyph kind={n.data.kind} />
              {n.data.label}
              <small>{r?.status}</small>
            </button>
          );
        })}
      </div>
      <p>
        Only structure and counts are shown. Delivery requires confirmation.
      </p>
    </>
  );
}
export function Inspector(
  props: Props & {
    serverCheck?: import("react").ReactNode;
    contractFocus?: string;
    contractOpen: boolean;
    setContractOpen: (open: boolean) => void;
    focusContract: (type?: string) => void;
    rename: (name: string) => void;
    remove: () => void;
    nodes: Block[];
  }
) {
  const { node, rt, go, nodes } = props;
  const {
    id,
    data: { kind, label },
  } = node;
  const r = rt.records[id] ?? {};
  const parent = rt.parent(id);
  const input = rt.upstream(id);
  const pkg = rt.context(id);
  const snapshot =
    (kind === "contract" || kind === "mask") &&
    input === undefined &&
    rt.ancestors(id).some((n) => n.data.kind === "summary")
      ? rt.reportFor(id)
      : undefined;
  const snapshotGroups = useMemo(
    () => snapshot && snapshotContractGroups(snapshot.files),
    [snapshot]
  );
  const pass = useMemo(
    () =>
      r.pass ??
      (kind === "transform" && input !== undefined && inventory(input).fhir),
    [kind, input, r.pass]
  );
  const [error, warn] = useState("");
  const next = nodes.find((n) => rt.parent(n.id)?.id === id);
  const [loading, setLoading] = useState(false);
  const validation =
    next?.data.kind === "validate" ? rt.records[next.id] : undefined;
  const last = validation?.report ?? validation?.previous;
  const sourceReport = rt
    .ancestors(id)
    .map((n) => rt.records[n.id]?.sourceReport)
    .find(Boolean);
  const contractNode = rt.ancestors(id).find((n) => n.data.kind === "contract");
  const contractRecord = contractNode ? rt.records[contractNode.id] : undefined;
  const active = activePolicy(contractRecord?.policy);
  const profileResult =
    kind === "output" && parent ? rt.records[parent.id]?.profiles : r.profiles;
  const comparison =
    kind === "output" && parent ? rt.records[parent.id]?.report : r.report;
  const trace = ["validate", "output", "transform"].includes(kind) &&
    !rt.loop.session && <History rt={rt} id={id} />;
  const actions = {
    input: "Load input",
    directory: "Load input",
    summary: "Analyze source",
    contract: "Apply rules",
    mask: "Run mask",
    transform: "Run mapping",
    validate: "Validate",
    output: "Preview output",
    server: "Prepare delivery",
    ig: "",
  };
  if (kind === "contract" && props.contractOpen && !rt.busy) {
    const source = rt
      .ancestors(id)
      .find((n) => n.data.kind === "directory" || n.data.kind === "input");
    return (
      <ProfileEditor
        serverResult={nodes.filter(n=>n.data.kind==="validate" && rt.ancestors(n.id).some(a=>a.id===id)).map(n=>rt.records[n.id]?.inputValidation).find(Boolean)}
        input={input}
        groups={snapshotGroups}
        source={
          source && (source.data.sourcePath ?? rt.records[source.id]?.name)
        }
        policy={r.policy}
        fields={r.contract}
        initialType={props.contractFocus}
        linked={pkg?.bytes}
        declare={r.declare}
        disabled={rt.frozen}
        close={() => {
          props.focusContract(undefined);
          props.setContractOpen(false);
        }}
        onChange={(policy, contract, declare) =>
          rt.patch(id, {
            policy,
            declare,
            ...(contract !== r.contract ? { contract } : {}),
          })
        }
      />
    );
  }
  return (
    <div className="inspector">
      <div className="inspect-head">
        <Glyph kind={kind} />
        <input
          aria-label="Block name"
          readOnly={rt.frozen}
          value={label}
          onChange={(e) => props.rename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        <button
          title="Delete block"
          disabled={rt.frozen || !!rt.busy}
          onClick={props.remove}
        >
          <Trash2 />
        </button>
        <button
          title="Close inspector"
          onClick={() => {
            rt.loop.cancel(true);
            go();
          }}
        >
          <X />
        </button>
      </div>
      <div className="inspect-body">
        {(error || r.error) && <div className="bad">{error || r.error}</div>}
        {node.data.sourcePath ? (
          <div className="qa">
            <h3>Pinned source</h3>
            <p>{node.data.sourcePath}</p>
            <p>
              This branch reads only this file from the project snapshot. Manage
              pinned files under Sources.
            </p>
            <button
              className="minor"
              disabled={!!rt.busy}
              onClick={() => void rt.run(node)}
            >
              Load snapshot file
            </button>
          </div>
        ) : (
          (kind === "input" || kind === "directory") && <Source {...props} />
        )}
        {kind === "ig" && rt.frozen && (
          <p>{r.ig?.name ?? "Base R4"} · Frozen</p>
        )}
        {kind === "ig" && !rt.frozen && (
          <>
            <label className="drop">
              <Upload />
              {loading ? "Loading…" : "Choose an R4 package (.tgz)"}
              <input
                type="file"
                hidden
                accept=".tgz,.gz"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setLoading(true);
                  warn("");
                  try {
                    const bytes = new Uint8Array(await file.arrayBuffer());
                    const ig = await inspectIG(bytes);
                    rt.patch(id, { bytes, ig, status: ig.name });
                  } catch (e) {
                    warn(String(e));
                  } finally {
                    setLoading(false);
                  }
                }}
              />
            </label>
            {r.ig && (
              <>
                <h3>
                  {r.ig.name} · {r.ig.version}
                </h3>
                <p>{r.ig.profiles.length} profiles</p>
                <button
                  className="minor"
                  onClick={() =>
                    rt.patch(id, { bytes: undefined, ig: undefined })
                  }
                >
                  Remove package
                </button>
                {r.ig.profiles.map((p) => (
                  <p key={p.url}>
                    {p.name} · {p.type}
                  </p>
                ))}
              </>
            )}
          </>
        )}
        {kind === "summary" && r.sourceReport && (
          <>
            <h3>Selected input · R4</h3>
            <Findings report={r.sourceReport} />
          </>
        )}
        {kind === "summary" && parent?.data.kind === "directory" && (
          <Folder
            rt={rt}
            source={parent.id}
            id={id}
            focusContract={props.focusContract}
          />
        )}
        {kind === "summary" &&
          parent?.data.kind === "directory" &&
          input !== undefined && (
            <>
              <h3>Selected · {rt.records[parent.id]?.name}</h3>
              <Preview value={input} />
            </>
          )}
        {kind === "summary" &&
          parent?.data.kind !== "directory" &&
          (input !== undefined ? (
            <Review rt={rt} id={id} value={input} />
          ) : (
            <p>Load a source to inspect its shape and FHIR resources.</p>
          ))}
        {kind === "contract" && (
          <>
            <div className="pe-entry">
              <h3>{r.contract ? "Fields locked" : "All fields pass"}</h3>
              <small>
                {r.policy?.rules.filter((rule) => rule.enabled).length || "No"}{" "}
                active profile rules · Base R4
              </small>
              <button
                className="minor"
                disabled={!!rt.busy}
                onClick={() => props.setContractOpen(true)}
              >
                {rt.frozen ? "View contract" : "Edit contract"}
              </button>
            </div>
            {r.contractReport && (
              <details>
                <summary>
                  {r.contractReport.violations} violations ·{" "}
                  {r.contractReport.warnings} warnings ·{" "}
                  {r.contractReport.excluded} excluded
                </summary>
                {r.contractReport.details.map((d, i) => (
                  <p key={i}>
                    {d.type}.{d.path} · {d.reason} × {d.count}
                  </p>
                ))}
              </details>
            )}
            {r.profiles && (
              <>
                <h3>Incoming resources</h3>
                <ProfileReport result={r.profiles} />
              </>
            )}
          </>
        )}
        {kind === "mask" &&
          (input === undefined && !snapshotGroups?.length && !rt.frozen ? (
            <p>Choose a file and run the preceding blocks first.</p>
          ) : rt.frozen ? (
            <>
              <h3>Frozen settings</h3>
              <p>{r.status ?? "Run to check this input."}</p>
              {r.contractReport?.details.map((d, i) => (
                <p key={i}>
                  {d.type}.{d.path} · {d.reason} × {d.count}
                </p>
              ))}
              <pre>
                {JSON.stringify(r.contract ?? r.mask ?? "Off", null, 2)}
              </pre>
            </>
          ) : (
            <MaskEditor
              input={input}
              snapshotGroups={snapshotGroups}
              config={r.mask}
              onChange={(mask) => rt.patch(id, { mask })}
              report={r.maskReport}
            />
          ))}
        {kind === "transform" && rt.frozen && (
          <>
            <h3>Frozen mapping</h3>
            <pre>{r.pass ? "Pass-through" : r.map}</pre>
          </>
        )}
        {kind === "transform" && !rt.frozen && (
          <>
            <h3>Mapping mode</h3>
            <div className="tabs">
              <button
                className={!pass ? "chosen" : ""}
                onClick={() => rt.patch(id, { pass: false })}
              >
                FML
              </button>
              <button
                className={pass ? "chosen" : ""}
                onClick={() => rt.patch(id, { pass: true })}
              >
                Pass-through
              </button>
            </div>
            {pass ? (
              <p>Keep the original resource or Bundle for validation.</p>
            ) : (
              <>
                <div className="line">
                  FHIR Mapping Language
                  <button
                    disabled={!propose(input)}
                    onClick={() => rt.patch(id, { map: undefined })}
                  >
                    Suggest Patient map
                  </button>
                </div>
                <FmlEditor
                  policy={contractRecord?.policy}
                  key={id}
                  value={r.map ?? propose(input)}
                  ig={pkg?.bytes}
                  onChange={(map) => rt.patch(id, { map })}
                />
                {last && !last.valid && (
                  <div className="bad">
                    Previous check · {last.issues[0]?.path} —{" "}
                    {last.issues[0]?.hint}
                  </div>
                )}
                <p>
                  {pkg?.ig?.name || "FHIR R4"} ·{" "}
                  {r.map === undefined
                    ? "Automatic draft. Review before sending."
                    : "Custom mapping"}
                </p>
              </>
            )}
            {input !== undefined && (
              <Loop
                rt={rt}
                job={{
                  id,
                  source: parent?.id || id,
                  input,
                  code: pass ? "" : r.map ?? propose(input),
                  passthrough: pass,
                  mappingIG: pkg?.bytes,
                  validation:
                    next?.data.kind === "validate" ? next.id : undefined,
                  validationIG: next ? rt.context(next.id)?.bytes : undefined,
                  profile: validation?.profile,
                }}
              />
            )}
            {input !== undefined && (
              <details>
                <summary>Source preview</summary>
                <Preview value={input} />
              </details>
            )}
            {r.output !== undefined && (
              <>
                <h3>Mapped output</h3>
                <CoverageButton
                  data={r.output}
                  before={input}
                  label="Compare completeness"
                />
                <Preview value={r.output} />
              </>
            )}
          </>
        )}
        {(kind === "validate" || kind === "output") && active && (
          <>
            <button className="minor" onClick={() => go(contractNode!.id)}>
              Data contract · {active.rules.filter((r) => r.enabled).length}{" "}
              active rules
            </button>
            {profileResult && (
              <ProfileSummary
                key={id}
                rt={rt}
                source={rt.ancestors(id).at(-1)?.id}
                result={profileResult}
                before={contractRecord?.profiles}
              />
            )}
          </>
        )}
        {kind === "validate" && (
          <>
            {props.serverCheck}
            {r.report && <small>Local preview · {rt.ancestors(id).at(-1)?.data.sourcePath || rt.records[rt.ancestors(id).at(-1)?.id??""]?.name || "Current input"}</small>}
            {r.report && r.profiles && <ProfileFindings issues={r.profiles.issues}/>}
            {!r.report && r.inputValidation && <ValidationSummary result={r.inputValidation}/>}
            {!r.report && !r.inputValidation && <p>{rt.busy === id ? "Validating…" : "Validation has not run yet."}</p>}
            {!active && !r.profile && (pkg?.ig || !!contractRecord?.policy?.packages.length) && (
              <p className="bad">R4 only. The IG is loaded but no profile is selected. Enable a contract rule or choose a profile below.</p>
            )}
            {r.report && (
              <ErrorMatrix
                report={r.report}
                input={input}
                profiles={r.profiles}
              />
            )}
            <details className="validation-options"><summary>{active ? "Additional profile" : "Validation profile"} · {r.profile?.split("/").at(-1) || "R4"}</summary>
            <select
              className="field"
              disabled={rt.frozen}
              value={r.profile || ""}
              onChange={(e) => rt.patch(id, { profile: e.target.value })}
            >
              <option value="">
                {active ? "FHIR R4 + contract profiles" : "FHIR R4 · base"}
              </option>
              {pkg?.ig?.profiles.map((p) => (
                <option value={p.url} key={p.url}>
                  {p.name} ({p.type})
                </option>
              ))}
            </select>
            <p>
              FHIRSchema · structural checks. Terminology bindings are not
              checked.
            </p>
            </details>
            {r.report && !active && (
              <>
                <ConformanceReport
                  input={rt.origin(id)}
                  output={r.output}
                  report={r.report}
                  previous={r.previous}
                  ig={pkg?.bytes}
                  profile={r.profile}
                  violations={rt.violations(id)}
                />
                <Findings report={r.report} previous={r.previous} />
                {parent && (
                  <button className="minor" onClick={() => go(parent.id)}>
                    Edit {parent.data.label}
                  </button>
                )}
              </>
            )}
          </>
        )}
        {kind === "output" &&
          (r.output !== undefined ? (
            <>
              <RunSummary {...props} />
              <CoverageButton data={r.output} before={rt.origin(id)} />
              {!active && parent && rt.records[parent.id]?.report && (
                <ConformanceReport
                  input={rt.origin(id)}
                  output={r.output}
                  report={rt.records[parent.id].report!}
                  previous={rt.records[parent.id].previous}
                  ig={rt.context(parent.id)?.bytes}
                  profile={rt.records[parent.id].profile}
                  violations={rt.violations(id)}
                />
              )}
              <Preview value={r.output} />
            </>
          ) : (
            <p>
              {r.status === "Validation failed"
                ? "Resolve validation issues before delivery."
                : "Run the pipeline to preview the output."}
            </p>
          ))}
        {comparison && sourceReport && !active && (
          <Comparison
            before={sourceReport}
            after={comparison}
            label="Source R4 → validated output"
          />
        )}
        {trace}
        {kind === "server" && <Server {...props} />}
      </div>
      {kind === "transform" &&
        rt.loop.session?.job.id === id &&
        rt.loop.session.job.freshFile &&
        !rt.loop.session.running && (
          <div className="footer">
            <button
              className="minor back"
              onClick={() => {
                const source = rt.loop.session?.job.source;
                rt.loop.cancel(true);
                go(source);
              }}
            >
              Back to sources
            </button>
            <button
              disabled={!rt.canAccept}
              className="primary"
              onClick={rt.accept}
            >
              Apply FML &amp; validate
            </button>
          </div>
        )}
      {kind !== "ig" &&
        !(rt.loop.session?.job.id === id && rt.loop.session.job.freshFile) &&
        !rt.loop.session?.running && (
          <div className="footer">
            {parent && (
              <button className="minor back" onClick={() => go(parent.id)}>
                Back
              </button>
            )}
            {!(next && ["input", "directory"].includes(kind)) &&
              !(kind === "summary" && parent?.data.kind === "directory") && (
                <button
                  className="primary"
                  disabled={!!rt.busy}
                  onClick={() => rt.run(node)}
                >
                  <Play />
                  {rt.busy ? "Running…" : kind==="validate" && props.serverCheck ? "Local preview" : actions[kind]}
                </button>
              )}
            {next && (kind !== "summary" || input !== undefined) && (
              <button
                className={
                  ["input", "directory", "summary"].includes(kind)
                    ? "primary"
                    : ""
                }
                disabled={!!rt.busy}
                onClick={() =>
                  kind === "directory" && next.data.kind === "summary"
                    ? node.data.sourcePath
                      ? go(next.id)
                      : (go(next.id), rt.scan.start(next.id))
                    : rt.run(next)
                }
              >
                {next.data.label}
                <ChevronRight />
              </button>
            )}
          </div>
        )}
    </div>
  );
}
