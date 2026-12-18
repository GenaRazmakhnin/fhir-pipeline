import { useEditorQuery } from "./EditorRoute";
import { DirectoryPicker } from "./DirectoryPicker";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Download, ScanSearch, X, Maximize2 } from "lucide-react";
import type { Runtime } from "./runtime";
import { request } from "./inventory";
import { fileFormat, type Assessment, type FileReport } from "./assessment";
import { CoverageButton } from "./Heatmap";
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
          ["R4 checked", files.reduce((n, f) => n + f.checked, 0)],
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
  const [field, find] = useState("");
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
  const fields = new Map(current?.fields.map((f) => [f.path, f.present]));
  const prior = new Map(baseline?.fields.map((f) => [f.path, f.present]));
  const rows = [...new Set([...fields.keys(), ...prior.keys()])]
    .filter((k) => k.toLowerCase().includes(field.toLowerCase()))
    .map((k) => {
      const count = fields.get(k) ?? 0;
      const pct = (100 * count) / current.total;
      const diff = baseline
        ? pct - (100 * (prior.get(k) ?? 0)) / baseline.total
        : 0;
      return { k, count, pct, diff };
    })
    .sort(
      (a, b) =>
        a.diff - b.diff ||
        Number(!a.count) - Number(!b.count) ||
        a.pct - b.pct ||
        a.k.localeCompare(b.k)
    );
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
                find("");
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
                    ["R4 checked", file.checked],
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
                  ? "No issues found by the base R4 checks."
                  : "Tabular or JSON structure. R4 validation does not apply."}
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
                <h3>Field completeness</h3>
                <div className="qa-controls">
                  <select
                    aria-label="Resource type"
                    value={current.type}
                    onChange={(e) => {
                      group(e.target.value);
                      pick("");
                    }}
                  >
                    {groups.map((g) => (
                      <option key={g.type} value={g.type}>
                        {g.type} ({num(g.total)})
                      </option>
                    ))}
                  </select>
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
                  <input
                    placeholder="Find field"
                    value={field}
                    onChange={(e) => find(e.target.value)}
                  />
                </div>
                <p>
                  Missing optional fields are not errors.{" "}
                  {baseline &&
                    "Delta compares coverage rates in percentage points."}
                </p>
                <table>
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Filled</th>
                      <th>Missing</th>
                      {baseline && <th>Delta</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.k}>
                        <td>{r.k}</td>
                        <td>
                          <meter min={0} max={100} value={r.pct} />{" "}
                          {+r.pct.toFixed(1)}%
                        </td>
                        <td>{num(current.total - r.count)}</td>
                        {baseline && (
                          <td className={r.diff < 0 ? "q1" : "q4"}>
                            {r.diff > 0 ? "+" : ""}
                            {+r.diff.toFixed(1)} pp
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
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
}: {
  rt: Runtime;
  source: string;
  id: string;
}) {
  const scan = rt.scan.state?.id === id ? rt.scan.state : undefined;
  const [focus, set] = useState<string>();
  const [proposal, receive] = useState<{ file: string; time: string } | null>(
    null
  );
  const target = rt.nodes.find(
    (n) => n.data.kind === "contract" && rt.parent(n.id)?.id === id
  );
  const report = scan?.report;
  useEffect(() => {
    receive(null);
    if (!report || rt.scan.folder || rt.frozen) return;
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
      <DirectoryPicker rt={rt} source={source} />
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
      <h3>Directory assessment</h3>
      {!rt.scan.folder && (
        <a className="minor" href="?profiles" target="_blank" rel="noopener">
          Explore Observation profiles ↗
        </a>
      )}
      <p>
        Inspect structure, types and field coverage. Run R4 checks for detected
        FHIR resources. Analysis stops before mapping.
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
          <button
            className="primary"
            disabled={!!rt.busy}
            onClick={() => rt.scan.start(id)}
          >
            <ScanSearch />
            {report ? "Rescan" : "Run analysis"}
          </button>
          {report && (
            <>
              <button className="minor" onClick={() => set("")}>
                <Maximize2 />
                Report
              </button>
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
              R4 checked<strong>{num(total("checked"))}</strong>
            </div>
          </div>
          <p>
            {countLabel(total("errors"), "error")} ·{" "}
            {countLabel(total("warnings"), "warning")} ·{" "}
            {files.filter((f) => f.problem).length} unchecked ·{" "}
            {files.filter((f) => f.kind === "JSON").length} non-FHIR
          </p>
          {report && !rt.scan.folder && (
            <CoverageButton label="Directory heatmap" />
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
              Snapshot · {new Date(report.time).toLocaleTimeString()} · Base R4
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
              ? async (file) => {
                  const input = await rt.scan.get(
                    "sources/file?path=" + encodeURIComponent(file)
                  );
                  rt.patch(source, { input, name: file, status: file });
                  set(undefined);
                  rt.edit(target.id);
                }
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
