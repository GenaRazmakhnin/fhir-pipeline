import { useEditorQuery } from "./EditorRoute";
import { IntakeOverview } from "./IntakeOverview";
import { intake, folderOf, isOther } from "./intake";
import { ErrorMatrix } from "./ErrorMatrix";
import { SnapshotBoard } from "./CompletenessBoard";
import { Link, useStudioQuery, useStudioNavigate } from "./navigation";
import { Findings } from "./Findings";
import { contractLink, projectLink, reportTab as getTab } from "./routes";
import { useState, useEffect, useMemo, useRef } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  Play,
  History,
  FileSearch,
  Workflow,
  X,
  Database,
} from "lucide-react";
import { Replay } from "./Replay";
import { request } from "./inventory";
import { Pdf, Report } from "./Folder";
import { fileFormat, type FileReport, type Assessment } from "./assessment";
import "./projects.css";

type Summary = {
  validated?:boolean;
  files: number;
  records: number;
  checked: number;
  affected: number;
  errors: number;
  warnings: number;
  problems: number;
};
type Run = {
  id: number;
  status: string;
  origin: string;
  started: string;
  ended?: string;
  done: number;
  total: number;
  message?: string;
  summary?: Summary;
};
type Project = {
  fhirVersion:string;
  id: string;
  name: string;
  folder: string;
  created: string;
  available: boolean;
  latest?: Run;
};
type Snapshot = Omit<Assessment, "files"> & {
  files: (FileReport & { hash?: string })[];
};
const date = (s: string) =>
  new Date(s).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const fmt = (v: number) => v.toLocaleString("en-US");
const active = (run?: Run) =>
  run?.status === "running" || run?.status === "queued";
function badge(r?: Run) {
  const status =
    r?.status === "complete"
      ? r.summary?.errors || r.summary?.problems || r.summary?.warnings
        ? "review"
        : "assessed"
      : r?.status ?? "ready";
  return <span className={"ps-badge " + status}>{status}</span>;
}
function Create({ close }: { close: () => void }) {
  const navigate = useStudioNavigate();
  const ref = useRef<HTMLDialogElement>(null);
  const [error, fail] = useState(""),
    [busy, set] = useState(false);
  const [fhirVersion, chooseVersion] = useState("R4");
  const [name, title] = useState(""),
    [folder, pick] = useState("");
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog className="ps-dialog" ref={ref} onCancel={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          set(true);
          fail("");
          try {
            const p = await request("projects", { name, folder, fhirVersion });
            await request("projects/" + p.id + "/runs", {});
            navigate("?project=" + p.id);
          } catch (e) {
            fail(e instanceof Error ? e.message : "Could not create project");
            set(false);
          }
        }}
      >
        <div className="ps-row">
          <h2>New project</h2>
          <button type="button" onClick={close} aria-label="Close">
            <X />
          </button>
        </div>
        <label>
          Project name
          <input
            autoFocus
            required
            maxLength={120}
            placeholder="Hospital A"
            value={name}
            onChange={(e) => title(e.target.value)}
          />
        </label>
        <label>
          Server folder
          <input
            value={folder}
            onChange={(e) => pick(e.target.value)}
            placeholder="Entire configured directory"
          />
        </label>
        <p>
          Leave blank for the server root or enter a relative subfolder. JSON,
          NDJSON, JSONL, CSV and TSV files are scanned in place.
        </p>
        <label>FHIR release
          <select className="field" value={fhirVersion} onChange={e => chooseVersion(e.target.value)}>
            <option value="R4">R4 · 4.0</option><option value="R4B">R4B · 4.3</option>
            <option value="R5">R5 · 5.0</option><option value="R6">R6 · 6.0 (preview)</option>
          </select>
        </label>
        <p>Fixed for this project. Analysis reads structure only. Validation runs separately on the server.</p>
        <p>
          Project names, paths, field names and statistics are shared across
          this server. Keep identifiers out of names.
        </p>
        {error && <p role="alert">{error}</p>}
        <button className="ps-action" disabled={busy || !name.trim()}>
          <Play />
          {busy ? "Starting…" : "Create & analyze"}
        </button>
      </form>
    </dialog>
  );
}

export function Projects() {
  const editor = useEditorQuery();
  const navigate = useStudioNavigate();
  const query = useStudioQuery();
  const id = query.get("project"),
    pin = Number(query.get("run")),
    reportTab = getTab(query);
  const [data, set] = useState<{ configured: boolean; projects: Project[] }>(),
    [runs, history] = useState<Run[]>([]),
    [creating, open] = useState(false),
    [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [tick, bump] = useState(0);
  useEffect(() => {
    let stop = false,
      timer = 0;
    async function refresh() {
      let delay = 3500;
      try {
        const [d, h] = await Promise.all([
          request("projects"),
          id
            ? request("projects/" + encodeURIComponent(id) + "/runs")
            : Promise.resolve({ runs: [] }),
        ]);
        if (stop) return;
        set(d);
        history(h.runs);
        if (d.projects.some((p: Project) => active(p.latest))) delay = 750;
        fail("");
      } catch {
        if (!stop) fail("Studio API unavailable. Retrying…");
      }
      if (!stop) timer = window.setTimeout(refresh, delay);
    }
    void refresh();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [tick]);
  const p = data?.projects.find((p) => p.id === id),
    latest = runs[0],
    running = active(latest);
  const [actionError, setError] = useState("");
  async function analyze(validate = false) {
    if (!p) return;
    wait(true);
    setError("");
    try {
      await request(
        "projects/" +
          p.id +
          "/runs" +
          (running ? "/" + latest.id + "/cancel" : ""),
        running ? {} : {validate}
      );
      if (pin) navigate("?project=" + p.id);
      else bump((t) => t + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      wait(false);
    }
  }
  return (
    <div className="ps">
      <article>
        {(error || actionError) && <p role="alert">{error || actionError}</p>}
        {!data ? (
          <p>Connecting to Studio…</p>
        ) : !id ? (
          <>
            <div className="ps-row">
              <h1>Projects</h1>
              <button
                className="ps-action"
                disabled={!data.configured}
                onClick={() => open(true)}
              >
                <FolderPlus />
                New project
              </button>
            </div>
            <p>
              Analyze a folder, inspect data quality and decide what needs
              mapping.
            </p>
            {!data.configured && (
              <p role="alert">
                Set FHIR_SOURCE_DIR when starting the API to register a server
                folder.
              </p>
            )}
            <div className="ps-box">
              {data.projects.length ? (
                <div className="ps-list">
                  {data.projects.map((p) => (
                    <Link key={p.id} to={"?project=" + p.id}>
                      <i>
                        <FolderOpen />
                      </i>
                      <div>
                        <b>{p.name}</b>
                        <small>
                          {p.folder || "Server root"} ·{" "}
                          {date(p.latest?.started ?? p.created)}
                        </small>
                      </div>
                      <span>
                        {p.latest?.summary
                          ? fmt(p.latest.summary.files) +
                            " files · " +
                            (p.latest.summary.validated === false ? "Analyzed" : fmt(p.latest.summary.checked) + " checked") + " · " + p.fhirVersion
                          : active(p.latest)
                          ? p.latest?.done + " / " + p.latest?.total + " files"
                          : "No snapshot"}
                      </span>
                      {badge(p.latest)}
                      <ChevronRight />
                    </Link>
                  ))}
                </div>
              ) : (
                <div className="ps-empty">
                  <Database />
                  <h2>Start with a source folder</h2>
                  <p>
                    Create your first project here or ask your MCP client to
                    create one.
                  </p>
                </div>
              )}
            </div>
            <div className="ps-links">
              <Link to="?sources">
                Private browser analysis <ArrowUpRight />
              </Link>
              <Link to="?profiles&live&compare">
                Observation demo <ArrowUpRight />
              </Link>
              <Link to="?mcp">
                Connect MCP <ArrowUpRight />
              </Link>
            </div>
            {creating && <Create close={() => open(false)} />}
          </>
        ) : !p ? (
          <p>
            Project unavailable. <Link to="/">All projects</Link>
          </p>
        ) : (
          <>
            <div className="ps-row ps-project-heading">
              <h1>{reportTab}</h1>
              <span title={p.folder || "Server root"}>
                <FolderOpen />
                {p.folder || "Server root"}
              </span>
              {!running && latest && reportTab === "Overview" && (
                <button className="minor" title="Scan the current folder and validate base FHIR only. Use Pipeline to apply IG rules." disabled={busy || !p.available} onClick={() => analyze(true)}>Validate {p.fhirVersion}</button>
              )}
              {reportTab === "Overview" && (
                <Link className="ps-open-pipeline" to={projectLink(p.id, "Pipeline", query, editor)}>
                  <Workflow /> Open pipeline
                </Link>
              )}
              <button
                className="ps-action"
                disabled={busy || (!p.available && !running)}
                onClick={() => analyze()}
              >
                {running ? <X /> : <Play />}
                {running
                  ? "Cancel run"
                  : runs.length
                  ? "Analyze again"
                  : "Analyze folder"}
              </button>
            </div>
            {!p.available && (
              <p role="alert">
                Source root offline or changed. Saved reports are still
                available.
              </p>
            )}
            {running && (
              <div className="ps-progress" role="status">
                Run #{latest.id} · {latest.status} · {latest.done}/
                {latest.total} files{" "}
                <progress value={latest.done} max={latest.total || 1} />
              </div>
            )}
            {latest?.message && <p role="alert">{latest.message}</p>}
            {latest?.status === "cancelled" && (
              <p>
                Run #{latest.id} cancelled. Earlier snapshots are unchanged.
              </p>
            )}
            <Workspace key={pin} project={p} runs={runs} />
          </>
        )}
      </article>
    </div>
  );
}
function Workspace({ project, runs }: { project: Project; runs: Run[] }) {
  const query = useStudioQuery();
  const navigate = useStudioNavigate();
  const pin = Number(query.get("run"));
  const tab = getTab(query),
    [focus, inspect] = useState<string>(),
    [report, set] = useState<Snapshot>(),
    [error, fail] = useState(""),
    [base, compare] = useState<Snapshot>();
  const successes = runs.filter((r) => r.status === "complete");
  const run = pin ? successes.find((r) => r.id === pin) : successes[0];
  const prev = successes.find((r) => run && r.id < run.id && (r.summary?.validated ?? true) === (run.summary?.validated ?? true));
  const prefix = "projects/" + project.id + "/runs/";
  useEffect(() => {
    let stale = false;
    set(undefined);
    compare(undefined);
    inspect(undefined);
    fail("");
    if (!run) return;
    const fetchReport = async (item: Run) => {
      const r = await request(prefix + item.id);
      return { ...r.report, time: item.ended || item.started } as Snapshot;
    };
    fetchReport(run)
      .then((r) => {
        if (!stale) set(r);
      })
      .catch(() => {
        if (!stale) fail("Cannot open this report.");
      });
    if (prev)
      fetchReport(prev)
        .then((r) => {
          if (!stale) compare(r);
        })
        .catch(() => {
          if (!stale) fail("Previous snapshot unavailable.");
        });
    return () => {
      stale = true;
    };
  }, [run?.id, prev?.id, prefix]);
  const summary = run?.summary;
  const previous = useMemo(
    () => new Map(base?.files.map((f) => [f.path, f])),
    [base]
  );
  const files = report?.files ?? [];
  const change = (file: Snapshot["files"][number]) => {
    const old = previous.get(file.path);
    return !base
      ? ""
      : !old
      ? "Added"
      : !old.hash || !file.hash
      ? "Unknown"
      : file.hash === old.hash
      ? "Unchanged"
      : "Changed";
  };
  const bytes = files.reduce((n, f) => n + f.size, 0);
  const largest = files.reduce<Snapshot["files"][number] | undefined>(
    (a, b) => (!a || b.size > a.size ? b : a),
    undefined
  );
  const empty = files.filter((f) => f.size === 0);
  const size = (v: number) =>
    v >= 1048576
      ? (v / 1048576).toFixed(1) + " MiB"
      : v >= 1024
      ? (v / 1024).toFixed(1) + " KiB"
      : fmt(v) + " B";
  const removed =
    base?.files.filter((f) => !files.some((v) => v.path === f.path)) ?? [];
  const [kind, setKind] = useState("");
  const [versions, versionsSet] = useState<
    { revision: number; created: string; frozen: boolean }[]
  >([]);
  useEffect(() => {
    request("projects/" + project.id + "/versions")
      .then(versionsSet)
      .catch(() => fail("Cannot load pipeline versions."));
  }, [project.id, tab]);
  const link = "?project=" + project.id;
  const overview = useMemo(
    () => intake(report?.files ?? [], project.folder),
    [report, project.folder]
  );
  const { duplicates } = overview;
  const filesURL = projectLink(project.id, "Files", query);
  const folder = query.get("folder");
  const other = query.has("nonFHIR");
  const shown = files.filter(
    (f) =>
      (folder === null || folderOf(f.path, project.folder) === folder) &&
      (!other || isOther(f))
  );
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {tab === "Versions" ? (
        <>
          <div className="ps-box ps-list">
            {versions.map((v) => (
              <Link
                key={v.revision}
                to={link + "&editor&version=" + v.revision}
              >
                <i>
                  <Workflow />
                </i>
                <div>
                  <b>
                    Version {v.revision} · {v.frozen ? "Frozen" : "Draft"}
                  </b>
                  <small>{date(v.created)}</small>
                </div>
                <ChevronRight />
              </Link>
            ))}
            {!versions.length && (
              <p>
                Choose Pipeline and save a version to keep the graph,
                conditions, packages and mapping.
              </p>
            )}
          </div>
          <Replay
            key={run?.id}
            project={project.id}
            versions={versions}
            snapshot={run?.id}
            report={project.available ? report : undefined}
          />
        </>
      ) : tab === "Runs" ? (
        <div className="ps-box ps-list">
          {runs.map((r) => (
            <Link key={r.id} to={r.summary ? link + "&run=" + r.id : link}>
              <i>
                <History />
              </i>
              <div>
                <b>
                  Run #{r.id} · {r.origin === "mcp" ? "MCP" : "Studio"}
                </b>
                <small>{date(r.started)}</small>
              </div>
              <span>
                {r.done}/{r.total} files
              </span>
              <small>{r.summary?.validated === false ? "Analysis" : r.summary ? "Base " + project.fhirVersion : ""}</small>
              {badge(r)}
              <ChevronRight />
            </Link>
          ))}
          {!runs.length && <p>No runs yet</p>}
        </div>
      ) : !run ? (
        <p>
          {pin
            ? "This run has no saved report."
            : active(runs[0])
            ? "Reading the source directory…"
            : "No completed assessments yet."}
        </p>
      ) : !report || !summary ? (
        <p>Loading snapshot…</p>
      ) : (
        <>
          <div className="ps-row ps-meta">
            <span>
              {summary.validated === false ? "Analysis" : "Base validation"} · {project.fhirVersion} · #{run.id} · {date(report.time)} ·{" "}
              {run.origin === "mcp" ? "MCP" : "Studio"}{" "}
              {pin > 0 && <Link to={link}>Follow latest →</Link>}
            </span>
            {summary.validated !== false && <ErrorMatrix
              key={run.id}
              files={files}
              snapshot={run.id}
              initial={query.get("matrix") ?? undefined}
            />}
            <Pdf report={report} />
          </div>
          {tab === "Overview" ? (
            <>
              <IntakeOverview
                key={run.id}
                data={overview}
                version={project.fhirVersion}
                filesURL={filesURL}
                inspect={inspect}
                coverage={setKind}
              />
              <details className="intake-details" key={"details-" + run.id}>
                <summary>
                  Source findings · {summary.validated === false ? "Structure only" : fmt(summary.errors)+" errors"} ·{" "}
                  {fmt(summary.warnings)} warnings · {summary.problems}{" "}
                  unchecked
                </summary>
                <Findings
                  key={run.id}
                  files={files}
                  previous={previous}
                  inspect={inspect}
                  link={
                    project.available
                      ? link + "&editor&run=" + run.id
                      : undefined
                  }
                />
              </details>
              {base && prev && (
                <span>
                  vs #{prev.id} ·{" "}
                  {files.filter((f) => change(f) === "Added").length} added ·{" "}
                  {files.filter((f) => change(f) === "Changed").length} changed
                  · {removed.length} removed ·{" "}
                  {summary.errors - (prev.summary?.errors ?? 0)} error delta
                </span>
              )}
            </>
          ) : (
            <>
              {folder !== null || other ? (
                <div className="ps-row">
                  <b>
                    {other ? "Non-FHIR & mixed" : folder || "Root files"} ·{" "}
                    {shown.length} {shown.length === 1 ? "file" : "files"}
                  </b>
                  <Link to={filesURL}>Show all files</Link>
                </div>
              ) : (
                <>
                  {!!files.length && (
                    <details className="ps-source">
                      <summary>
                        Source files · {size(bytes)} ·{" "}
                        {files.filter((f) => !f.problem).length} analyzed ·{" "}
                        {empty.length} empty · {duplicates.length} extra copies
                      </summary>
                      <div>
                        Average size {size(bytes / files.length)} · Largest{" "}
                        {largest && (
                          <button onClick={() => inspect(largest.path)}>
                            {largest.path} ({size(largest.size)})
                          </button>
                        )}
                      </div>
                      {duplicates.length > 0 && (
                        <p>
                          Identical files can load the same resources twice.
                          Copies are counted by content hash.
                        </p>
                      )}
                      {duplicates.map((f) => (
                        <button key={f.path} onClick={() => inspect(f.path)}>
                          {f.path} · matches {f.original}
                        </button>
                      ))}
                      {empty.map((f) => (
                        <button key={f.path} onClick={() => inspect(f.path)}>
                          {f.path} · empty
                        </button>
                      ))}
                    </details>
                  )}
                </>
              )}
              <div className="ps-box ps-file-list">
                {shown.map((f) => (
                  <button
                    className="ps-item"
                    key={f.path}
                    onClick={() => inspect(f.path)}
                  >
                    <FileSearch />
                    <div>
                      <b>{f.path}</b>
                      <small>
                        {fileFormat(f)} · {fmt(f.size)} bytes{" "}
                        {f.hash ? " · SHA-256 " + f.hash.slice(0, 12) : ""}
                      </small>
                    </div>
                    <small>{change(f)}</small>
                    <span>
                      {f.problem ||
                        (f.checked
                          ? fmt(f.checked) + " checked"
                          : fmt(f.records) + " records")}
                    </span>
                    <span>
                      {f.checked ? f.errors+" errors" : "Not validated"} · {f.warnings} warnings
                    </span>
                    <ChevronRight />
                  </button>
                ))}
                {folder === null &&
                  !other &&
                  removed.map((f) => (
                    <div className="ps-item" key={f.path}>
                      {f.path} · Removed
                    </div>
                  ))}
                {!shown.length && <p>No matching files.</p>}
              </div>
            </>
          )}
          {kind && (
            <SnapshotBoard
              files={files}
              previous={base?.files}
              initial={kind}
              onContract={
                project.available
                  ? (type, file) => {
                      navigate(
                        contractLink(
                          project.id,
                          run.id,
                          type,
                          file ? files.indexOf(file) : undefined
                        ),
                        { state: { openContract: true } }
                      );
                    }
                  : undefined
              }
              close={() => setKind("")}
            />
          )}
          {focus !== undefined && (
            <Report
              report={report}
              focus={focus}
              close={() => {
                inspect(undefined);
                setKind("");
              }}
              useFile={
                project.available
                  ? async (path) => {
                      const index = files.findIndex((f) => f.path === path);
                      if (index < 0 || !files[index].hash) throw Error();
                      navigate(
                        "?editor&project=" +
                          project.id +
                          "&run=" +
                          run.id +
                          "&file=" +
                          index
                      );
                    }
                  : undefined
              }
            />
          )}
        </>
      )}
    </>
  );
}
