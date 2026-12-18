import { PanelResize } from "./PanelResize";
import { SourceBranches } from "./SourceBranches";
import {
  addBranches,
  removeBranch,
  branchNodes,
  branchTarget,
  sourcesOf,
} from "./branches";
import { AgentActivity, MatrixFeed, useBroadcast } from "./Broadcast";
import { useBlocker, useLocation, Navigate, Outlet } from "react-router";
import { StudioBar } from "./StudioBar";
import { studioURL, studioSearch, reportTab } from "./routes";
import { Link, useStudioLocation } from "./navigation";
import { EditorRoute, useEditorQuery } from "./EditorRoute";
import { editorRoute, isSourceView } from "./routes";
import { Review } from "./Findings";
import { openProject, type OpenProject } from "./projectEditor";
import { serializeFrozen } from "./frozen";
import {ServerValidation} from "./ServerValidation";
import {ValidationSummary} from "./ValidationSummary";
import {validationBadge, type ValidationSnapshot} from "./validationStatus";
import { request } from "./inventory";
import { FrozenControls } from "./FrozenControls";
import { Builder, Execution } from "./Workflow";
import { Snowflake, PencilLine, Ellipsis } from "lucide-react";
import { CoverageButton } from "./Heatmap";
import { Cursor } from "./Loop";
import { Inspector } from "./inspect";
import { useRuntime } from "./runtime";
import { Activity } from "./blocks";
import { Play } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  MarkerType,
  addEdge,
  useReactFlow,
  useViewport,
  type Edge,
} from "@xyflow/react";
import {
  Boxes,
  Check,
  Download,
  Focus,
  GripVertical,
  Minus,
  PanelLeft,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import "@fontsource-variable/inter";
import "@xyflow/react/dist/style.css";
import {
  block,
  Glyph,
  kinds,
  library,
  nodeTypes,
  starter,
  type Block,
  type Kind,
  type Pipeline,
} from "./blocks";
import "./style.css";

const storageKey = "fhir-pipeline:draft:v4";
const fit = { padding: 48, maxZoom: 0.94 };
const dragKey = "application/x-pipeline-block";

function load(profiles: boolean, sources: boolean): Pipeline {
  if (profiles) return { ...starter(), title: "Observation profiles" };
  if (sources) return { ...starter(), title: "Source assessment" };
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored) return JSON.parse(stored);
  } catch {
    /* Private windows may disable storage. */
  }
  return starter();
}

function snapshot({ title, nodes, edges }: Pipeline) {
  return JSON.stringify(
    {
      title,
      nodes: nodes.map(({ id, type, position, data }) => ({
        id,
        type,
        position,
        data,
      })),
      edges: edges.map(({ selected: _selected, ...edge }) => edge),
    },
    null,
    2
  );
}

function Palette({
  add,
  close,
}: {
  add: (kind: Kind) => void;
  close: () => void;
}) {
  const [query, search] = useState("");
  const matches = kinds.filter((k) =>
    (library[k].title + " " + library[k].detail)
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  );
  return (
    <aside>
      <div className="heading">
        <Boxes size={19} />
        Block library
        <button aria-label="Close library" onClick={close}>
          <X />
        </button>
      </div>
      <label className="search">
        <Search size={16} />
        <input
          type="search"
          placeholder="Search blocks"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      {Array.from(new Set(matches.map((k) => library[k].group))).map(
        (group) => (
          <section key={group}>
            <h2>{group}</h2>
            {matches
              .filter((k) => library[k].group === group)
              .map((kind) => (
                <button
                  key={kind}
                  className="item"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(dragKey, kind);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  onClick={() => add(kind)}
                  title={"Add " + library[kind].title}
                >
                  <Glyph kind={kind} />
                  {library[kind].title}
                  <GripVertical className="grip" />
                </button>
              ))}
          </section>
        )
      )}
      {!matches.length && <p>No matching blocks</p>}
      <p className="hint">Drag a block onto the canvas or click to add it.</p>
    </aside>
  );
}

function Zoom() {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return (
    <div className="zoom toolbar">
      <button title="Zoom out" onClick={() => flow.zoomOut()}>
        <Minus />
      </button>
      <button title="Actual size" onClick={() => flow.zoomTo(1)}>
        {Math.round(zoom * 100)}%
      </button>
      <button title="Zoom in" onClick={() => flow.zoomIn()}>
        <Plus />
      </button>
      <button
        title="Fit view"
        onClick={() => flow.fitView({ ...fit, duration: 250 })}
      >
        <Focus />
      </button>
    </div>
  );
}

function Studio({ workspace }: { workspace?: OpenProject }) {
  const params = useEditorQuery();
  const profiles = params.has("profiles"),
    sources = isSourceView(params);
  const route = useStudioLocation();
  const foreground = editorRoute(route.search) !== null;
  const [graph, set] = useState(
    () => workspace?.graph ?? load(profiles, sources)
  );
  const roots = sourcesOf(graph);
  const [currentSource, pickSource] = useState(
    workspace?.selectedSource ?? roots[0]?.id
  );
  const sourceId =
    roots.find((n) => n.id === currentSource)?.id ?? roots[0]?.id;
  const branch = roots.length > 1 ? branchNodes(graph, sourceId) : graph.nodes;
  const [rev, setRev] = useState(workspace?.head ?? 0);
  const [saving, store] = useState(false);
  const [savedVersion, version] = useState(workspace?.revision ?? 0);
  const [open, show] = useState(() => !workspace && window.innerWidth > 800);
  const [saved, save] = useState(false);
  const [editing, edit] = useState<string | undefined>(
    profiles
      ? "contract"
      : workspace &&
        (params.has("file") || params.has("contractType")) &&
        !params.has("finding")
      ? branch.find((n) => n.data.kind === "contract")?.id ?? "summary"
      : sources
      ? "summary"
      : undefined
  );
  const [loadedContract, readyContract] = useState(!workspace);
  const [contractOpen, setContractOpen] = useState(
    (profiles && (params.has("contract") || params.has("live"))) ||
      params.has("contractType")
  );
  const [contractFocus, focusContract] = useState(
    params.get("contractType") ?? undefined
  );
  const flow = useReactFlow<Block, Edge>();
  const canvas = useRef<HTMLElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const { nodes, edges } = graph;
  function selectNode(id?: string) {
    if (id && roots.length > 1) {
      const source = roots.find((root) =>
        branchNodes(graph, root.id).some((n) => n.id === id)
      );
      if (source) pickSource(source.id);
    }
    edit(id);
  }
  const rt = useRuntime(graph, selectNode, workspace?.get);
  useEffect(() => {
    if (!workspace) return;
    if (workspace.frozen) rt.restore(workspace.settings);
    else rt.reset(workspace.settings);
    readyContract(true);
    const summary = nodes.find((n) => n.data.kind === "summary");
    if (workspace.report && summary)
      rt.scan.loadReport(summary.id, workspace.report);
  }, [workspace]);
  // Returning to an already mounted editor from the report keeps unsaved edits.
  useEffect(() => {
    if (
      !workspace ||
      workspace.frozen ||
      !foreground ||
      !route.state?.openContract
    )
      return;
    const target = branch.find((n) => n.data.kind === "contract");
    if (target) {
      setContractOpen(true);
      focusContract(params.get("contractType") ?? undefined);
      edit(target.id);
    }
  }, [route.key, workspace]);
  // Compare on navigation only. Packing large IG archives on every keystroke is expensive.
  const checkpoint = useRef<{
    layout: string;
    settings: string;
    frozen: boolean;
  } | null>(null);
  function unsaved() {
    if (!workspace) return false;
    const baseline = checkpoint.current;
    try {
      if (
        snapshot(graph) === (baseline?.layout ?? snapshot(workspace.graph)) &&
        rt.frozen === (baseline?.frozen ?? workspace.frozen) &&
        serializeFrozen(graph, rt.records) ===
          (baseline?.settings ??
            serializeFrozen(workspace.graph, workspace.settings))
      )
        return false;
    } catch {
      /* Preserve edits even when the draft is incomplete. */
    }
    return true;
  }
  const blocker = useBlocker(({ nextLocation }) => {
    const next = editorRoute(studioSearch(nextLocation));
    return !!next && next !== "?" + params && (saving || unsaved());
  });
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (
      !saving &&
      confirm("Replace the open pipeline and discard unsaved edits?")
    )
      blocker.proceed();
    else blocker.reset();
  }, [blocker, saving]);
  useEffect(() => {
    if (!workspace) return;
    const guard = (event: BeforeUnloadEvent) => {
      if (!saving && !unsaved()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [workspace, graph, rt.records, rt.frozen, saving]);
  async function saveProject() {
    if (!workspace) return;
    store(true);
    try {
      const layout = snapshot(graph);
      const settings = serializeFrozen(graph, rt.records);
      const { revision } = await request(
        "projects/" + workspace.id + "/workflow",
        {
          revision: rev,
          graph: JSON.parse(layout),
          settings,
          frozen: rt.frozen,
        }
      );
      checkpoint.current = { layout, settings, frozen: rt.frozen };
      setRev(revision);
      version(revision);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Cannot save pipeline.");
    } finally {
      store(false);
    }
  }
  const analysis = nodes.find(
    (n) =>
      n.data.kind === "summary" && rt.parent(n.id)?.data.kind === "directory"
  );
  function analyze() {
    if (analysis) {
      edit(analysis.id);
      void rt.scan.start(analysis.id);
    }
  }
  useEffect(() => {
    if (params.has("analyze")) analyze();
  }, []);
  const [building, build] = useState(false);
  const [demoReady, demoSet] = useState(false);
  useEffect(() => {
    if (!profiles) return;
    let live = true;
    build(true);
    import("./profileDemo")
      .then((m) => m.profileDemo(params.get("profiles") === "valid"))
      .then((data) => {
        if (!live) return;
        rt.reset(data);
        demoSet(true);
      })
      .catch(() => {
        if (live) {
          build(false);
          rt.patch("contract", {
            error:
              "Cannot load the example. Start the API with examples/sources.",
          });
        }
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (demoReady) {
      build(false);
      const name = rt.records.input?.name;
      if (name && params.get("review") === name) rt.mapFile("input", name);
      else if (params.has("live") || params.has("contract")) {
        // Keep the paired designer mounted while the user explores the draft.
        const contract = nodes.find((n) => n.id === "contract");
        if (contract) void rt.run(contract);
      } else start();
    }
  }, [demoReady]);
  const locked = rt.frozen || building;
  useEffect(() => {
    if (!building || (profiles && !demoReady)) return;
    const timer = setTimeout(() => {
      build(false);
      start();
    }, 1950);
    return () => clearTimeout(timer);
  }, [building]);
  const active = nodes.find((n) => n.id === editing);
  const json = snapshot(graph);
  const visible = !!active;
  useEffect(() => {
    const timer = setTimeout(
      () =>
        void flow.fitView({
          ...fit,
          duration: 170,
          ...(visible &&
          roots.length > 1 &&
          branch.some((n) => n.id === editing)
            ? { nodes: branch }
            : {}),
        }),
      70
    );
    return () => clearTimeout(timer);
  }, [
    visible,
    open,
    flow,
    !!rt.loop.session,
    locked,
    roots.length,
    visible ? sourceId : "",
  ]);
  function start() {
    const end = branchTarget(branch);
    if (end) void rt.run(end);
  }
  useEffect(() => {
    try {
      if (sources || workspace) return;
      localStorage.setItem(storageKey, json);
      save(true);
    } catch {
      save(false);
    }
  }, [json]);

  function add(kind: Kind, event?: DragEvent) {
    if (locked || rt.busy) return;
    const rect = canvas.current!.getBoundingClientRect();
    const { x, y } = flow.screenToFlowPosition({
      x: event?.clientX ?? rect.left + rect.width / 2,
      y: event?.clientY ?? rect.top + rect.height / 2,
    });
    const node = block(kind, x - 92, y - 58, "node-" + Date.now());
    if (!event) {
      while (
        nodes.some(
          (n) =>
            Math.abs(n.position.x - node.position.x) < 190 &&
            Math.abs(n.position.y - node.position.y) < 130
        )
      ) {
        node.position.y += 150;
      }
    }
    set((g) => ({ ...g, nodes: [...g.nodes, node] }));
    if (!event) void flow.fitView({ ...fit, duration: 220 });
    if (window.innerWidth <= 800) show(false);
  }

  return (
    <div className="studio">
      <header className={workspace ? "project-tools" : undefined}>
        {!workspace && (
          <>
            {" "}
            <input
              className="title"
              aria-label="Pipeline name"
              readOnly={locked}
              ref={title}
              value={graph.title}
              maxLength={48}
              onChange={(e) => set({ ...graph, title: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              onBlur={() => {
                if (!graph.title.trim())
                  set({ ...graph, title: "Untitled pipeline" });
              }}
            />
            <button
              disabled={locked}
              title="Rename pipeline"
              onClick={() => title.current?.select()}
            >
              <Pencil />
            </button>
          </>
        )}
        {workspace ? (
          <>
            {!locked && !active && !rt.loop.session && (
              <button
                className="toggle-blocks"
                title="Block library"
                aria-label="Block library"
                aria-pressed={open}
                onClick={() => show(!open)}
              >
                <PanelLeft />
                Blocks
              </button>
            )}
            {workspace.report && !rt.scan.folder && (
              <SourceBranches
                report={workspace.report}
                graph={graph}
                active={sourceId}
                locked={locked}
                busy={!!rt.busy || saving || !!rt.loop.session}
                select={(id) => {
                  pickSource(id);
                  edit(undefined);
                  void flow.fitView({
                    ...fit,
                    nodes: branchNodes(graph, id),
                    duration: 200,
                  });
                }}
                add={(paths) => {
                  const next = addBranches(graph, starter(), paths);
                  set(next);
                  pickSource(next.nodes[graph.nodes.length]?.id ?? sourceId);
                  edit(undefined);
                  show(false);
                }}
                remove={(id) => {
                  try {
                    set(removeBranch(graph, id));
                    edit(undefined);
                  } catch {
                    alert(
                      "Disconnect shared blocks before removing this branch."
                    );
                  }
                }}
                runAll={() => {
                  edit(undefined);
                  void rt.runPinned();
                }}
              />
            )}
            <AgentActivity project={workspace.id} />
            <span className="status">
              {savedVersion ? "Version " + savedVersion : "New pipeline"}
            </span>
            <button
              className="minor"
              disabled={saving || !!rt.busy || !!rt.loop.session?.running}
              onClick={saveProject}
              title="Saves graph, conditions, FML and packages on this server. Excludes input documents."
            >
              {saving ? "Saving…" : "Save version"}
            </button>
          </>
        ) : (
          <span className="status">
            {saved && <Check size={15} />}
            {sources ? "Session only" : saved ? "Layout saved" : "Not saved"}
          </span>
        )}
        {!workspace && !profiles && (
          <div className="demo-links">
            <a
              href="/editor?profiles&live&compare"
              target="_blank"
              rel="noopener"
              className="minor"
            >
              Observation demo
            </a>
          </div>
        )}
        {workspace ? null : sources ? (
          <Link to="?editor">Editor</Link>
        ) : (
          <a href="/editor?sources" target="_blank" rel="noopener">
            Sources
          </a>
        )}
        {profiles && !locked && (
          <Link
            to={
              params.get("profiles") === "valid"
                ? "?profiles"
                : "?profiles=valid"
            }
          >
            {params.get("profiles") === "valid"
              ? "Test issues"
              : "Valid sample"}
          </Link>
        )}
        {!workspace && analysis && (
          <button
            className="primary"
            disabled={!!rt.busy || building}
            onClick={analyze}
          >
            <Play />
            Analyze directory
          </button>
        )}
        {!workspace && (
          <button
            disabled={locked}
            title="Restore starter pipeline"
            onClick={() => {
              if (confirm("Replace this draft with the starter pipeline?")) {
                rt.reset();
                set(starter());
                edit(undefined);
                void flow.fitView(fit);
              }
            }}
          >
            <RotateCcw />
          </button>
        )}
        {roots.length <= 1 && !locked && !rt.busy && !rt.scan.folder && (
          <Builder
            get={rt.scan.get}
            selected={
              rt.records[
                nodes.find((n) => n.data.kind === "directory")?.id ?? ""
              ]?.name
            }
            ig={rt.records[nodes.find((n) => n.data.kind === "ig")?.id ?? ""]}
            build={(input, ig, profile) => {
              const next = starter();
              set(next);
              edit(undefined);
              show(false);
              rt.reset({
                input,
                ...(ig ? { ig } : {}),
                validate: { profile },
              });
              build(true);
            }}
          />
        )}
        <button
          className="lock-mode"
          title={
            rt.frozen
              ? "Resume editing"
              : "Validate every source branch successfully before freezing."
          }
          disabled={!!rt.busy || building || (!rt.frozen && !rt.canFreeze)}
          onClick={rt.freeze}
        >
          {rt.frozen ? (
            <>
              <PencilLine />
              Unfreeze
            </>
          ) : (
            <>
              <Snowflake />
              Freeze
            </>
          )}
        </button>
        {workspace ? (
          <>
            <button
              popoverTarget="workflow-options"
              title="Pipeline options"
              aria-label="Pipeline options"
            >
              <Ellipsis />
            </button>
            <div popover="auto" id="workflow-options">
              <label>
                Pipeline name{" "}
                <input
                  className="title"
                  aria-label="Pipeline name"
                  readOnly={locked}
                  ref={title}
                  value={graph.title}
                  maxLength={48}
                  onChange={(e) => set({ ...graph, title: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  onBlur={() => {
                    if (!graph.title.trim())
                      set({ ...graph, title: "Untitled pipeline" });
                  }}
                />
              </label>
              {!building && <FrozenControls rt={rt} graph={graph} />}
              <button
                disabled={locked}
                title="Restore starter pipeline"
                onClick={() => {
                  if (
                    confirm("Replace this draft with the starter pipeline?")
                  ) {
                    rt.reset();
                    set(starter());
                    edit(undefined);
                    void flow.fitView(fit);
                  }
                }}
              >
                <RotateCcw /> Restore starter pipeline
              </button>
            </div>
          </>
        ) : (
          !building && <FrozenControls rt={rt} graph={graph} />
        )}
        {!workspace && !rt.scan.folder && !profiles && (
          <CoverageButton
            launch
            file={
              rt.records[
                nodes.find((n) => n.data.kind === "directory")?.id ?? ""
              ]?.name
            }
          />
        )}
        {!workspace && !profiles && !locked && (
          <a
            className="export"
            href={
              "data:application/json;charset=utf-8," + encodeURIComponent(json)
            }
            download="pipeline.json"
          >
            <Download size={16} />
            Export layout
          </a>
        )}
        <button
          className="minor run-pipeline"
          disabled={
            building ||
            !!rt.busy ||
            !!rt.loop.session?.job.freshFile ||
            !nodes.length
          }
          onClick={start}
        >
          <Play />
          {building
            ? "Building…"
            : rt.busy
            ? "Running…"
            : roots.length > 1
            ? "Run source"
            : "Run pipeline"}
        </button>
      </header>
      {workspace && params.has("file") && params.has("finding") && (
        <Review workspace={workspace} rt={rt} />
      )}
      <div className="workspace">
        {open && !locked && !active && !rt.loop.session && (
          <><Palette add={add} close={() => show(false)} /><PanelResize panel="library" /></>
        )}
        <div className={roots.length > 1 ? "stage multi-stage" : "stage"}>
          <main
            className={building ? "building" : ""}
            ref={canvas}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }}
            onDrop={(e) => {
              e.preventDefault();
              const kind = e.dataTransfer.getData(dragKey) as Kind;
              if (kinds.includes(kind)) add(kind, e);
            }}
          >
            <Activity.Provider value={rt}>
              <ReactFlow<Block, Edge>
                nodes={nodes}
                edges={edges.map((e) => ({
                  ...e,
                  markerEnd:
                    e.targetHandle === "context"
                      ? undefined
                      : {
                          type: MarkerType.ArrowClosed,
                          color: "#b5bfd8",
                          width: 10,
                          height: 10,
                        },
                  animated: rt.busy === e.target,
                  className:
                    (e.className ?? "") +
                    (rt.records[e.source]?.output !== undefined
                      ? " traced"
                      : ""),
                }))}
                nodesDraggable={!locked}
                nodesConnectable={!locked && !rt.busy}
                nodeTypes={nodeTypes}
                fitView
                fitViewOptions={fit}
                minZoom={0.15}
                maxZoom={2}
                deleteKeyCode={
                  !foreground || locked || rt.busy
                    ? null
                    : ["Backspace", "Delete"]
                }
                edgesReconnectable={false}
                onNodesChange={(changes) =>
                  set((g) => ({ ...g, nodes: changes.applyTo(g.nodes) }))
                }
                onEdgesChange={(changes) =>
                  set((g) => ({ ...g, edges: changes.applyTo(g.edges) }))
                }
                isValidConnection={(c) =>
                  c.source !== c.target &&
                  (flow.getNode(c.source)?.data.kind === "ig") ===
                    (c.targetHandle === "context")
                }
                onConnect={(c) =>
                  set((g) => ({
                    ...g,
                    edges: addEdge(
                      {
                        ...c,
                        className:
                          c.targetHandle === "context"
                            ? "context-edge"
                            : undefined,
                      },
                      g.edges
                    ),
                  }))
                }
                onNodeClick={(_, n) => {
                  if (building) return;
                  if (!rt.loop.session?.running)
                    setContractOpen(n.data.kind === "contract");
                  selectNode(
                    rt.loop.session?.running ? rt.loop.session.job.id : n.id
                  );
                }}
                onPaneClick={() => {
                  if (!rt.loop.session?.running) edit(undefined);
                }}
                defaultEdgeOptions={{ type: "default", interactionWidth: 24 }}
              >
                <Cursor rt={rt} nodes={nodes} />
                <Background gap={20} size={1.2} color="#444859" />
              </ReactFlow>
            </Activity.Provider>
            {!workspace && !open && !locked && !active && (
              <button className="reopen toolbar" onClick={() => show(true)}>
                <PanelLeft /> Blocks
              </button>
            )}
            {locked && (
              <div className="mode">
                {building ? "Building workflow…" : "❄ Frozen · Agent off"}
              </div>
            )}
            <Zoom />
            {roots.length <= 1 && (
              <div className="legend">
                <i />
                Data
                <i />
                IG context
              </div>
            )}
          </main>
          <Execution rt={rt} go={selectNode} />
        </div>
        {active && <PanelResize panel="inspector" />}
        {active && (
          <Inspector
            key={active.id}
            serverCheck={workspace && active.data.kind==="validate" && <ServerValidation
              workspace={workspace} graph={graph} revision={savedVersion} node={active.id}
              displayedPath={rt.records[active.id]?.inputValidation?.source?.path}
              dirty={unsaved} disabled={saving||!!rt.busy}
              path={rt.ancestors(active.id).find(n=>n.data.kind==="directory")?.data.sourcePath}
              onResult={inputValidation=>rt.patch(active.id,{inputValidation})}/>}
            contractFocus={contractFocus}
            contractOpen={
              loadedContract &&
              contractOpen &&
              !building &&
              (!profiles || demoReady)
            }
            setContractOpen={setContractOpen}
            focusContract={(type) => {
              focusContract(type);
              if (type) setContractOpen(true);
            }}
            node={active}
            nodes={nodes}
            rt={rt}
            go={selectNode}
            rename={(label) => flow.updateNodeData(active.id, { label })}
            remove={() => {
              void flow.deleteElements({ nodes: [active] });
              edit(undefined);
            }}
          />
        )}
      </div>
    </div>
  );
}

function ServerCanvas({workspace:w}:{workspace:OpenProject}) {
  const [result,show]=useState<ValidationSnapshot|undefined>(()=>Object.values(w.settings).find(r=>r.inputValidation)?.inputValidation);
  const nodes=w.graph.nodes.map(n=>n.id===result?.node && result ? {...n,data:{...n.data,live:validationBadge(result).status,validationTone:validationBadge(result).tone}} : n);
  return <div className="studio">
    <header className="project-tools"><strong>FHIR {w.fhirVersion} · Server</strong><AgentActivity project={w.id}/><Link to={"/projects/"+w.id}>Overview</Link></header>
    <div className="workspace">
      <div className="stage"><main>
        <ReactFlow nodes={nodes} edges={w.graph.edges} nodeTypes={nodeTypes} nodesDraggable={false} elementsSelectable={false} nodesConnectable={false} fitView fitViewOptions={fit} minZoom={0.12}>
          <Background color="#38394d" gap={20} />
        </ReactFlow>
      </main></div>
      <div className="server-results">
        <strong>Server validation</strong>
        <p>Configure {w.fhirVersion} pipelines via MCP. Run base validation from Overview.</p>
        <ServerValidation workspace={w} graph={w.graph} revision={w.revision} displayedPath={result?.source?.path} onResult={show}/>
        {result&&<ValidationSummary result={result}/>}
      </div>
    </div>
  </div>
}

function ProjectEditor({ id }: { id: string }) {
  const params = useEditorQuery();
  const [loaded, load] = useState<OpenProject>();
  const [layout, preview] = useState<Pipeline>();
  const [attempt, retry] = useState(0);
  const [error, fail] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      controller.abort();
      fail("Pipeline took too long to open. Check the API connection.");
    }, 30000);
    fail("");
    openProject(id, params, signal, preview)
      .then(w => { if (!signal.aborted) load(w); })
      .catch(e => { if (!signal.aborted) fail(e.message || "Cannot open pipeline."); })
      .finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, params, attempt]);
  if (loaded && loaded.fhirVersion!=="R4") return <ServerCanvas workspace={loaded}/>;
  if (loaded) return <Studio workspace={loaded} />;
  return (
    <div className="studio opening">
      <header className="project-tools">
        <span role={error ? "alert" : "status"}>
          {error || (layout ? "Restoring rules and assessment…" : "Opening pipeline…")}
        </span>
        {error && <button className="minor" onClick={() => retry(n => n + 1)}>Retry</button>}
        <Link to={"/projects/" + id}>Overview</Link>
      </header>
      <div className="workspace" aria-busy={!error}>
        <div className="stage">
          <main inert>
            {layout ? (
              <ReactFlowProvider>
                <ReactFlow nodes={layout.nodes} edges={layout.edges} nodeTypes={nodeTypes}
                  nodesDraggable={false} elementsSelectable={false} nodesConnectable={false}
                  fitView fitViewOptions={fit} minZoom={0.12}>
                  <Background color="#38394d" gap={20} />
                </ReactFlow>
              </ReactFlowProvider>
            ) : (
              <div className="opening-placeholders" aria-hidden="true"><i/><i/><i/></div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
export default function App() {
  const location = useLocation();
  const { live, frame, online } = useBroadcast();
  const { search } = useStudioLocation();
  const query = new URLSearchParams(search);
  const current = editorRoute(search);
  const [last, remember] = useState(current);
  useLayoutEffect(() => {
    if (current) remember(current);
  }, [current]);
  const editor = current ?? last;
  const params = useMemo(() => new URLSearchParams(editor ?? ""), [editor]);
  const id = params.get("project");
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (current || !container.current) return;
    // Back/forward can switch pages while a native modal is in the top layer.
    for (const dialog of container.current.querySelectorAll<HTMLDialogElement>(
      "dialog[open]"
    )) {
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
      dialog.close();
    }
    for (const popup of container.current.querySelectorAll<HTMLElement>(
      ":popover-open"
    ))
      popup.hidePopover();
  }, [current]);
  const project = query.get("project");
  const legacy = location.pathname === "/" && location.search && studioURL(location.search);
  if (legacy && legacy !== "/" + location.search)
    return <Navigate replace to={legacy + location.hash} state={location.state} />;
  return (
    <EditorRoute.Provider value={params}>
      <StudioBar id={project} active={
        project ? (current || live ? "Pipeline" : reportTab(query)) :
        current ? "Editor" : query.has("settings") || query.has("mcp") ? "Settings" : "Projects"
      } />
      <div className="studio-content">
      {editor && (
        <div
          ref={container}
          className="editor-route"
          aria-hidden={!current}
          inert={!current}
        >
          <ReactFlowProvider key={editor}>
            <MatrixFeed.Provider value={{ frame, online }}>
              {id ? <ProjectEditor id={id} /> : <Studio />}
            </MatrixFeed.Provider>
          </ReactFlowProvider>
        </div>
      )}
      <MatrixFeed.Provider value={{ frame, online }}>
        <Outlet key={project} context={live} />
      </MatrixFeed.Provider>
      </div>
    </EditorRoute.Provider>
  );
}
