import { createContext, useContext } from "react";
import type { Runtime } from "./runtime";
export const Activity = createContext<Runtime | null>(null);
import {
  Handle,
  Position,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  FolderOpen,
  Sparkles,
  Server,
  FileJson,
  Package,
  Braces,
  ShieldCheck,
  FileOutput,
} from "lucide-react";

export const library = {
  input: {
    title: "JSON Input",
    group: "Input",
    icon: FileJson,
    detail: "Source data",
  },
  directory: {
    title: "Directory",
    group: "Input",
    icon: FolderOpen,
    detail: "Server files",
  },
  summary: {
    title: "Analyze source",
    group: "Processing",
    icon: Sparkles,
    detail: "Inventory & review",
  },
  ig: {
    title: "IG Package",
    group: "Context",
    icon: Package,
    detail: "FHIR profiles",
  },
  transform: {
    title: "FML Transform",
    group: "Processing",
    icon: Braces,
    detail: "StructureMap",
  },
  validate: {
    title: "Validate",
    group: "Processing",
    icon: ShieldCheck,
    detail: "Profile check",
  },
  server: {
    title: "FHIR Server",
    group: "Output",
    icon: Server,
    detail: "Manual delivery",
  },
  output: {
    title: "JSON Output",
    group: "Output",
    icon: FileOutput,
    detail: "Target data",
  },
};

export type Kind = keyof typeof library;
export const kinds = Object.keys(library) as Kind[];
export type Block = Node<{ kind: Kind; label: string }, "block">;
export type Pipeline = { title: string; nodes: Block[]; edges: Edge[] };

export function block(kind: Kind, x: number, y: number, id: string): Block {
  return {
    id,
    type: "block",
    position: { x, y },
    data: { kind, label: library[kind].title },
  };
}

export function starter(): Pipeline {
  return {
    title: "Directory mapping",
    nodes: [
      block("directory", 0, 205, "input"),
      block("summary", 238, 205, "summary"),
      block("transform", 476, 205, "transform"),
      block("validate", 714, 205, "validate"),
      block("output", 952, 205, "output"),
      block("ig", 595, 0, "ig"),
      block("server", 952, 400, "server"),
    ],
    edges: [
      ...["input", "summary", "transform", "validate", "output"].map(
        (source, i) => ({
          id: "e" + i,
          source,
          target: ["summary", "transform", "validate", "output", "server"][i],
        }),
      ),
      ...["transform", "validate"].map((target) => ({
        id: "ig-" + target,
        source: "ig",
        target,
        targetHandle: "context",
        className: "context-edge",
      })),
    ],
  };
}

export function Glyph({ kind }: { kind: Kind }) {
  const Icon = library[kind].icon;
  return (
    <span className={"glyph " + kind}>
      <Icon size={21} strokeWidth={1.9} />
    </span>
  );
}

function BlockCard({ data, id }: NodeProps<Block>) {
  const rt = useContext(Activity);
  const r = rt?.records[id];
  const running = rt?.busy === id;
  const step = rt?.loop.session?.running
    ? rt.loop.session.steps.at(-1)
    : undefined;
  const bad = r?.error || r?.report?.valid === false;
  const { kind, label } = data;
  const processor = kind === "transform" || kind === "validate";
  return (
    <div
      className={"card " + kind}
      onDragOver={(e) => {
        if (kind === "input" && e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(e) => {
        if (kind === "input" && e.dataTransfer.files[0]) {
          e.preventDefault();
          e.stopPropagation();
          void rt?.dropFile(id, e.dataTransfer.files[0]);
        }
      }}
    >
      {!["input", "directory", "ig"].includes(kind) && (
        <Handle
          type="target"
          position={kind === "server" ? Position.Top : Position.Left}
          title="Data input"
        />
      )}
      {processor && (
        <Handle
          type="target"
          position={Position.Top}
          id="context"
          className="ig-port"
          title="IG package"
        />
      )}
      <Glyph kind={kind} />
      <strong title={label}>{label}</strong>
      <span
        className={
          running ? "running" : bad ? "failed" : r?.status ? "done" : ""
        }
      >
        {running
          ? step?.title || "Running…"
          : r?.error
            ? "Needs review"
            : r?.status || library[kind].detail}
      </span>
      {kind !== "server" && (
        <Handle
          type="source"
          position={
            kind === "ig" || kind === "output"
              ? Position.Bottom
              : Position.Right
          }
          className={kind === "ig" ? "ig-port" : ""}
          title={kind === "ig" ? "IG package" : "Data output"}
        />
      )}
    </div>
  );
}

export const nodeTypes = { block: BlockCard };
