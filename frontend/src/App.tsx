import { demoJob } from "./demo";
import { Builder, Execution } from "./Workflow";
import { Snowflake, PencilLine } from "lucide-react";
import { CoverageButton } from "./Heatmap";
import { Cursor } from "./Loop";
import { Inspector } from "./inspect";
import { useRuntime } from "./runtime";
import { Activity } from "./blocks";
import { Play } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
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
  ChevronRight,
  Check,
  Download,
  Focus,
  GripVertical,
  Layers,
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

const demo = demoJob(new URLSearchParams(location.search).get("demo"));
const sources = !demo && new URLSearchParams(location.search).has("sources");
const storageKey = "fhir-pipeline:draft:v4";
const fit = { padding: 48, maxZoom: 1.16 };
const dragKey = "application/x-pipeline-block";

function load(): Pipeline {
  if (sources) return { ...starter(), title: "Map from sources" };
  if (demo)
    return {
      ...starter(),
      title: demo.passthrough ? "Missing evidence" : "Repair a mapping",
    };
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
    2,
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
      .includes(query.trim().toLowerCase()),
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
        ),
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

function Studio() {
  const [graph, set] = useState(load);
  const [open, show] = useState(() => window.innerWidth > 800);
  const [saved, save] = useState(false);
  const [editing, edit] = useState<string | undefined>(
    sources ? "input" : undefined,
  );
  const flow = useReactFlow<Block, Edge>();
  const canvas = useRef<HTMLElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const { nodes, edges } = graph;
  const rt = useRuntime(graph, edit);
  useEffect(() => {
    if (!demo) return;
    const name = demo.passthrough ? "invalid-patient.json" : "person.json";
    rt.reset({
      input: { input: demo.input, name, status: name },
      transform: { pass: demo.passthrough, map: demo.code },
    });
    rt.loop.prepare(demo);
    edit(demo.id);
    show(false);
  }, []);
  const [building, build] = useState(false);
  const locked = rt.frozen || building;
  useEffect(() => {
    if (!building) return;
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
      () => void flow.fitView({ ...fit, duration: 170 }),
      70,
    );
    return () => clearTimeout(timer);
  }, [visible, open, flow, !!rt.loop.session, locked]);
  function start() {
    const end =
      nodes.find((n) => n.data.kind === "output") ??
      nodes.find((n) => n.data.kind === "validate") ??
      nodes.at(-1);
    if (end) void rt.run(end);
  }
  useEffect(() => {
    try {
      if (demo || sources) return;
      localStorage.setItem(storageKey, json);
      save(true);
    } catch {
      save(false);
    }
  }, [json]);

  function add(kind: Kind, event?: DragEvent) {
    if (locked) return;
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
            Math.abs(n.position.y - node.position.y) < 130,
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
      <header>
        <div className="brand">
          <span>
            <Layers size={21} />
          </span>
          FHIR Pipeline
        </div>
        <ChevronRight className="separator" size={16} />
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
        <span className="status">
          {saved && <Check size={15} />}
          {sources
            ? "Session only"
            : demo
              ? "Synthetic demo"
              : saved
                ? "Layout saved"
                : "Not saved"}
        </span>
        {demo ? (
          <nav className="demo-links">
            <a href="?sources" target="_blank" rel="noopener">
              Map sources
            </a>
            <a
              href="?demo=repair"
              aria-current={demo.demo === "repair" ? "page" : undefined}
            >
              Repair FML
            </a>
            <a
              href="?demo=input"
              aria-current={demo.demo === "input" ? "page" : undefined}
            >
              Needs input
            </a>
            <a href={location.search}>
              <RotateCcw /> Restart
            </a>
            <a href="/">Exit demo</a>
          </nav>
        ) : (
          <>
            {sources ? (
              <button disabled={!!rt.busy} onClick={() => edit("input")}>
                Sources
              </button>
            ) : (
              <a href="?sources" target="_blank" rel="noopener">
                Map sources
              </a>
            )}
            <a href="?demo=repair" target="_blank" rel="noopener">
              Live demo
            </a>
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
            {!locked && !rt.busy && (
              <Builder
                selected={
                  rt.records[
                    nodes.find((n) => n.data.kind === "directory")?.id ?? ""
                  ]?.name
                }
                ig={
                  rt.records[nodes.find((n) => n.data.kind === "ig")?.id ?? ""]
                }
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
                  : "Run a single pipeline through successful validation first. Locks rules and mapping until reload."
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
            <CoverageButton
              launch
              file={
                rt.records[
                  nodes.find((n) => n.data.kind === "directory")?.id ?? ""
                ]?.name
              }
            />
            <a
              className="export"
              href={
                "data:application/json;charset=utf-8," +
                encodeURIComponent(json)
              }
              download="pipeline.json"
            >
              <Download size={16} />
              Export layout
            </a>
            <button
              className="primary"
              disabled={
                building ||
                !!rt.busy ||
                !!rt.loop.session?.job.freshFile ||
                !nodes.length
              }
              onClick={start}
            >
              <Play />
              {building ? "Building…" : rt.busy ? "Running…" : "Run pipeline"}
            </button>
          </>
        )}
      </header>
      <div className="workspace">
        {open && !locked && !active && !rt.loop.session && (
          <Palette add={add} close={() => show(false)} />
        )}
        <div className="stage">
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
                nodesConnectable={!locked}
                nodeTypes={nodeTypes}
                fitView
                fitViewOptions={fit}
                minZoom={0.15}
                maxZoom={2}
                deleteKeyCode={locked ? null : ["Backspace", "Delete"]}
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
                      g.edges,
                    ),
                  }))
                }
                onNodeClick={(_, n) =>
                  !building &&
                  edit(rt.loop.session?.running ? rt.loop.session.job.id : n.id)
                }
                onPaneClick={() => {
                  if (!rt.loop.session?.running) edit(undefined);
                }}
                defaultEdgeOptions={{ type: "default", interactionWidth: 24 }}
              >
                <Cursor rt={rt} nodes={nodes} />
                <Background gap={20} size={1.2} color="#444859" />
              </ReactFlow>
            </Activity.Provider>
            {!open && !locked && !active && (
              <button className="reopen toolbar" onClick={() => show(true)}>
                <PanelLeft /> Blocks
              </button>
            )}
            {locked && (
              <div className="mode">
                {building
                  ? "Building workflow…"
                  : "❄ Frozen · This tab only · Agent off"}
              </div>
            )}
            <Zoom />
            <div className="legend">
              <i />
              Data
              <i />
              IG context
            </div>
          </main>
          <Execution rt={rt} go={edit} />
        </div>
        {active && (
          <Inspector
            key={active.id}
            node={active}
            nodes={nodes}
            rt={rt}
            go={edit}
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

export default function App() {
  return (
    <ReactFlowProvider>
      <Studio />
    </ReactFlowProvider>
  );
}
