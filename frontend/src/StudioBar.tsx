import { useEffect, useState } from "react";
import { request } from "./inventory";
import { Link, useStudioQuery } from "./navigation";
import { projectLink, projectTabs as tabs } from "./routes";
import { useEditorQuery } from "./EditorRoute";
import {
  FolderOpen,
  Layers,
  Settings2,
  Workflow,
  ChevronRight,
} from "lucide-react";
import "./studioBar.css";

export function StudioBar({
  id,
  active,
}: {
  id: string | null;
  active: (typeof tabs)[number] | "Projects" | "Editor" | "Settings";
}) {
  const [info, setInfo] = useState<{id: string; name: string}>();
  useEffect(() => {
    if (!id) return;
    let current = true;
    request("projects").then(({projects}) => {
      if (current) setInfo(projects.find((p: {id:string}) => p.id === id));
    }).catch(() => {});
    return () => { current = false; };
  }, [id]);
  const project = id ? {id, name: info?.id === id ? info.name : "Project"} : null;
  const query = useStudioQuery();
  const editor = useEditorQuery();
  const current = (name: string) => (active === name ? "page" : undefined);
  return (
    <div className="studio-bar">
      <Link className="sb-home" to="/" aria-label="Pipeline Studio">
        <span>
          <Layers />
        </span>
        <strong>Pipeline Studio</strong>
      </Link>
      <Link
        className="sb-projects"
        to="/"
        aria-label="Projects"
        aria-current={current("Projects")}
      >
        <FolderOpen />
        <span>Projects</span>
      </Link>
      {project ? (
        <>
          <ChevronRight className="sb-arrow" />
          <b title={project.name}>{project.name}</b>
          <div role="navigation" aria-label="Project" className="sb-tabs">
            {tabs.map((t) => (
              <Link
                key={t}
                replace={t === active}
                to={projectLink(project.id, t, query, editor)}
                aria-current={current(t)}
              >
                {t === "Pipeline" && <Workflow />}
                {t}
              </Link>
            ))}
          </div>
        </>
      ) : (
        <Link to="?editor" aria-current={current("Editor")}>
          <Workflow />
          Editor
        </Link>
      )}
      <Link
        className="sb-settings"
        to="?settings"
        aria-label="Settings"
        aria-current={current("Settings")}
      >
        <Settings2 />
        <span>Settings</span>
      </Link>
    </div>
  );
}
