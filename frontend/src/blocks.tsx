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
  ListChecks,
  VenetianMask,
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
  contract: {
    title: "Data contract",
    group: "Processing",
    icon: ListChecks,
    detail: "Coverage & rules",
  },
  mask: {
    title: "Mask fields",
    group: "Processing",
    icon: VenetianMask,
    detail: "Optional · off",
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
export type Block = Node<
  { kind: Kind; label: string; folded?: boolean; live?:string },
  "block"
>;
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
  const chain = [
    "input",
    "summary",
    "contract",
    "mask",
    "transform",
    "validate",
    "output",
    "server",
  ];
  return {
    title: "Directory mapping",
    nodes: [
      block("directory", 0, 0, "input"),
      block("summary", 266, 0, "summary"),
      block("contract", 532, 0, "contract"),
      block("mask", 798, 0, "mask"),
      block("transform", 798, 390, "transform"),
      block("validate", 532, 390, "validate"),
      block("output", 266, 390, "output"),
      block("ig", 532, 195, "ig"),
      block("server", 0, 390, "server"),
    ].map((n) => ({ ...n, data: { ...n.data, folded: true } })),
    edges: [
      ...chain.slice(0, -1).map((source, i) => ({
        id: "e" + i,
        source,
        target: chain[i + 1],
      })),
      ...["contract", "transform", "validate"].map((target) => ({
        id: "ig-" + target,
        source: "ig",
        sourceHandle: target === "contract" ? "up" : "down",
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
  const scan = rt?.scan.state;
  const summary = scan?.id === id ? scan : undefined;
  const flagged = summary?.files.filter(
    (f) => f.problem || f.errors || f.warnings,
  ).length;
  const scanStatus = summary
    ? summary.running
      ? summary.done + " / " + summary.total + " files"
      : summary.error
        ? "Scan failed"
        : summary.done + " files · " + flagged + " flagged"
    : data.kind === "directory" && rt?.scan.folder
      ? rt.scan.folder
      : undefined;

  const step = rt?.loop.session?.running
    ? rt.loop.session.steps.at(-1)
    : undefined;
  const session = rt?.loop.session;
  const attempt = session?.attempts.at(-1);
  const preview = session?.job.validation === id ? attempt?.report : undefined;
  const failedMap = session?.job.id === id && attempt?.failure;
  const bad =
    r?.status === "Validation failed" ||
    summary?.error ||
    flagged ||
    failedMap ||
    (preview
      ? !preview.valid
      : r?.contractReport?.violations ||
        r?.error ||
        r?.report?.valid === false);
  const { kind, label, folded } = data;
  const reverse =
    folded && ["transform", "validate", "output", "server"].includes(kind);
  const processor =
    kind === "contract" || kind === "transform" || kind === "validate";
  return (
    <div
      className={
        "card " +
        kind +
        (running
          ? " executing"
          : bad
            ? " rejected"
            : summary?.report || preview?.valid || r?.output !== undefined
              ? " finished"
              : "")
      }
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
          position={
            reverse
              ? kind === "transform"
                ? Position.Top
                : Position.Right
              : kind === "server"
                ? Position.Top
                : Position.Left
          }
          title="Data input"
        />
      )}
      {processor && (
        <Handle
          type="target"
          position={
            folded && kind === "contract" ? Position.Bottom : Position.Top
          }
          style={folded && kind === "transform" ? { left: "16%" } : undefined}
          id="context"
          className="ig-port"
          title="IG package"
        />
      )}
      {folded && kind === "ig" && (
        <Handle
          id="up"
          type="source"
          position={Position.Top}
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
        {data.live ?? scanStatus ??
          (running
            ? step?.title || "Running…"
            : preview
              ? preview.valid
                ? "Draft passed"
                : "Draft failed · " + preview.issues.length
              : failedMap || r?.error
                ? "Needs review"
                : r?.status || library[kind].detail)}
      </span>
      {kind !== "server" && (
        <Handle
          type="source"
          id={folded && kind === "ig" ? "down" : undefined}
          position={
            reverse
              ? Position.Left
              : kind === "ig" ||
                  kind === "output" ||
                  (folded && kind === "mask")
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
