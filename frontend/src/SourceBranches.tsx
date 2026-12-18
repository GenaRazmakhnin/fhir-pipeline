import { useState, useEffect, useRef } from "react";
import { Plus, Play, X, Trash2, GitBranch } from "lucide-react";
import type { Pipeline } from "./blocks";
import type { Assessment } from "./assessment";
import { sourcesOf } from "./branches";
import "./branches.css";

export function SourceBranches({
  graph,
  report,
  active,
  select,
  add,
  remove,
  locked,
  busy,
  runAll,
}: {
  graph: Pipeline;
  report: Assessment;
  active: string;
  select: (id: string) => void;
  add: (paths: string[]) => void;
  remove: (source: string) => void;
  locked: boolean;
  busy: boolean;
  runAll: () => void;
}) {
  const [shown, show] = useState(false);
  const [selected, check] = useState<string[]>([]);
  const [query, filter] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (shown) dialog.current?.showModal();
    else dialog.current?.close();
  }, [shown]);
  const sources = sourcesOf(graph);
  const assigned = sources.filter((s) => s.data.sourcePath);
  const remaining = Math.max(
    0,
    Math.floor(
      Math.min((128 - graph.nodes.length) / 7, (256 - graph.edges.length) / 6)
    )
  );
  return (
    <>
      {!locked && (
        <button
          className="minor"
          disabled={busy}
          onClick={() => {
            check([]);
            filter("");
            show(true);
          }}
        >
          <Plus /> Sources
        </button>
      )}
      {sources.length > 1 && (
        <select
          aria-label="Active source"
          className="branch-picker"
          disabled={busy}
          value={active}
          onChange={(e) => select(e.target.value)}
        >
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.data.sourcePath ?? s.data.label}
            </option>
          ))}
        </select>
      )}
      {assigned.length > 1 && (
        <button
          className="minor"
          disabled={busy}
          onClick={runAll}
          title="Run each pinned file through its own branch. No delivery."
        >
          <Play /> Run pinned ({assigned.length})
        </button>
      )}
      <dialog
        className="branch-dialog"
        ref={dialog}
        onCancel={() => show(false)}
        onKeyDown={(e) => e.stopPropagation()}
        aria-label="Source branches"
      >
        <div>
          <GitBranch />
          <strong>Source branches</strong>
          <button aria-label="Close sources" onClick={() => show(false)}>
            <X />
          </button>
        </div>
        <p>
          Each file gets its own contract, masking, mapping and validation.
          Other files keep using the original branch.
        </p>
        <input
          type="search"
          placeholder="Find a snapshot file"
          aria-label="Find a snapshot file"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <section>
          {assigned.map((s) => (
            <div key={s.id}>
              <span>{s.data.sourcePath}</span>
              <small>
                {report.files.some(
                  (f) => f.path === s.data.sourcePath && !f.problem
                )
                  ? "Pinned"
                  : "Unavailable"}
              </small>
              <button
                aria-label={"Remove branch " + s.data.sourcePath}
                onClick={() => {
                  if (
                    confirm(
                      "Remove this branch and its settings from the draft?"
                    )
                  ) {
                    remove(s.id);
                    show(false);
                  }
                }}
              >
                <Trash2 />
              </button>
            </div>
          ))}
          {report.files
            .filter(
              (f) =>
                !assigned.some((s) => s.data.sourcePath === f.path) &&
                f.path.toLowerCase().includes(query.toLowerCase())
            )
            .map((f) => (
              <label key={f.path}>
                <input
                  type="checkbox"
                  disabled={
                    !!f.problem ||
                    (!selected.includes(f.path) && selected.length >= remaining)
                  }
                  checked={selected.includes(f.path)}
                  onChange={(e) =>
                    check(
                      e.target.checked
                        ? [...selected, f.path]
                        : selected.filter((p) => p !== f.path)
                    )
                  }
                />
                <span>{f.path}</span>
                <small>
                  {f.problem ??
                    (f.checked || f.records).toLocaleString() +
                      " " +
                      (f.checked ? "checked" : "records")}
                </small>
                <small data-alert={!!f.errors}>{f.errors} errors</small>
              </label>
            ))}
        </section>
        <div>
          <small>
            {selected.length >= remaining
              ? "Graph size limit reached."
              : "Source values stay out of saved versions."}
          </small>
          <button
            className="primary"
            disabled={!selected.length}
            onClick={() => {
              add(selected);
              show(false);
            }}
          >
            Add {selected.length || ""}{" "}
            {selected.length === 1 ? "branch" : "branches"}
          </button>
        </div>
      </dialog>
    </>
  );
}
