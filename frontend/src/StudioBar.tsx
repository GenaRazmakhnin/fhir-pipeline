import {
  FolderOpen,
  Layers,
  Settings2,
  Workflow,
  ChevronRight,
} from "lucide-react";
import "./studioBar.css";

const tabs = ["Overview", "Pipeline", "Files", "Runs", "Versions"] as const;
const query = new URLSearchParams(location.search);
export const reportTab =
  tabs.find((t) => t !== "Pipeline" && t.toLowerCase() === query.get("tab")) ??
  "Overview";

export function projectLink(id: string, tab: (typeof tabs)[number]) {
  const params = new URLSearchParams({ project: id });
  const run = query.get("run");
  if (run && /^\d+$/.test(run)) params.set("run", run);
  if (tab === "Pipeline") params.set("editor", "");
  else if (tab !== "Overview") params.set("tab", tab.toLowerCase());
  return "?" + params;
}

export function StudioBar({
  project,
  active,
}: {
  project?: { id: string; name: string };
  active: (typeof tabs)[number] | "Projects" | "Editor" | "Settings";
}) {
  const current = (name: string) => (active === name ? "page" : undefined);
  return (
    <div className="studio-bar">
      <a className="sb-home" href="/" aria-label="Pipeline Studio">
        <span>
          <Layers />
        </span>
        <strong>Pipeline Studio</strong>
      </a>
      <a
        className="sb-projects"
        href="/"
        aria-label="Projects"
        aria-current={current("Projects")}
      >
        <FolderOpen />
        <span>Projects</span>
      </a>
      {project ? (
        <>
          <ChevronRight className="sb-arrow" />
          <b title={project.name}>{project.name}</b>
          <div role="navigation" aria-label="Project" className="sb-tabs">
            {tabs.map((t) => (
              <a
                key={t}
                onClick={
                  t === active ? (event) => event.preventDefault() : undefined
                }
                href={projectLink(project.id, t)}
                aria-current={current(t)}
              >
                {t === "Pipeline" && <Workflow />}
                {t}
              </a>
            ))}
          </div>
        </>
      ) : (
        <a href="?editor" aria-current={current("Editor")}>
          <Workflow />
          Editor
        </a>
      )}
      <a
        className="sb-settings"
        href="?settings"
        aria-label="Settings"
        aria-current={current("Settings")}
      >
        <Settings2 />
        <span>Settings</span>
      </a>
    </div>
  );
}
