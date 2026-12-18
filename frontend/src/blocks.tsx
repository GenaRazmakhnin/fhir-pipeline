import {
  Handle,
  Position,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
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
    title: "Patient mapping",
    nodes: [
      block("input", 0, 220, "input"),
      block("transform", 268, 220, "transform"),
      block("validate", 536, 220, "validate"),
      block("output", 804, 220, "output"),
      block("ig", 402, 0, "ig"),
    ],
    edges: [
      { id: "e1", source: "input", target: "transform" },
      { id: "e2", source: "transform", target: "validate" },
      { id: "e3", source: "validate", target: "output" },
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

function BlockCard({ data }: NodeProps<Block>) {
  const { kind, label } = data;
  const processor = kind === "transform" || kind === "validate";
  return (
    <div className={"card " + kind}>
      {(processor || kind === "output") && (
        <Handle type="target" position={Position.Left} title="Data input" />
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
      <span>{library[kind].detail}</span>
      {kind !== "output" && (
        <Handle
          type="source"
          position={kind === "ig" ? Position.Bottom : Position.Right}
          className={kind === "ig" ? "ig-port" : ""}
          title={kind === "ig" ? "IG package" : "Data output"}
        />
      )}
    </div>
  );
}

export const nodeTypes = { block: BlockCard };
