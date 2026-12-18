import { validationBadge } from "./validationStatus";
import { createContext, useContext, memo } from "react";
import "./blockCard.css";
import { completeness, mergeGroups } from "./completeness";
import type { Assessment } from "./assessment";
import type { Runtime, Report } from "./runtime";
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
  ShieldCheck, Shield, ShieldAlert,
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
    icon: Shield,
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
  {
    kind: Kind;
    label: string;
    folded?: boolean;
    live?: string;
    entry?: Position;
    exit?: Position;
    validationTone?: string;
    sourcePath?: string;
  },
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

export function Glyph({ kind, tone }: { kind: Kind; tone?: string }) {
  const Icon = kind !== "validate" ? library[kind].icon :
    tone === "finished" ? ShieldCheck : tone === "rejected" || tone === "attention" ? ShieldAlert : Shield;
  return (
    <span className={"glyph " + kind}>
      <Icon size={21} strokeWidth={1.9} />
    </span>
  );
}

const fmt = (n: number) => n.toLocaleString("en-US");
function count(n: number, noun: string) {
  return fmt(n) + " " + noun + (n === 1 ? "" : "s");
}

function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / 1048576).toFixed(1) + " MiB";
}

// Keep aggregate and single-file scans off React Flow's drag/render path.
const Coverage = memo(function Coverage({
  report,
  file,
  input,
}: {
  report?: Assessment;
  file?: string;
  input: unknown;
}) {
  const files = report?.files.filter(
    (f) => input === undefined || f.path === file,
  );
  const groups = files?.length
    ? mergeGroups(files.flatMap((f) => f.groups))
    : completeness(input);
  const top = groups
    .filter((g) => g.total && g.fields.length)
    .sort((a, b) => b.total - a.total)
    .slice(0, 2);
  if (!top.length) return <>No field statistics</>;
  return (
    <div className="block-coverage">
      {top.map((g) => {
        const mean =
          g.fields.reduce((s, f) => s + f.present, 0) /
          (g.total * g.fields.length);
        const percent =
          mean === 1
            ? "100%"
            : mean > 0.999
            ? ">99.9%"
            : (100 * mean).toFixed(1) + "%";
        return (
          <div
            key={g.type}
            title={
              g.type +
              " · " +
              count(g.total, "record") +
              " · " +
              percent +
              " average field coverage"
            }
          >
            <span>{g.type}</span>
            <div className="block-meter">
              <div style={{ width: 100 * mean + "%" }} />
            </div>
            <span>{percent}</span>
          </div>
        );
      })}
    </div>
  );
});

function blockInfo(
  rt: Runtime,
  id: string,
  kind: Kind,
  draft?: Report,
  failedMap?: boolean,
) {
  const r = rt.records[id];
  const scan = rt.scan.state;
  const pinned = rt.nodes.find((n) => n.id === id)?.data.sourcePath;
  const bound = rt.parent(id)?.data.sourcePath;
  const summary =
    bound && scan
      ? { ...scan, report: rt.reportFor(id) }
      : scan?.id === id
      ? scan
      : undefined;
  const failed = r?.error || failedMap || summary?.error;
  const done = r?.output !== undefined;
  const pending = {
    detail: library[kind].detail,
    status: "Pending",
    tone: "idle",
  };
  if (failed)
    return {
      detail: summary?.error
        ? "Scan interrupted"
        : failedMap
        ? "FML draft failed"
        : "Open for details",
      status: "Failed",
      tone: "rejected",
    };
  switch (kind) {
    case "directory":
    case "input": {
      const report =
        scan && rt.parent(scan.id)?.id === id ? scan.report : undefined;
      if (pinned) {
        const f = scan?.report?.files.find((f) => f.path === pinned);
        return {
          detail: pinned,
          status:
            f && !f.problem
              ? f.kind + " · " + sizeLabel(f.size)
              : "File unavailable",
          tone: f && !f.problem ? "finished" : "rejected",
        };
      }
      const file = report?.files.find((f) => f.path === r?.name);
      if (r?.input !== undefined)
        return {
          detail: r.name || "JSON input",
          status: file ? file.kind + " · " + sizeLabel(file.size) : "Loaded",
          tone: "finished",
        };
      if (report)
        return {
          detail:
            count(report.files.length, "file") +
            " · " +
            sizeLabel(report.files.reduce((s, f) => s + f.size, 0)),
          status: report.files.length ? "Scanned" : "Empty folder",
          tone: report.files.length ? "finished" : "attention",
        };
      return {
        ...pending,
        detail:
          rt.scan.folder && kind === "directory"
            ? rt.scan.folder
            : pending.detail,
      };
    }
    case "summary": {
      if (summary?.running)
        return {
          ...pending,
          detail: fmt(summary.done) + " / " + count(summary.total, "file"),
        };
      const source = rt.records[rt.parent(id)?.id ?? ""];
      const report = summary?.report;
      const selected = source?.input !== undefined;
      const files =
        report?.files.filter((f) => !selected || f.path === source.name) ?? [];
      if (!files.length && !done && !selected)
        return report
          ? { ...pending, status: "No files", tone: "attention" }
          : pending;
      const flagged = files.filter(
        (f) => f.errors || f.warnings || f.problem,
      ).length;
      const review =
        flagged ||
        r?.sourceReport?.issues.length ||
        r?.status === "R4 check unavailable";
      return {
        detail: (
          <Coverage
            report={selected || !done ? report : undefined}
            file={source?.name}
            input={selected ? source.input : r?.output}
          />
        ),
        status:
          !selected && report
            ? count(files.length, "file") + " · " + fmt(flagged) + " flagged"
            : r?.status || (flagged ? "Needs review" : "Field coverage"),
        tone: review ? "attention" : "finished",
      };
    }
    case "contract": {
      const rules = r?.policy?.rules.filter((x) => x.enabled);
      const report = r?.contractReport;
      const checks = r?.profiles;
      const detail = r?.policy
        ? count(r.policy.packages.length, "IG") +
          " · " +
          count(rules?.length ?? 0, "rule")
        : r?.contract
        ? count(
            r.contract.rules.filter((x) => x.enabled).length,
            "resource type",
          )
        : "Select fields & profiles";
      if (report?.violations)
        return {
          detail,
          status: count(report.violations, "violation"),
          tone: "rejected",
        };
      if (checks?.conflicts)
        return {
          detail,
          status: count(checks.conflicts, "conflict"),
          tone: "attention",
        };
      if (checks && !checks.valid)
        return { detail, status: "Review profile checks", tone: "attention" };
      if (report?.warnings)
        return {
          detail,
          status: count(report.warnings, "warning"),
          tone: "attention",
        };
      return {
        detail,
        status: done
          ? "Contract met"
          : r?.contract || r?.policy
          ? "Configured"
          : "Pending",
        tone: done ? "finished" : "idle",
      };
    }
    case "ig":
      if (r?.ig)
        return {
          detail: r.ig.name + " " + r.ig.version,
          status: count(r.ig.profiles.length, "profile") + " loaded",
          tone: "idle",
        };
      break;
    case "mask":
      if (!r?.mask)
        return { ...pending, detail: "Pass-through", status: "Off" };
      return {
        detail: count(Object.keys(r.mask.rules).length, "field rule"),
        status: r.maskReport?.invalidDates
          ? count(r.maskReport.invalidDates, "invalid date")
          : r.status || "Configured",
        tone: r.maskReport?.invalidDates
          ? "attention"
          : done
          ? "finished"
          : "idle",
      };
    case "validate": {
      const report = draft ?? r?.report;
      const contract = rt.ancestors(id).find(n => n.data.kind === "contract");
      const policy = contract && rt.records[contract.id]?.policy;
      const active = policy?.rules.some(rule => rule.enabled);
      const unusedIG = !active && !r?.profile && !!(rt.context(id)?.ig || policy?.packages.length);
      if (!report && r?.inputValidation) return validationBadge(r.inputValidation);
      if (!draft && report && r?.profiles) {
        const checks = r.profiles;
        const errors = checks.issues.reduce((n,i) => n + (i.severity === "error" ? i.count : 0),0);
        const failed = !report.valid || !checks.valid || errors > 0;
        return {
          detail: "Output · R4 " + checks.baseFailed + "/" + checks.checked + " failed",
          status: failed ? (errors ? errors + " errors · Details" : "Failed · Details") : checks.assignments ? checks.assignments + " IG checks" : "IG not checked",
          tone: failed ? "rejected" : !checks.assignments || checks.unmatched || report.issues.length ? "attention" : "finished"
        };
      }
      if (report) {
        const errors = report.issues.filter(
          (i) => i.severity === "error",
        ).length;
        const warnings = report.issues.length - errors;
        return {
          detail:
            fmt(report.checked) +
            " checked" +
            (!draft && r?.profiles
              ? " · " + fmt(r.profiles.assignments) + " IG checks"
              : ""),
          status:
            (draft ? "Draft · " : "") +
            (errors
              ? count(errors, "error")
              : unusedIG
              ? "R4 only · IG not applied"
              : warnings
              ? count(warnings, "warning")
              : "Passed"),
          tone: !report.valid || errors
            ? "rejected"
            : warnings || unusedIG
            ? "attention"
            : "finished",
        };
      }
      return {
        ...pending,
        status: "Not run",
        detail: r?.profile || active ? "R4 + profiles" : unusedIG ? "R4 only · IG not applied" : "R4 validation",
      };
    }
    case "transform": {
      const map = r?.effective?.map ?? r?.map;
      if (r?.effective?.pass ?? r?.pass)
        return {
          ...pending,
          detail: "Pass-through",
          status: done ? "Unchanged" : "Off",
          tone: done ? "finished" : "idle",
        };
      if (map?.trim())
        return {
          detail: count(map.trim().split("\n").length, "FML line"),
          status: done ? "Mapped" : "Configured",
          tone: done ? "finished" : "idle",
        };
      break;
    }
    case "server":
      if (r?.status)
        return {
          detail:
            typeof r.response === "number"
              ? "HTTP " + r.response
              : "Manual delivery",
          status: r.status,
          tone: r.response ? "finished" : "idle",
        };
      break;
    case "output":
      if (r?.status === "Validation failed")
        return {
          detail: "Validation failed",
          status: "Blocked",
          tone: "rejected",
        };
      break;
  }
  return {
    ...pending,
    status: r?.status ?? pending.status,
    tone: done ? "finished" : "idle",
  };
}

function BlockCard({ data, id }: NodeProps<Block>) {
  const rt = useContext(Activity);
  const { kind, label, folded } = data;
  const session = rt?.loop.session;
  const attempt = session?.attempts.at(-1);
  const preview = session?.job.validation === id ? attempt?.report : undefined;
  const failedMap = !!(session?.job.id === id && attempt?.failure);
  const running = rt?.busy === id;
  const info =
    rt && data.live === undefined
      ? blockInfo(rt, id, kind, preview, failedMap)
      : null;
  const tone = running ? "executing" : info?.tone ?? data.validationTone;
  const status = running
    ? (session?.running && session.steps.at(-1)?.title) || "Running…"
    : info?.status;
  const reverse =
    folded && ["transform", "validate", "output", "server"].includes(kind);
  const processor =
    kind === "contract" || kind === "transform" || kind === "validate";
  return (
    <div
      data-verdict={kind === "validate" ? tone : undefined}
      className={"card " + kind + (info ? " block-card " + tone : "")}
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
          position={data.entry ?? (reverse
              ? kind === "transform"
                ? Position.Top
                : Position.Right
              : kind === "server"
              ? Position.Top
              : Position.Left)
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
      {info ? (
        <>
          <div className="block-heading">
            <Glyph kind={kind} tone={tone} />
            <strong title={label}>{label}</strong>
          </div>
          <div
            className="block-detail"
            title={typeof info.detail === "string" ? info.detail : undefined}
          >
            {info.detail}
          </div>
          <div className="block-result" title={status}>
            <span>{status}</span>
            {rt?.frozen && <small>Frozen</small>}
          </div>
        </>
      ) : (
        <>
          <Glyph kind={kind} tone={tone} />
          <strong title={label}>{label}</strong>
          <span>{data.live ?? library[kind].detail}</span>
        </>
      )}
      {kind !== "server" && (
        <Handle
          type="source"
          id={folded && kind === "ig" ? "down" : undefined}
          position={data.exit ?? (reverse
              ? Position.Left
              : kind === "ig" ||
                kind === "output" ||
                (folded && kind === "mask")
              ? Position.Bottom
              : Position.Right)
          }
          className={kind === "ig" ? "ig-port" : ""}
          title={kind === "ig" ? "IG package" : "Data output"}
        />
      )}
    </div>
  );
}

export const nodeTypes = { block: BlockCard };
