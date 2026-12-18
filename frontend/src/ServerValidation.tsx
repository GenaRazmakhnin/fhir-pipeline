import { useRef, useState } from "react";
import type { OpenProject } from "./projectEditor";
import type { ValidationSnapshot } from "./validationStatus";
import { request } from "./inventory";
import { branchNodes, sourceForFile } from "./branches";
import type { Pipeline } from "./blocks";
export function ServerValidation({
  workspace,
  graph,
  revision,
  node,
  path,
  dirty,
  disabled,
  displayedPath,
  onResult,
}: {
  workspace: OpenProject;
  graph: Pipeline;
  revision: number;
  node?: string;
  path?: string;
  dirty?: () => boolean;
  disabled?: boolean;
  displayedPath?:string;
  onResult: (result: ValidationSnapshot) => void;
}) {
  const [selected, pick] = useState<number>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const files = (workspace.report?.files ?? []).flatMap((f, index) => {
    if (f.problem || (path && path !== f.path)) return [];
    const root = sourceForFile(graph, f.path);
    return root &&
      branchNodes(graph, root.id).some(
        (n) => n.data.kind === "validate" && (!node || n.id === node)
      )
      ? [{ index, path: f.path }]
      : [];
  });
  const file = files.find((f) => f.index === selected) ?? files[0];
  if (!revision)
    return <small>Save a version to validate on the server.</small>;
  if (!file)
    return (
      <small>
        Analyze the source folder and connect a directory to Validate.
      </small>
    );
  async function run() {
    if (dirty?.()) {
      fail("Save changes before running server validation.");
      return;
    }
    fail("");
    wait(true);
    dialog.current?.showModal();
    try {
      const { validation } = await request(
        "projects/" + workspace.id + "/validate",
        { revision, snapshot: workspace.snapshotId, file: file.index }
      );
      if (node && node !== validation.node)
        throw Error("This branch returned another validation step.");
      onResult({
        ...validation,
        source: { path: file.path, snapshot: workspace.snapshotId, revision },
      });
    } catch (e) {
      fail(e instanceof Error ? e.message : "Validation failed");
    } finally {
      dialog.current?.close();
      wait(false);
    }
  }
  return (
    <div className="server-check">
      {files.length > 1 ? (
        <select
          className="field"
          value={file.index}
          aria-label="Source for validation"
          onChange={(e) => pick(Number(e.target.value))}
        >
          {files.map((f) => (
            <option value={f.index} key={f.index}>
              {f.path}
            </option>
          ))}
        </select>
      ) : (
        displayedPath===file.path ? null : <small>{file.path}</small>
      )}
      <button
        title={"Saved v" + revision + " · FML and profile rules · No delivery"}
        className="primary"
        disabled={busy || disabled}
        onClick={run}
      >
        Validate on server · {workspace.fhirVersion}
      </button>

      {error && <p role="alert">{error}</p>}
      <dialog ref={dialog} onCancel={(e) => e.preventDefault()}>
        Validating saved v{revision} · {workspace.fhirVersion}…
      </dialog>
    </div>
  );
}
