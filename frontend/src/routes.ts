export const projectTabs = [
  "Overview",
  "Pipeline",
  "Files",
  "Runs",
  "Versions",
] as const;
export type ProjectTab = (typeof projectTabs)[number];

export function reportTab(query: URLSearchParams) {
  return (
    projectTabs.find(
      (t) => t !== "Pipeline" && t.toLowerCase() === query.get("tab")
    ) ?? "Overview"
  );
}
export function isSourceView(q: URLSearchParams) {
  return ["profiles", "sources", "analyze", "demo"].some((key) => q.has(key));
}

// Match old bookmarked and MCP-generated URLs regardless of parameter order.
export function editorRoute(search: string) {
  const q = new URLSearchParams(search);
  if (
    q.has("watch") ||
    q.has("settings") ||
    q.has("mcp") ||
    !(isSourceView(q) || q.has("editor") || q.has("coverage"))
  )
    return null;
  q.delete("tab");
  q.sort();
  return "?" + q;
}

export function projectLink(
  id: string,
  tab: ProjectTab,
  query: URLSearchParams,
  editor?: URLSearchParams
) {
  const params = new URLSearchParams({ project: id });
  const run = query.get("run");
  if (run && /^\d+$/.test(run)) params.set("run", run);
  if (tab === "Pipeline") {
    if (
      editor?.get("project") === id &&
      editor.get("run") === params.get("run")
    )
      return "?" + editor;
    params.set("editor", "");
  } else if (tab !== "Overview") params.set("tab", tab.toLowerCase());
  return "?" + params;
}

// No file index means the contract is based on aggregate counts from this run.
export function contractLink(
  project: string,
  run: number,
  type: string,
  file?: number
) {
  const query = new URLSearchParams({
    project,
    run: String(run),
    editor: "",
    contractType: type,
  });
  if (file !== undefined) query.set("file", String(file));
  return "?" + query;
}

export function activityLink(project: string, query: URLSearchParams) {
  const target = new URLSearchParams({ project, watch: "" });
  const run = query.get("run");
  if (run && /^\d+$/.test(run)) target.set("run", run);
  return "?" + target;
}

// Convert saved links (including URLs returned by older MCP servers) at the router boundary.
export function studioURL(target: string) {
  if (!target.startsWith("?")) return target;
  const q = new URLSearchParams(target);
  const id = q.get("project");
  let path = "/";
  if (q.has("settings") || q.has("mcp")) {
    path = q.has("settings") ? "/settings" : "/settings/mcp";
    q.delete("settings");
    q.delete("mcp");
  } else if (id && /^[\w-]+$/.test(id)) {
    path = "/projects/" + id;
    if (q.has("watch")) path += "/pipeline/activity";
    else if (q.has("editor")) path += "/pipeline";
    else if (reportTab(q) !== "Overview") path += "/" + reportTab(q).toLowerCase();
    for (const key of ["project","editor","watch","tab"]) q.delete(key);
  } else if (q.has("editor") || isSourceView(q) || q.has("coverage")) {
    path = "/editor";
    q.delete("editor");
  }
  return path + (q.size ? "?" + q : "");
}

export function studioSearch({pathname, search}: {pathname: string; search: string}) {
  const [, root, id, tab, sub] = pathname.split("/");
  if (!root) return search;
  const q = new URLSearchParams(search);
  for (const key of ["project","editor","watch","tab","settings","mcp"]) q.delete(key);
  if (root === "projects" && id) {
    q.set("project", id);
    if (tab === "pipeline") q.set(sub === "activity" ? "watch" : "editor", "");
    else if (tab) q.set("tab", tab);
  } else if (root === "editor") q.set("editor", "");
  else if (root === "settings") q.set(id === "mcp" ? "mcp" : "settings", "");
  return "?" + q;
}
