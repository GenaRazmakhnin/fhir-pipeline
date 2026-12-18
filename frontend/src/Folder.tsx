import { ErrorMatrix } from "./ErrorMatrix";
import { CompletenessBoard, SnapshotBoard } from "./CompletenessBoard";
import { useEditorQuery } from "./EditorRoute";
import { DirectoryPicker } from "./DirectoryPicker";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Download, ScanSearch, X, Maximize2 } from "lucide-react";
import type { Runtime } from "./runtime";
import { request } from "./inventory";
import { fileFormat, type Assessment, type FileReport } from "./assessment";

import fontURL from "dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url";
import "./folder.css";

const num = (n: number) => n.toLocaleString("en-US");
const level = (f: FileReport) =>
  f.problem ? 0 : f.errors ? 1 : f.warnings ? 2 : !f.checked ? 3 : 4;
const labels = ["Unchecked", "Errors", "Warnings", "Structure only", "Passed"];
const verdict = (f: FileReport) =>
  f.problem ||
  (f.errors
    ? num(f.errors) + (f.errors === 1 ? " error" : " errors")
    : f.warnings
    ? num(f.warnings) + (f.warnings === 1 ? " warning" : " warnings")
    : labels[level(f)]);
const countLabel = (n: number, label: string) =>
  num(n) + " " + label + (n === 1 ? "" : "s");
export function ScanTrace({ rt }: { rt: Runtime }) {
  const scan = rt.scan.state!;
  const files = scan.files;
  const flagged = files
    .filter((f) => level(f) < 3)
    .sort((a, b) => level(a) - level(b) || b.errors - a.errors);
  const first = flagged[0];
  return (
    <button
      className="repair-trace qa-trace nodrag nopan"
      onClick={() => rt.edit(scan.id)}
    >
      <b>
        {scan.running
          ? "Analyzing directory"
          : scan.error
          ? "Scan stopped"
          : "Assessment complete"}{" "}
        <span>
          {scan.done} / {scan.total} files
        </span>
      </b>
      <progress value={scan.done} max={scan.total || 1} />
      <div>
        {[
          ["Input rows", files.reduce((n, f) => n + f.records, 0)],
          ["FHIR checked", files.reduce((n, f) => n + f.checked, 0)],
          ["Flagged files", flagged.length],
        ].map(([label, n]) => (
          <div key={label}>
            {label}
            <strong>{num(+n)}</strong>
          </div>
        ))}
      </div>
      <small>
        {scan.error ||
          scan.file ||
          (first
            ? first.path + " · " + (first.findings[0]?.path ?? verdict(first))
            : "No findings")}{" "}
      </small>
    </button>
  );
}
export function Pdf({ report }: { report: Assessment }) {
  const [state, set] = useState("PDF");
  return (
    <button
      className="minor"
      disabled={state === "Preparing…"}
      onClick={async () => {
        set("Preparing…");
        try {
          const [{ reportPdf }, response] = await Promise.all([
            import("./assessmentPdf"),
            fetch(fontURL),
          ]);
          if (!response.ok) throw Error();
          const pdf = await reportPdf(
            report,
            new Uint8Array(await response.arrayBuffer())
          );
          const a = document.createElement("a");
          a.href = URL.createObjectURL(
            new Blob([new Uint8Array(pdf)], { type: "application/pdf" })
          );
          a.download = "source-quality.pdf";
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
          set("PDF");
        } catch {
          set("Retry PDF");
        }
      }}
    >
      <Download />
      {state}
    </button>
  );
}

export function Report({
  useFile,
  jsonOnly,
  report,
  focus,
  close,
}: {
  jsonOnly?: boolean;
  useFile?: (file: string) => Promise<void>;
  report: Assessment;
  focus?: string;
  close: () => void;
}) {
  const [status, note] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const files = [...report.files].sort(
    (a, b) =>
      level(a) - level(b) || b.errors - a.errors || b.checked - a.checked
  );
  const [path, select] = useState(focus ?? files[0]?.path);
  const [filter, search] = useState("");
  const [scope, show] = useState(-1);
  const [type, group] = useState("");
  const [base, pick] = useState("");

  const matches = files.filter(
    (f) =>
      (scope < 0 || level(f) === scope) &&
      f.path.toLowerCase().includes(filter.toLowerCase())
  );
  const file = matches.find((f) => f.path === path) ?? matches[0];
  const groups = file?.groups ?? [];
  const current =
    groups.find((g) => g.type === type) ??
    groups.find((g) => g.type !== "Bundle") ??
    groups[0];
  const others = files.filter(
    (f) => f !== file && f.groups.some((g) => g.type === current?.type)
  );
  const baseline = others
    .find((f) => f.path === base)
    ?.groups.find((g) => g.type === current?.type);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog ref={dialog} className="qa-dialog" onCancel={close}>
      <div className="qa-top">
        <div>
          <small>ANALYZE SOURCE / {report.directory}</small>
          <strong>Source quality</strong>
        </div>
        <Pdf report={report} />
        <button onClick={close} aria-label="Close quality report">
          <X />
        </button>
      </div>
      <div className="qa-split">
        <div className="qa-list">
          <input
            placeholder="Search files"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <select
            aria-label="Filter status"
            value={scope}
            onChange={(e) => show(Number(e.target.value))}
          >
            <option value="-1">All files ({files.length})</option>
            {labels.map((l, i) => (
              <option key={i} value={i}>
                {l} ({files.filter((f) => level(f) === i).length})
              </option>
            ))}
          </select>
          {matches.map((f) => (
            <button
              className={file === f ? "picked" : ""}
              key={f.path}
              onClick={() => {
                select(f.path);
                pick("");
                group("");
              }}
            >
              <b>{f.path}</b>
              <span className={"q" + level(f)}>{verdict(f)}</span>
              <small>
                {fileFormat(f)} · {countLabel(f.records, "record")}
              </small>
            </button>
          ))}
        </div>
        {file ? (
          <div key={file.path} className="qa-body">
            <small>
              {fileFormat(file)} · {num(file.size)} bytes
            </small>
            <h2>{file.path}</h2>
            {useFile &&
              (!jsonOnly || /\.json$/i.test(file.path)) &&
              !file.problem && (
                <button
                  className="primary"
                  disabled={status === "Loading…"}
                  onClick={async () => {
                    note("Loading…");
                    try {
                      await useFile(file.path);
                    } catch {
                      note("Cannot load this file. Rescan the directory.");
                    }
                  }}
                >
                  Open in Data contract
                </button>
              )}
            {status && <p>{status}</p>}
            <div className="qa-kpis">
              {(file.checked
                ? [
                    [(file.fhirVersion || "R4")+" checked", file.checked],
                    ["With errors", file.affected],
                    ["Errors", file.errors],
                    ["Warnings", file.warnings],
                  ]
                : [
                    ["Records", file.records],
                    ["Field paths", file.shapes?.length ?? 0],
                    ["Warnings", file.warnings],
                  ]
              ).map(([k, v]) => (
                <div key={k}>
                  {k}
                  <strong>{num(+v)}</strong>
                </div>
              ))}
            </div>
            {file.problem && <p className="bad">{file.problem}</p>}
            {file.findings.map((r, i) => (
              <div key={i} className={"qa-finding " + r.severity}>
                <b>
                  {r.path} · {r.message} × {num(r.count)}
                </b>
                <p>{r.hint}</p>
              </div>
            ))}
            {!file.problem && !file.findings.length && (
              <p>
                {file.checked
                  ? "No issues found by the base FHIR checks."
                  : "Structure only. Validation has not run."}
              </p>
            )}
            {current && (
              <>
                {file.shapes?.length ? (
                  <details>
                    <summary>
                      Observed types · {countLabel(file.shapes.length, "path")}
                    </summary>
                    <table>
                      <thead>
                        <tr>
                          <th>Path</th>
                          <th>Types</th>
                          <th>Present</th>
                        </tr>
                      </thead>
                      <tbody>
                        {file.shapes.map((s, i) => (
                          <tr key={i}>
                            <td>{s.path}</td>
                            <td className={s.types.length > 1 ? "q2" : ""}>
                              {s.types.join(", ")}
                            </td>
                            <td>
                              {num(s.present)} / {num(s.total)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                ) : null}
                <div className="qa-controls">
                  <h3 style={{ marginRight: "auto", flex: "none" }}>
                    Field completeness
                  </h3>
                  {others.length > 0 && (
                    <select
                      aria-label="Compare against"
                      value={baseline ? base : ""}
                      onChange={(e) => pick(e.target.value)}
                    >
                      <option value="">Compare against…</option>
                      {others.map((f) => (
                        <option key={f.path}>{f.path}</option>
                      ))}
                    </select>
                  )}
                </div>
                <CompletenessBoard
                  key={file.path}
                  groups={groups}
                  current={current}
                  choose={(g) => {
                    group(g);
                    pick("");
                  }}
                  baseline={baseline}
                  file={file}
                />
              </>
            )}
          </div>
        ) : (
          <p>No matching files.</p>
        )}
      </div>
    </dialog>
  );
}

export function Folder({
  rt,
  source,
  id,
  focusContract,
}: {
  focusContract: (type?: string) => void;
  rt: Runtime;
  source: string;
  id: string;
}) {
  const [showBoard, board] = useState(false);
  const pinned = rt.parent(id)?.data.sourcePath;
  const scan = pinned
    ? undefined
    : rt.scan.state?.id === id
    ? rt.scan.state
    : undefined;
  const [focus, set] = useState<string>();
  const [proposal, receive] = useState<{ file: string; time: string } | null>(
    null
  );
  const target = rt.nodes.find(
    (n) => n.data.kind === "contract" && rt.parent(n.id)?.id === id
  );
  const report = pinned ? rt.reportFor(id) : scan?.report;
  async function openContract(file?: string, type?: string) {
    const dest = (file && rt.pinnedSource(file)) || source;
    const block = rt.nodes.find(
      (n) =>
        n.data.kind === "contract" && rt.ancestors(n.id).at(-1)?.id === dest
    );
    if (!block) throw Error("No contract on the selected branch.");
    const input = file
      ? await rt.scan.get("sources/file?path=" + encodeURIComponent(file))
      : undefined;
    rt.patch(dest, { input, name: file, status: file });
    focusContract(type);
    board(false);
    set(undefined);
    rt.edit(block.id);
  }
  useEffect(() => {
    receive(null);
    if (pinned || !report || rt.scan.folder || rt.frozen) return;
    let live = true;
    const check = () =>
      request("agent")
        .then((x) => {
          if (live) receive(x);
        })
        .catch(() => {
          if (live) receive(null);
        });
    check();
    const timer = setInterval(check, 4000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [report, rt.frozen, rt.scan.folder]);
  const files = [...(scan?.files ?? [])].sort(
    (a, b) =>
      level(a) - level(b) || b.errors - a.errors || b.checked - a.checked
  );
  // Explicit demo links follow one file once. Applying a draft remains manual.
  const followed = useRef(false);
  const params = useEditorQuery();
  const follow = params.has("analyze") ? params.get("review") : null;
  useEffect(() => {
    if (
      !follow ||
      followed.current ||
      !report ||
      rt.scan.folder ||
      rt.busy ||
      rt.frozen ||
      proposal?.file !== follow ||
      !report.files.some((f) => f.path === follow && !f.problem)
    )
      return;
    followed.current = true;
    rt.mapFile(source, follow);
  }, [follow, report, proposal, rt, source]);
  const total = (key: "records" | "checked" | "errors" | "warnings") =>
    files.reduce((n, f) => n + f[key], 0);
  return (
    <div className="qa">
      {!pinned && <DirectoryPicker rt={rt} source={source} />}
      {follow && !rt.scan.folder && !followed.current && (
        <div className="audit-entry">
          <b>Live MCP review · {follow}</b>
          <p>
            {!report
              ? "Analyzing sources…"
              : !report.files.some((f) => f.path === follow && !f.problem)
              ? "File unavailable for review."
              : "Waiting for a matching proposal. The graph will test it locally. Applying changes requires approval."}
          </p>
        </div>
      )}
      <h3>{pinned ?? "Directory assessment"}</h3>
      {!pinned && !rt.scan.folder && (
        <a className="minor" href="/editor?profiles" target="_blank" rel="noopener">
          Explore Observation profiles ↗
        </a>
      )}
      <p>
        Inspect structure, types and field coverage. Run validation separately.
      </p>
      {scan?.running ? (
        <>
          <div className="line">
            <b>
              {scan.done} / {scan.total}
            </b>
            {scan.file}
          </div>
          <progress value={scan.done} max={scan.total || 1} />
          <button className="minor" onClick={rt.scan.reset}>
            Stop scan
          </button>
        </>
      ) : (
        <div className="qa-actions">
          {!pinned && (
            <button
              className="primary"
              disabled={!!rt.busy}
              onClick={() => rt.scan.start(id)}
            >
              <ScanSearch />
              {report ? "Rescan" : "Run analysis"}
            </button>
          )}
          {report && (
            <>
              <button className="minor" onClick={() => set("")}>
                <Maximize2 />
                Report
              </button>
              <ErrorMatrix files={report.files} />
              <Pdf report={report} />
            </>
          )}
        </div>
      )}
      {scan?.error && <div className="bad">{scan.error}</div>}
      {report && !files.length && <p>No visible files in this directory.</p>}
      {files.length > 0 && (
        <>
          <div className="qa-kpis">
            <div>
              Files<strong>{num(files.length)}</strong>
            </div>
            <div>
              Input rows<strong>{num(total("records"))}</strong>
            </div>
            <div>
              {report?.fhirVersion || "FHIR"} checked<strong>{num(total("checked"))}</strong>
            </div>
          </div>
          <p>
            {report?.validated === false ? "Structure only" : countLabel(total("errors"), "error")} ·{" "}
            {countLabel(total("warnings"), "warning")} ·{" "}
            {files.filter((f) => f.problem).length} unchecked ·{" "}
            {files.filter((f) => f.kind === "JSON").length} non-FHIR
          </p>
          {report && files.some((f) => f.groups.length) && (
            <button className="minor" onClick={() => board(true)}>
              Field completeness →
            </button>
          )}
          {showBoard && report && (
            <SnapshotBoard
              files={report.files}
              initial=""
              close={() => board(false)}
              onContract={
                target && !rt.busy && !rt.frozen
                  ? (type, file) => openContract(file?.path, type)
                  : undefined
              }
            />
          )}
          <h3>Files · priority order</h3>
          {files.map((f) => (
            <button
              key={f.path}
              className="qa-item"
              disabled={!report}
              onClick={() => set(f.path)}
            >
              <div>
                <b>{f.path}</b>
                <small>
                  {f.checked
                    ? f.findings[0]?.path ?? fileFormat(f)
                    : fileFormat(f)}{" "}
                  ·{" "}
                  {f.checked
                    ? num(f.checked) + " checked"
                    : countLabel(f.records, "record")}
                </small>
              </div>
              <span className={"q" + level(f)}>{verdict(f)}</span>
              <ArrowUpRight />
            </button>
          ))}
          {report && (
            <p>
              Snapshot · {new Date(report.time).toLocaleTimeString()} · {report.validated === false ? "Analysis" : "Base " + (report.fhirVersion || "R4")}
              only. Local reference warnings may refer to external resources.
            </p>
          )}
        </>
      )}
      {report && focus !== undefined && (
        <Report
          report={report}
          useFile={
            target && !rt.frozen && !rt.busy
              ? (file) => openContract(file)
              : undefined
          }
          focus={focus || undefined}
          close={() => set(undefined)}
        />
      )}
      {report &&
        !rt.scan.folder &&
        proposal &&
        files.some((f) => f.path === proposal.file) &&
        !rt.frozen && (
          <div className="audit-entry">
            <b>External agent proposal</b>
            <p>
              {proposal.file} · {new Date(proposal.time).toLocaleString()}
            </p>
            <button
              className="minor"
              disabled={!!rt.busy}
              onClick={() => rt.mapFile(source, proposal.file)}
            >
              Review FML in pipeline
            </button>
          </div>
        )}
    </div>
  );
}
