import { sourceForFile } from "./branches";
import { parse } from "./localSources";
import { request } from "./inventory";
import { starter, kinds, type Pipeline } from "./blocks";
import { readFrozen } from "./frozen";
import type { Assessment } from "./assessment";
import type { RecordState } from "./runtime";

export async function openProject(id: string, q: URLSearchParams) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error("Invalid project ID");
  const path = "projects/" + id;
  const version = q.has("version")
    ? "?revision=" + Number(q.get("version"))
    : "";
  const [index, stored, history] = await Promise.all([
    request("projects"),
    request(path + "/workflow" + version),
    request(path + "/runs"),
  ]);
  const project = index.projects.find((p: { id: string }) => p.id === id);
  if (!project) throw Error("Unknown project");
  const run = history.runs.find(
    (r: { id: number; status: string }) =>
      r.status === "complete" &&
      (!q.has("run") || r.id === Number(q.get("run")))
  );
  const snapshot = run ? await request(path + "/runs/" + run.id) : null;
  const report: Assessment | undefined = snapshot?.report
    ? { ...snapshot.report, time: run.ended }
    : undefined;
  const graph: Pipeline = stored?.graph ?? starter();
  const wantsContract = q.has("contractType");
  if (!stored) {
    graph.title = project.name;
    if (!q.has("file") && !wantsContract) {
      graph.nodes = graph.nodes.slice(0, 2);
      graph.edges = graph.edges.slice(0, 1);
    }
  }
  if (
    !graph.nodes.every(
      (n) =>
        n.type === "block" &&
        kinds.includes(n.data.kind) &&
        typeof n.data.label === "string"
    ) ||
    typeof graph.title !== "string"
  )
    throw Error("Invalid graph");
  const settings: Record<string, RecordState> = stored
    ? await readFrozen(graph, stored.settings)
    : {};
  const files = report?.files ?? [];
  async function read(index: number) {
    const file = files[index];
    if (!file || file.problem || !project.available || !run)
      throw Error("Source unavailable. Run analysis from the project first.");
    const response = await fetch(
      "/api/" + path + "/runs/" + run.id + "/files/" + index,
      { cache: "no-store" }
    );
    if (!response.ok)
      throw Error(
        "Source changed or unavailable. Analyze again before mapping."
      );
    return parse(
      new File([await response.arrayBuffer()], file.path),
      file.path
    );
  }
  async function get(route: string) {
    if (route === "sources" || route === "sources/summary")
      return {
        configured: !!run && project.available,
        directory: report?.directory ?? project.name,
        files: files
          .filter((f) => route === "sources/summary" || !f.problem)
          .map((f) => ({ path: f.path, size: f.size, error: f.problem })),
      };
    if (route.startsWith("sources/file?")) {
      const name = new URLSearchParams(route.split("?")[1]).get("path");
      return read(files.findIndex((f) => f.path === name));
    }
    throw Error("Unknown project source");
  }
  if (q.has("file") || wantsContract) {
    if (
      stored &&
      !stored.frozen &&
      graph.nodes.length === 2 &&
      graph.nodes[0].id === "input" &&
      graph.nodes[1].id === "summary" &&
      graph.edges.length === 1
    ) {
      const full = starter();
      graph.nodes.push(...full.nodes.slice(2));
      graph.edges.push(...full.edges.slice(1));
    }
  }
  let selectedSource: string | undefined;
  if (q.has("file")) {
    const index = Number(q.get("file"));
    const input = await read(index);
    const file = files[index];
    const node = sourceForFile(graph, file.path);
    if (!node)
      throw Error("Select a file with exactly one matching source branch.");
    selectedSource = node.id;
    settings[node.id] = {
      ...settings[node.id],
      input,
      name: file.path,
      status: file.path,
    };
  }
  return {
    id,
    selectedSource,
    name: project.name as string,
    get,
    graph,
    settings,
    report,
    frozen: !!stored?.frozen,
    revision: Number(stored?.revision ?? 0),
    head: Number(stored?.head ?? 0),
  };
}
export type OpenProject = Awaited<ReturnType<typeof openProject>>;
