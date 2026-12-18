import { ValidationSummary } from "./ValidationSummary";
import { validationTone, validationBadge, type ValidationSnapshot } from "./validationStatus";
import { PanelResize } from "./PanelResize";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Link, useStudioLocation, useStudioNavigate } from "./navigation";
import { Background, MarkerType, ReactFlow, ViewportPortal } from "@xyflow/react";
import { Radio, RotateCcw, MousePointer2, Braces, X } from "lucide-react";
import { library, nodeTypes, type Block, type Pipeline } from "./blocks";
import { useEditorQuery } from "./EditorRoute";
import { projectLink, activityLink } from "./routes";
import { request } from "./inventory";
import { LiveMapping, type LiveDraft } from "./LiveMapping";
import "./broadcast.css";
import {liveLayout} from "./liveLayout";

type Step = { node: string; title: string; detail: string; error: boolean };
type RecordInfo = {
  id: string;
  path: string;
  state: string;
  updated: number;
  revision: number;
  snapshot: number;
};
export const MatrixFeed = createContext<{ frame?: Frame; online: boolean }>({
  online: false,
});
export type Frame = RecordInfo & {
  assembly?: boolean;
  file?: number;
  routing?: ValidationSnapshot;
  outputValidation?: ValidationSnapshot;
  matrix?: import("./validationMatrix").MatrixOutput;
  project: string;
  graph: Pipeline;
  steps: Step[];
  before?: { errors: number; checked: number };
  after?: { errors: number; checked: number; assignments: number };
  kept?: number | null;
  coverage?: {
    path: string;
    before: number;
    total: number;
    after: number;
    outTotal: number;
  }[];
  draft?: LiveDraft;
};

export function AgentActivity({ project }: { project: string }) {
  const { frame } = useContext(MatrixFeed);
  const editor = useEditorQuery();
  if (!frame || frame.project !== project) return null;
  return (
    <Link
      className="agent-activity"
      to={activityLink(project, editor)}
      title={frame.path}
    >
      <Radio size={14} />
      {frame.state === "running" ? "Watch agent" : "Agent history"}
    </Link>
  );
}

export function useBroadcast() {
  const { search } = useStudioLocation(),
    navigate = useStudioNavigate();
  const q = new URLSearchParams(search);
  const project = q.get("project"),
    watch = q.has("watch") && !!project;
  const follow = !q.has("trace") || !(watch || q.has("matrix"));
  const [latest, set] = useState<Frame>(),
    [online, connect] = useState(false);
  const last = useRef("");
  useEffect(() => {
    set(undefined);
    connect(false);
    if (!project || !/^[a-f0-9]{32}$/.test(project)) return;
    if (!follow) return;
    // Release the HTTP/1 connection in background tabs. On return the stream
    // starts with a complete frame, including any steps missed while hidden.
    let events: EventSource | undefined;
    let retry = 0;
    const sync = () => {
      clearTimeout(retry);
      events?.close();
      connect(false);
      if (document.hidden) return;
      events = new EventSource("/api/projects/" + project + "/broadcast");
      events.onmessage = (e) => {
        connect(true);
        const data = JSON.parse(e.data) as Frame | null;
        if (data?.project === project) set(data);
      };
      const stream = events;
      events.onerror = () => {
        if (events !== stream) return;
        connect(false);
        stream.close();
        retry = window.setTimeout(sync, 1800);
      };
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      clearTimeout(retry);
      events?.close();
    };
  }, [project, follow]);
  const selected = q.has("matrix") ? q.get("trace") : null;
  const [pinned, pin] = useState<Frame>();
  useEffect(() => {
    let active = true;
    pin(undefined);
    if (project && selected && /^[a-f0-9-]{36}$/.test(selected)) {
      request("projects/" + project + "/broadcasts/" + selected)
        .then((data) => {
          if (active) pin(data);
        })
        .catch(() => {
          if (active) pin(undefined);
        });
    }
    return () => {
      active = false;
    };
  }, [project, selected]);
  const frame = selected
    ? pinned?.id === selected && pinned.project === project
      ? pinned
      : undefined
    : latest?.project === project
    ? latest
    : undefined;
  useEffect(() => {
    if (!frame || last.current === frame.id) return;
    last.current = frame.id;
    if (
      frame.state === "running" &&
      q.has("editor") &&
      !watch &&
      !document.querySelector("dialog[open], .cb-screen") &&
      !document.activeElement?.matches("input,textarea,[contenteditable=true]")
    ) {
      navigate(activityLink(frame.project, q));
    }
  }, [frame, search]);
  return {
    frame,
    online,
    live: watch ? (
      <Broadcast
        key={project}
        project={project}
        latest={frame}
        online={online}
        trace={q.get("trace")}
      />
    ) : null,
  };
}

function Broadcast({
  project,
  latest,
  online,
  trace,
}: {
  project: string;
  latest?: Frame;
  online: boolean;
  trace: string | null;
}) {
  const [name, rename] = useState("Project"),
    [history, list] = useState<RecordInfo[]>([]),
    [archived, read] = useState<Frame>(),
    [error, warn] = useState("");
  const root = "projects/" + project + "/broadcasts";
  const query = new URLSearchParams(useStudioLocation().search);
  const editor = useEditorQuery();
  const url = activityLink(project, query);
  useEffect(() => {
    request("projects")
      .then((data) =>
        rename(
          data.projects.find((p: { id: string }) => p.id === project)?.name ??
            "Unknown project"
        )
      )
      .catch(() => warn("Cannot load project"));
  }, [project]);
  useEffect(() => {
    let stop = false;
    request(root)
      .then((rows) => {
        if (!stop) list(rows);
      })
      .catch(() => {
        if (!stop) warn("Cannot load history");
      });
    return () => {
      stop = true;
    };
  }, [root, latest?.id, latest?.state, online]);
  useEffect(() => {
    let stop = false;
    warn("");
    read(undefined);
    if (trace)
      request(root + "/" + encodeURIComponent(trace))
        .then((data) => {
          if (!stop) read(data);
        })
        .catch(() => {
          if (!stop) warn("Run unavailable");
        });
    return () => {
      stop = true;
    };
  }, [trace, root]);
  const frame = trace ? archived : latest;
  const [scan, setScan] = useState<{
    id: number;
    done: number;
    total: number;
    status: string;
    summary?: { errors: number; checked: number; validated?:boolean; records?:number; problems?:number };
  }>();
  const [progress, setProgress] = useState<{
    trace: string;
    revision: number | null;
    last?: { valid: boolean; errors: number };
    sentExecution?: number;
    resourcePath?: string;
  }>();
  const completed = frame?.draft && frame.state === "passed" ? frame.id : null;
  useEffect(() => {
    let active = true;
    let timer: number;
    async function update() {
      try {
        const [runs, status] = await Promise.all([
          trace ? null : request("projects/" + project + "/runs"),
          completed ? request(root + "/" + completed + "/freeze") : null,
        ]);
        if (active) {
          setScan(runs?.runs?.[0]);
          setProgress(status ? { ...status, trace: completed } : undefined);
        }
      } catch {
        /* Retry on the next poll after reconnecting. */
      }
      if (active) timer = window.setTimeout(update, 1500);
    }
    update();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [project, root, completed, trace]);
  const pending =
    !trace &&
    scan &&
    (!frame || scan.id > frame.snapshot) &&
    ["queued", "running", "complete"].includes(scan.status)
      ? scan
      : null;
  const current =
    progress?.trace === completed && !pending ? progress : undefined;
  return (
    <div className="studio cast">
      <div className="cast-bar">
        <Link to={projectLink(project, "Pipeline", query, editor)}>
          ← Editor
        </Link>
        <span className={online ? "connected" : ""}>
          <Radio size={15} />
          {trace
            ? "Agent history"
            : online
            ? frame?.state === "running"
              ? "Agent running"
              : "Agent activity"
            : "Connecting…"}
        </span>
        {frame && !pending && (
          <>
            <b title={frame.path}>{frame.path.split("/").at(-1)}</b>
            <small>
              v{frame.revision} · Snapshot #{frame.snapshot}
            </small>
          </>
        )}
        {(frame?.routing || frame?.outputValidation?.routes.length) && !pending && frame.file != null && (
          <Link className="minor" to={"?" + new URLSearchParams({
            project, editor:"", run:String(frame.snapshot), version:String(frame.revision),
            file:String(frame.file), contractType:""
          })}>Profile rules</Link>
        )}
        {trace && <Link to={url}>Follow live</Link>}
        {!pending && frame?.matrix && frame.draft && (
          <Link
            to={
              "?" +
              new URLSearchParams({
                project,
                run: String(frame.snapshot),
                matrix: frame.path,
                trace: frame.id,
              })
            }
          >
            Open in matrix
          </Link>
        )}
        <details>
          <summary>History · {history.length}</summary>
          <div>
            {history
              .filter((r) => r.state !== "running")
              .map((r) => (
                <Link
                  key={r.id}
                  to={url + "&trace=" + r.id}
                  onClick={(e) =>
                    e.currentTarget.closest("details")?.removeAttribute("open")
                  }
                >
                  <b>{r.path}</b>
                  <small>
                    {new Date(r.updated).toLocaleString()} · v{r.revision} ·{" "}
                    {r.state}
                  </small>
                </Link>
              ))}
            {!history.length && <p>No completed runs yet</p>}
          </div>
        </details>
      </div>
      {current?.revision && (
        <div className="cast-progress" role="status">
          <b>✓ Frozen v{current.revision}</b>
          {current.last ? (
            <b>
              {current.last.valid ? "✓ Passed" : "Stopped"} · Agent off ·{" "}
              {current.last.errors ?? "—"} errors
            </b>
          ) : (
            <span>Ready to run without agent</span>
          )}
          {current.resourcePath ? (
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={
                "http://" +
                window.location.hostname +
                ":18888" +
                current.resourcePath
              }
            >
              ✓ Created · Open in OctoFHIR ↗
            </a>
          ) : current.sentExecution ? (
            <span>Awaiting OctoFHIR confirmation</span>
          ) : null}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {pending ? (
        <div className="cast-empty" role="status">
          <small>
            Snapshot #{pending.id} · {name}
          </small>
          <strong>
            {pending.status === "complete"
              ? "Source scan complete"
              : "Scanning source files"}
          </strong>
          <progress
            value={pending.done}
            max={pending.total || 1}
            style={{ width: "100%" }}
          />
          <span>
            {pending.done} / {pending.total} files
          </span>
          {pending.summary?.validated===false ? <span>{pending.summary.records?.toLocaleString()} records · {pending.summary.problems} unreadable · Structure only</span> : pending.summary && (
            <span>
              {pending.summary.checked.toLocaleString()} checked ·{" "}
              {pending.summary.errors} errors
            </span>
          )}
          {frame && (
            <Link style={{ color: "#5342b2" }} to={url + "&trace=" + frame.id}>
              View previous mapping
            </Link>
          )}
        </div>
      ) : frame ? (
        <Trace
          key={frame.id}
          frame={frame}
          delivered={!!current?.resourcePath}
          validated={!!current?.last?.valid}
        />
      ) : (
        <div className="cast-empty">
          {trace ? "Opening trace…" : "Waiting for an MCP run"}
          <small>
            Waiting for analysis or graph assembly · This screen follows
            automatically
          </small>
        </div>
      )}
    </div>
  );
}

function Trace({
  frame: f,
  delivered,
  validated,
}: {
  frame: Frame;
  delivered: boolean;
  validated: boolean;
}) {
  const [cursor, pick] = useState<number | null>(null),
    [replay, play] = useState(false);
  const code = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLElement>(null);
  const [narrow,compact]=useState(false);
  const layout=liveLayout(f.graph,narrow);
  const fit = useRef(() => {});
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {compact(entry.contentRect.width<580);fit.current()});
    observer.observe(canvas.current!);
    return () => observer.disconnect();
  }, []);
  const end = f.steps.length - 1,
    index = cursor ?? end,
    step = f.steps[index];
  const proposalIndex =
    f.draft?.step ?? f.steps.findIndex((s) => s.title === "MCP proposes FML");
  const draft =
    proposalIndex >= 0 && index >= proposalIndex ? f.draft : undefined;
  const running = f.state === "running",
    active = running || replay || !!f.assembly;
  useEffect(() => {
    if (!replay) return;
    const timer = setTimeout(
      () => {
        if (index >= end) {
          play(false);
          pick(null);
        } else pick(index + 1);
      },
      index === proposalIndex ? 5200 : 1050
    );
    return () => clearTimeout(timer);
  }, [index, replay, end, proposalIndex]);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [index]);
  const trail = f.steps.slice(0, index + 1).reverse();
  const visible = f.assembly
    ? f.graph.nodes.slice(0, index + 1)
    : f.graph.nodes;
  useEffect(() => {
    if (f.assembly || layout) {
      const raf = requestAnimationFrame(() => fit.current());
      return () => cancelAnimationFrame(raf);
    }
  }, [f.assembly, f.assembly ? index : 0, narrow]);
  const validationResult = f.outputValidation ?? (f.routing?.resources ? f.routing : undefined);
  const report = validationResult && {...validationResult,source:{path:f.path,snapshot:f.snapshot,revision:f.revision}};
  const showReport = !!report && (index === end || step.node === report.node);
  const nodes: Block[] = visible.map((node,i) => {
    const place=layout?.[i];
    const action = trail.find((s) => s.node === node.id);
    const current = node.id === step.node;
    const validation = node.data.kind === "validate";
    const snapshot = validation && showReport && report?.node === node.id ? report : undefined;
    const tone = validation
      ? (index === end || snapshot) ? validationTone(f.after, snapshot)
        : action?.error ? "rejected" : "idle"
      : undefined;
    const untested = f.assembly && (!action || action.detail === "Draft block" || action.title.startsWith("Add "));
    const result =
      !replay &&
      cursor === null &&
      (node.data.kind === "server" && delivered
        ? "Created in OctoFHIR"
        : node.data.kind === "output" && validated
        ? "Validated · Agent off"
        : "");
    return {
      ...node,
      position:place?.position??node.position,
      type: "block",
      width: 184,
      height: 100,
      measured: { width: 184, height: 100 },
      data: {
        ...node.data,
        entry:place?.entry,exit:place?.exit,
        label: library[node.data.kind].title,
        validationTone: tone,
        live:
          (snapshot && validationBadge(snapshot).status) ||
          (validation && (untested || !action) ? "Not run" : "") ||
          (validation && f.after && index === end ? "Output · " + f.after.errors + " errors" : "") ||
          result ||
          (node.data.kind==="summary" && action?.title==="Input failed validation" ? "Source · "+(f.before?.errors??0)+" base errors" : action?.title) ||
          (node.data.kind === "server" ? "Manual delivery" : "Not run"),
      },
      className: [
        current ? "cast-focus" : "",
        action?.error || tone === "rejected" ? "cast-error" :
        tone === "attention" ? "cast-warning" :
        tone === "idle" || untested || (!action && !result) || (f.assembly && !snapshot) ? "cast-idle" : "cast-done"
      ].join(" "),
    };
  });
  const focus = nodes.find((n) => n.id === step.node);
  const showResult = index === end && !running;
  const edges = f.graph.edges
    .filter((e) => !f.assembly || visible.some((n) => n.id === e.target))
    .map((e) => ({
      ...e,
      type:layout?"straight":e.type,
      markerEnd:layout ? {type:MarkerType.ArrowClosed,color:"#8793a9",width:16,height:16}:e.markerEnd,
      animated: active && e.target === step.node,
      style: {
        stroke: e.target === step.node ? "#7566cf" : "#aab4c6",
        strokeDasharray: e.targetHandle === "context" ? "5 5" : undefined,
      },
    }));
  const jump = (n: number) => {
    play(false);
    pick(n);
  };
  return (
    <>
      <div className="workspace">
        <div className="stage">
          <main ref={canvas}>
            <ReactFlow
              key={narrow?"compact":"wide"}
              id="mcp-live-graph"
              onInit={(flow) => {
                fit.current = () => {
                  const width = canvas.current?.clientWidth;
                  if (width)
                    void flow.fitView({
                      padding: width < 600 ? 12 : 30,
                      maxZoom: 1.1,
                    });
                };
                fit.current();
              }}
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              nodesDraggable={false}
              nodesConnectable={false}
              deleteKeyCode={null}
              elementsSelectable={false}
              fitView
              fitViewOptions={{ padding: 30, maxZoom: 1.1 }}
              minZoom={0.12}
              onNodeClick={(_, node) => {
                const i = f.steps.map((s) => s.node).lastIndexOf(node.id);
                if (i >= 0) jump(i);
              }}
            >
              <Background color="#d7dce6" gap={19} size={1.1} />
              {active && focus && (
                <ViewportPortal>
                  <div
                    className="cast-pointer"
                    style={{
                      transform:
                        "translate(" +
                        (focus.position.x + 140) +
                        "px," +
                        (focus.position.y + 73) +
                        "px)",
                    }}
                  >
                    <MousePointer2 size={25} fill="#7856df" />
                    <b>
                      {f.assembly || step.title.startsWith("MCP")
                        ? "Agent"
                        : step.title.includes("FML")
                        ? "Rust"
                        : "Studio"}
                    </b>
                  </div>
                </ViewportPortal>
              )}
            </ReactFlow>
          </main>
        </div>
        <PanelResize panel="activity" />
        <section className={draft ? "cast-trace has-mapping" : "cast-trace"}>
          <div>
            <strong>
              {replay
                ? "Replay"
                : running
                ? "Running"
                : f.assembly
                ? f.state === "review" || f.steps.some(s => s.error) ? "Needs review" : "Graph saved"
                : f.state === "passed"
                ? "Passed"
                : f.state === "review"
                ? "Needs review"
                : f.state === "interrupted"
                ? "Interrupted"
                : "Stopped"}
            </strong>
            {running && cursor !== null ? (
              <button onClick={() => pick(null)}>Follow</button>
            ) : (
              !running && (
                <button
                  onClick={() => {
                    pick(0);
                    play(true);
                  }}
                >
                  <RotateCcw />
                  Replay
                </button>
              )
            )}
          </div>
          {showReport && report && !draft && <div className="cast-verdict">
            <div className="cast-total"><strong>{report.base.errors+report.errors}</strong> errors <span>· {report.base.checked} checked</span></div>
            <div>FHIR {report.base.fhirVersion??"R4"}<b>{report.base.errors} errors</b></div>
            {!!report.routes.length && <>
              <div>Profiles<b>{report.resources.failed} / {report.resources.checked} failed</b></div>
              <div>Routing<b>{report.resources.unmatched} unmatched{report.resources.conflicts?" · "+report.resources.conflicts+" conflicts":""}</b></div>
            </>}
            {showResult && f.kept!=null && <details className="run-coverage">
              <summary>{+f.kept.toFixed(2)}% fields retained</summary>
              {f.coverage?.map(c=><p key={c.path}>{c.path} · {c.before}/{c.total} → {c.after}/{c.outTotal}</p>)}
            </details>}
            <ValidationSummary result={report} compact jump={report.output ? undefined : i => jump(end - report.routes.length + i)}/>
          </div>}
          <ol aria-label="Run steps">
            {f.steps.map((s, i) => (
              <li key={i}>
                <button
                  ref={i === index ? selected : null}
                  aria-current={i === index ? "step" : undefined}
                  className={s.error ? "problem" : ""}
                  onClick={() => jump(i)}
                >
                  <small>{String(i + 1).padStart(2, "0")}</small>
                  {s.title}
                </button>
              </li>
            ))}
          </ol>
          {(!showReport || draft) && <section aria-live="polite" key={draft ? "mapping" : "step"}>
            <b>{step.title}</b>
            {index !== proposalIndex && <p>{step.detail}</p>}
            {showReport && report && (
              <ValidationSummary result={report} jump={report.output ? undefined : i => jump(end - report.routes.length + i)} />
            )}
            {draft && <LiveMapping draft={draft} />}
          </section>}
          {draft && (
            <button
              className="cast-code"
              onClick={() => code.current?.showModal()}
            >
              <Braces />
              Full mapping
            </button>
          )}
          {draft && (
            <dialog ref={code}>
              <button aria-label="Close" onClick={() => code.current?.close()}>
                <X />
              </button>
              <h3>Mapping preview</h3>
              {draft.decisions.map((d, i) => (
                <div key={i}>
                  <b>
                    {d.source} → {d.target}
                  </b>
                  <p>{d.reason}</p>
                </div>
              ))}
              <pre>{draft.map}</pre>
            </dialog>
          )}
        </section>
      </div>
      {f.assembly ? (
        <div className="cast-results">
          <b>
            {visible.length} {visible.length === 1 ? "block" : "blocks"}
          </b>
          <span>{f.routing ? "Input checked · Output not run" : "Graph only · Not run"}</span>
          <small>Draft v{f.revision} · No delivery</small>
        </div>
      ) : (
        report && !f.draft ? null : <div className="cast-results">
          <span>
            {report?"Base errors":"Errors"}{" "}
            <b>
              {f.before?.errors ?? "—"} →{" "}
              {showResult ? report?.base.errors ?? f.after?.errors ?? "—" : "…"}
            </b>
          </span>
          {showResult &&
            f.coverage?.map((c) => (
              <span key={c.path}>
                {c.path}{" "}
                <b>
                  {c.before}/{c.total} → {c.after}/{c.outTotal}
                </b>
              </span>
            ))}
          {showResult && f.kept != null && (
            <span>
              Fields retained <b>{+f.kept.toFixed(2)}%</b>
            </span>
          )}
          <small>Mapping preview · Source unchanged</small>
        </div>
      )}
    </>
  );
}
