import type { Block, Pipeline } from "./blocks";
import type { Assessment } from "./assessment";

export function sourcesOf(graph: Pipeline) {
  return graph.nodes.filter(
    (n) => n.data.kind === "input" || n.data.kind === "directory"
  );
}

export function sourceForFile(graph: Pipeline, path: string) {
  const sources = sourcesOf(graph).filter((n) => n.data.kind === "directory");
  const pinned = sources.filter((n) => n.data.sourcePath === path);
  const matches = pinned.length
    ? pinned
    : sources.filter((n) => !n.data.sourcePath);
  return matches.length === 1 ? matches[0] : undefined;
}

// Follow only data edges. A shared context package never merges two inputs.
export function branchNodes(graph: Pipeline, sourceId: string) {
  const ids = new Set([sourceId]);
  const children = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.targetHandle === "context") continue;
    const next = children.get(edge.source) ?? [];
    next.push(edge.target);
    children.set(edge.source, next);
  }
  ids.forEach((id) => children.get(id)?.forEach((child) => ids.add(child)));
  return graph.nodes.filter((n) => ids.has(n.id));
}

export function branchTarget(nodes: Block[]) {
  return (
    nodes.find((n) => n.data.kind === "output") ??
    nodes.find((n) => n.data.kind === "validate") ??
    nodes.filter((n) => !["server", "ig"].includes(n.data.kind)).at(-1)
  );
}

export function scopedReport(report: Assessment | undefined, path?: string) {
  return path && report
    ? { ...report, files: report.files.filter((f) => f.path === path) }
    : report;
}

export function addBranches(
  graph: Pipeline,
  template: Pipeline,
  paths: string[]
) {
  const used = new Set(graph.nodes.map((n) => n.data.sourcePath));
  const nodes = graph.nodes.slice(),
    edges = graph.edges.slice();
  let y = Math.max(-184, ...nodes.map((n) => n.position.y)) + 184;
  const order = [
    "directory",
    "summary",
    "contract",
    "mask",
    "transform",
    "validate",
    "output",
  ];
  const columns = order.map(
    (kind) => template.nodes.find((n) => n.data.kind === kind)!
  );
  let index = 0;
  for (const sourcePath of paths) {
    if (!sourcePath || used.has(sourcePath)) continue;
    used.add(sourcePath);
    let prefix: string;
    do {
      prefix = "lane" + ++index + "-";
    } while (
      nodes.some((n) => n.id.startsWith(prefix)) ||
      edges.some((e) => e.id.startsWith(prefix))
    );
    columns.forEach((n, i) => {
      const id = prefix + n.id;
      nodes.push({
        ...n,
        id,
        position: { x: i * 222, y },
        data: {
          ...n.data,
          folded: false,
          ...(!i ? { sourcePath, label: "Source" } : {}),
        },
      });
      if (i)
        edges.push({
          id: prefix + "e" + i,
          source: prefix + columns[i - 1].id,
          target: id,
        });
    });
    y += 160;
  }
  return { ...graph, nodes, edges };
}

export function removeBranch(graph: Pipeline, sourceId: string) {
  const branch = branchNodes(graph, sourceId);
  const ids = new Set(branch.map((n) => n.id));
  if (
    !branch.some((n) => n.id === sourceId && n.data.sourcePath) ||
    graph.edges.some(
      (e) =>
        e.targetHandle !== "context" && ids.has(e.target) && !ids.has(e.source)
    )
  ) {
    throw Error("Disconnect shared data blocks first.");
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => !ids.has(n.id)),
    edges: graph.edges.filter((e) => !ids.has(e.source) && !ids.has(e.target)),
  };
}
