import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Grid3X3, Search, X } from "lucide-react";
import {
  aggregateMatrix,
  filterMatrix,
  categories,
  type Category,
  type Source,
} from "./validationMatrix";
import "./errorMatrix.css";

const num = (n: number) => n.toLocaleString("en-US");

export function ErrorMatrix({
  label = "Validation matrix",
  ...source
}: Source & { label?: string }) {
  const [open, show] = useState(false);
  return (
    <>
      <button type="button" className="minor" onClick={() => show(true)}>
        <Grid3X3 size={15} />
        {label}
      </button>
      {open &&
        createPortal(
          <Explorer {...source} close={() => show(false)} />,
          document.body
        )}
    </>
  );
}

function Explorer({
  files,
  report,
  input,
  profiles,
  close,
}: Source & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const details = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const [file, setFile] = useState("");
  const [query, search] = useState("");
  const [severity, filter] = useState("all");
  const [selection, pick] = useState<{ type?: string; category?: Category }>(
    {}
  );
  const [limit, more] = useState(30);
  const matrix = useMemo(
    () =>
      aggregateMatrix({
        files: file && files ? [files[Number(file)]] : files,
        report,
        input,
        profiles,
      }),
    [files, file, report, input, profiles]
  );
  const { rows, issues, max } = useMemo(
    () => filterMatrix(matrix, severity, query),
    [matrix, severity, query]
  );
  const matches = issues.filter(
    (i) =>
      (!selection.type || i.type === selection.type) &&
      (!selection.category || i.category === selection.category)
  );
  useEffect(() => {
    more(30);
    details.current?.scrollTo(0, 0);
  }, [selection, query, severity, file]);
  const scope = profiles
    ? "R4 + profiles"
    : files
    ? "Source analysis"
    : "R4 validation";
  return (
    <dialog
      ref={ref}
      className="em-dialog"
      aria-label="Validation matrix"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="em-title">
        <div>
          <small>{scope}</small>
          <h2>Validation matrix</h2>
        </div>
        {files && (
          <select
            aria-label="Source file"
            value={file}
            onChange={(e) => {
              setFile(e.target.value);
              pick({});
              search("");
            }}
          >
            <option value="">All files ({files.length})</option>
            {files.map((f, i) => (
              <option key={i} value={i}>
                {f.path}
              </option>
            ))}
          </select>
        )}
        <button aria-label="Close validation matrix" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="em-summary">
        <div>
          <strong>{num(matrix.checked)}</strong>R4 checked
        </div>
        {matrix.affected !== undefined && (
          <div>
            <strong>{num(matrix.affected)}</strong>Resources with errors
          </div>
        )}
        <div>
          <strong className="em-err">{num(matrix.errors)}</strong>Errors
        </div>
        <div>
          <strong className="em-warn">{num(matrix.warnings)}</strong>Warnings
        </div>
        {!!matrix.skipped && (
          <div>
            <strong>{num(matrix.skipped)}</strong>Unchecked files
          </div>
        )}
      </div>
      <div className="em-toolbar">
        <label>
          <Search size={15} />
          <input
            type="search"
            aria-label="Search validation findings"
            placeholder="Find type, path or issue"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              pick({});
            }}
          />
        </label>
        <div>
          {(["all", "error", "warning"] as const).map((s, i) => (
            <button
              key={s}
              aria-pressed={severity === s}
              onClick={() => {
                filter(s);
                pick({});
              }}
            >
              {["All", "Errors", "Warnings"][i]}
            </button>
          ))}
        </div>
      </div>
      <div className="em-body">
        <div className="em-grid">
          <table aria-label="Finding occurrences by resource type">
            <thead>
              <tr>
                <th scope="col">Resource</th>
                {categories.map((c) => (
                  <th scope="col" key={c}>
                    <button
                      aria-pressed={!selection.type && selection.category === c}
                      onClick={() => pick({ category: c })}
                    >
                      {c}
                    </button>
                  </th>
                ))}
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.type}>
                  <th scope="row">
                    <button
                      onClick={() => pick({ type: r.type })}
                      aria-pressed={
                        selection.type === r.type && !selection.category
                      }
                    >
                      {r.type}
                    </button>
                  </th>
                  {categories.map((c) => {
                    const n = r.counts.get(c) ?? 0;
                    return (
                      <td key={c}>
                        {n ? (
                          <button
                            aria-label={r.type + " " + c + " " + n}
                            aria-pressed={
                              selection.type === r.type &&
                              selection.category === c
                            }
                            data-level={Math.ceil(4 * Math.sqrt(n / max))}
                            onClick={() => pick({ type: r.type, category: c })}
                          >
                            {num(n)}
                          </button>
                        ) : (
                          <span>–</span>
                        )}
                      </td>
                    );
                  })}
                  <td>
                    <b>{num(r.total)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p>No matching resource types.</p>}
        </div>
        <section
          ref={details}
          className="em-detail"
          aria-label="Finding details"
        >
          <div>
            <strong>
              {[selection.type, selection.category]
                .filter(Boolean)
                .join(" · ") || "All findings"}
            </strong>
            {(selection.type || selection.category) && (
              <button onClick={() => pick({})}>Clear</button>
            )}
          </div>
          {matches.length === 0 && (
            <p>
              {matrix.skipped
                ? "No matching findings in the available results. Some files were not checked."
                : "No findings for this selection."}
            </p>
          )}
          {matches.slice(0, limit).map((i, index) => (
            <section key={index}>
              <div>
                <span className={i.severity === "error" ? "em-err" : "em-warn"}>
                  {i.severity} · {i.category}
                </span>
                <b>× {num(i.count)}</b>
              </div>
              <code>{i.path}</code>
              <b>{i.message}</b>
              <p>{i.hint}</p>
              {files && !file && files.length > 1 && (
                <details>
                  <summary>
                    {i.sources.length}{" "}
                    {i.sources.length === 1 ? "file" : "files"}
                  </summary>
                  {i.sources.map((k) => (
                    <button key={k} onClick={() => setFile(String(k))}>
                      {files[k].path}
                    </button>
                  ))}
                </details>
              )}
            </section>
          ))}
          {matches.length > limit && (
            <button onClick={() => more(limit + 30)}>
              More groups ({num(matches.length - limit)})
            </button>
          )}
        </section>
      </div>
      <footer>
        One resource can contribute multiple findings. Select a cell for
        details. Totals cover the selected source. Only aggregate counts and
        field paths are shown.
      </footer>
    </dialog>
  );
}
