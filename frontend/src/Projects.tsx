import { useState, useEffect, useMemo, useRef } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  Layers,
  Settings2,
  Play,
  History,
  FileSearch,
  Workflow,
  X,
  TriangleAlert,
  Database,
  Files,
} from "lucide-react";
import { Replay } from "./Replay";
import { request } from "./inventory";
import { Pdf, Report } from "./Folder";
import { fileFormat, type FileReport, type Assessment } from "./assessment";
import "./projects.css";

type Summary = {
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
const query = new URLSearchParams(location.search),
  id = query.get("project"),
  pin = Number(query.get("run"));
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
        : "passed"
      : r?.status ?? "ready";
  return <span className={"ps-badge " + status}>{status}</span>;
}
function Create({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, fail] = useState(""),
    [busy, set] = useState(false);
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
            const p = await request("projects", { name, folder });
            await request("projects/" + p.id + "/runs", {});
            location.assign("?project=" + p.id);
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
  async function analyze() {
    if (!p) return;
    wait(true);
    setError("");
    try {
      await request(
        "projects/" +
          p.id +
          "/runs" +
          (running ? "/" + latest.id + "/cancel" : ""),
        {}
      );
      if (pin) location.assign("?project=" + p.id);
      else bump((t) => t + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      wait(false);
    }
  }
  return (
    <div className="ps">
      <div className="ps-top">
        <a className="ps-logo" href="/">
          <i>
            <Layers size={19} />
          </i>
          Pipeline Studio
        </a>
        <a href="/" aria-current="page">
          <FolderOpen />
          Projects
        </a>
        <a href="?editor">
          <Workflow />
          Editor
        </a>
        <a className="ps-settings" href="?settings">
          <Settings2 />
          Settings
        </a>
      </div>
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
                    <a key={p.id} href={"?project=" + p.id}>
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
                            fmt(p.latest.summary.checked) +
                            " R4 checks"
                          : active(p.latest)
                          ? p.latest?.done + " / " + p.latest?.total + " files"
                          : "No snapshot"}
                      </span>
                      {badge(p.latest)}
                      <ChevronRight />
                    </a>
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
              <a href="?sources">
                Private browser analysis <ArrowUpRight />
              </a>
              <a href="?profiles&live&compare">
                Observation demo <ArrowUpRight />
              </a>
              <a href="?mcp">
                Connect MCP <ArrowUpRight />
              </a>
            </div>
            {creating && <Create close={() => open(false)} />}
          </>
        ) : !p ? (
          <p>
            Project unavailable. <a href="/">All projects</a>
          </p>
        ) : (
          <>
            <a className="ps-crumb" href="/">
              Projects <ChevronRight /> {p.folder || "Server root"}
            </a>
            <div className="ps-row">
              <h1>{p.name}</h1>
              <button
                className="ps-action"
                disabled={busy || (!p.available && !running)}
                onClick={analyze}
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
            <Workspace project={p} runs={runs} />
          </>
        )}
      </article>
    </div>
  );
}
function Workspace({ project, runs }: { project: Project; runs: Run[] }) {
  const [tab, go] = useState("Overview"),
    [focus, inspect] = useState<string>(),
    [report, set] = useState<Snapshot>(),
    [error, fail] = useState(""),
    [base, compare] = useState<Snapshot>();
  const successes = runs.filter((r) => r.status === "complete");
  const run = pin ? successes.find((r) => r.id === pin) : successes[0];
  const prev = successes.find((r) => run && r.id < run.id);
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
  const removed =
    base?.files.filter((f) => !files.some((v) => v.path === f.path)) ?? [];
  const findings = files
    .flatMap((f) =>
      [
        ...(f.problem
          ? [{ path: "File", message: f.problem, severity: "error", count: 1 }]
          : []),
        ...f.findings,
      ].map((issue) => ({ ...issue, file: f.path }))
    )
    .sort((a, b) =>
      a.severity === b.severity
        ? b.count - a.count
        : a.severity === "error"
        ? -1
        : 1
    );
  const [versions, versionsSet] = useState<
    { revision: number; created: string; frozen: boolean }[]
  >([]);
  useEffect(() => {
    request("projects/" + project.id + "/versions")
      .then(versionsSet)
      .catch(() => fail("Cannot load pipeline versions."));
  }, [project.id, tab]);
  const link = "?project=" + project.id;
  const totals = new Map<string, number>();
  files.forEach((f) =>
    f.groups.forEach((g) =>
      totals.set(g.type, (totals.get(g.type) || 0) + g.total)
    )
  );
  return (
    <>
      <nav>
        {["Overview", "Files", "Runs", "Versions"].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => go(t)}>
            {t === "Runs" && <History />}
            {t}
            {t === "Runs" ? " · " + runs.length : ""}
          </button>
        ))}
        <a href={"?editor&project=" + project.id}>
          <Workflow />
          Pipeline <ArrowUpRight />
        </a>
      </nav>
      {error && <p role="alert">{error}</p>}
      {tab === "Versions" ? (
        <>
          <div className="ps-box ps-list">
            {versions.map((v) => (
              <a key={v.revision} href={link + "&editor&version=" + v.revision}>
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
              </a>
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
            <a key={r.id} href={r.summary ? link + "&run=" + r.id : link}>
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
              {badge(r)}
              <ChevronRight />
            </a>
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
              Snapshot #{run.id} · {date(report.time)} ·{" "}
              {run.origin === "mcp" ? "MCP" : "Studio"}{" "}
              {pin > 0 && <a href={link}>Follow latest →</a>}
            </span>
            <Pdf report={report} />
          </div>
          {tab === "Overview" ? (
            <>
              <div className="ps-stats">
                {(
                  [
                    ["Files", summary.files],
                    ["R4 checked", summary.checked],
                    ["Errors", summary.errors],
                    ["Warnings", summary.warnings],
                    ["Unchecked files", summary.problems],
                  ] as const
                ).map(([label, v], i) => (
                  <div key={label}>
                    <small>{label}</small>
                    <strong className={v > 0 && i >= 2 ? "attention" : ""}>
                      {fmt(v)}
                    </strong>
                  </div>
                ))}
              </div>
              <div className="ps-columns">
                <section className="ps-box">
                  <h2>
                    <TriangleAlert />
                    Findings
                  </h2>
                  {findings.slice(0, 8).map((f, i) => (
                    <button
                      className="ps-item"
                      key={i}
                      onClick={() => inspect(f.file)}
                    >
                      <span className={"ps-dot " + f.severity} />
                      <div>
                        <b>{f.path}</b>
                        <small>
                          {f.message} · {f.file}
                        </small>
                      </div>
                      <b>× {fmt(f.count)}</b>
                      <ChevronRight />
                    </button>
                  ))}
                  {!findings.length && (
                    <p>
                      {files.length
                        ? "No findings in analyzed files."
                        : "No supported files in this directory."}
                    </p>
                  )}
                  {findings.length > 8 && (
                    <button onClick={() => inspect("")}>
                      Inspect all files <ArrowRight />
                    </button>
                  )}
                </section>
                <section className="ps-box">
                  <h2>
                    <Database />
                    Resource & record counts
                  </h2>
                  {[...totals]
                    .sort((a, b) => b[1] - a[1])
                    .map(([t, v]) => (
                      <div key={t} className="ps-item">
                        <div>{t}</div>
                        <b>{fmt(v)}</b>
                      </div>
                    ))}
                  <p>
                    R4 checks include Bundle containers. Other data is profiled
                    by structure.
                  </p>
                </section>
              </div>
              <div className="ps-row ps-meta">
                <button className="minor" onClick={() => go("Files")}>
                  <Files />
                  Inspect files & coverage <ArrowRight />
                </button>
                {base && prev && (
                  <span>
                    vs #{prev.id} ·{" "}
                    {files.filter((f) => change(f) === "Added").length} added ·{" "}
                    {files.filter((f) => change(f) === "Changed").length}{" "}
                    changed · {removed.length} removed ·{" "}
                    {summary.errors - (prev.summary?.errors ?? 0)} error delta
                  </span>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="ps-box">
                {files.map((f) => (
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
                      {f.errors} errors · {f.warnings} warnings
                    </span>
                    <ChevronRight />
                  </button>
                ))}
                {removed.map((f) => (
                  <div className="ps-item" key={f.path}>
                    {f.path} · Removed
                  </div>
                ))}
                {!files.length && <p>No supported files.</p>}
              </div>
            </>
          )}
          {focus !== undefined && (
            <Report
              report={report}
              focus={focus}
              close={() => inspect(undefined)}
              useFile={
                project.available
                  ? async (path) => {
                      const index = files.findIndex((f) => f.path === path);
                      if (index < 0 || !files[index].hash) throw Error();
                      location.assign(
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
