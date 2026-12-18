import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  MiniMap,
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

const storageKey = "fhir-pipeline:draft:v1";
const fit = { padding: 48, maxZoom: 1.16 };
const dragKey = "application/x-pipeline-block";

function load(): Pipeline {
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
  const [editing, edit] = useState<string>();
  const flow = useReactFlow<Block, Edge>();
  const canvas = useRef<HTMLElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const { nodes, edges } = graph;
  const active = nodes.find((n) => n.id === editing);
  const json = snapshot(graph);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, json);
      save(true);
    } catch {
      save(false);
    }
  }, [json]);

  function add(kind: Kind, event?: DragEvent) {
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
        <button title="Rename pipeline" onClick={() => title.current?.select()}>
          <Pencil />
        </button>
        <span className="status">
          {saved && <Check size={15} />}
          {saved ? "Saved locally" : "Not saved"}
        </span>
        <button
          title="Restore starter pipeline"
          onClick={() => {
            if (confirm("Replace this draft with the starter pipeline?")) {
              set(starter());
              edit(undefined);
              void flow.fitView(fit);
            }
          }}
        >
          <RotateCcw />
        </button>
        <a
          className="export"
          href={
            "data:application/json;charset=utf-8," + encodeURIComponent(json)
          }
          download="pipeline.json"
        >
          <Download size={16} />
          Export JSON
        </a>
      </header>
      <div className="workspace">
        {open && <Palette add={add} close={() => show(false)} />}
        <main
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
          <ReactFlow<Block, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={fit}
            minZoom={0.15}
            maxZoom={2}
            deleteKeyCode={["Backspace", "Delete"]}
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
                      c.targetHandle === "context" ? "context-edge" : undefined,
                  },
                  g.edges,
                ),
              }))
            }
            onNodeDoubleClick={(_, n) => edit(n.id)}
            onPaneClick={() => edit(undefined)}
            defaultEdgeOptions={{ type: "default", interactionWidth: 24 }}
          >
            <Background gap={20} size={1.2} color="#cdd1df" />
            <MiniMap
              pannable
              zoomable
              nodeColor="#aaa3e6"
              maskColor="rgba(236,237,245,.65)"
            />
          </ReactFlow>
          {!open && (
            <button className="reopen toolbar" onClick={() => show(true)}>
              <PanelLeft /> Blocks
            </button>
          )}
          <Zoom />
          <div className="legend">
            <i />
            Data
            <i />
            IG context
          </div>
          {active && (
            <div className="editor toolbar">
              <Glyph kind={active.data.kind} />
              <input
                aria-label="Block name"
                autoFocus
                value={active.data.label}
                maxLength={48}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "Escape") edit(undefined);
                }}
                onChange={(e) =>
                  flow.updateNodeData(active.id, { label: e.target.value })
                }
              />
              <button
                title="Delete block"
                onClick={() => {
                  void flow.deleteElements({ nodes: [active] });
                  edit(undefined);
                }}
              >
                <Trash2 />
              </button>
              <button title="Close" onClick={() => edit(undefined)}>
                <X />
              </button>
            </div>
          )}
        </main>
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
