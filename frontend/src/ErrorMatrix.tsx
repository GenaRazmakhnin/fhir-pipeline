import { ValidationReview } from "./ValidationReview";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useStudioQuery } from "./navigation";
import { FrozenRepair } from "./FrozenRepair";
import { MatrixFeed } from "./Broadcast";
import { LiveMapping } from "./LiveMapping";
import { createPortal } from "react-dom";
import { Grid3X3, Search, X } from "lucide-react";
import {
  aggregateMatrix,
  previewRows,
  filterMatrix,
  categories,
  type Category,
  type Source,
} from "./validationMatrix";
import "./errorMatrix.css";

const num = (n: number) => n.toLocaleString("en-US");

type Props = Source & { snapshot?: number; initial?: string };
export function ErrorMatrix({
  label = "Validation matrix",
  ...source
}: Props & { label?: string }) {
  const [open, show] = useState(
    !!source.initial && !!source.files?.some((f) => f.path === source.initial)
  );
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
  snapshot,
  initial,
  close,
}: Props & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const details = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const [file, setFile] = useState(() => {
    const i = files?.findIndex((f) => f.path === initial) ?? -1;
    return i >= 0 ? String(i) : "";
  });
  const queryParams = useStudioQuery();
  const { frame: feed, online } = useContext(MatrixFeed);
  const frame =
    feed &&
    snapshot === feed.snapshot &&
    files?.some((f) => f.path === feed.path) &&
    (!file || files[Number(file)]?.path === feed.path) &&
    (feed.state === "running" || feed.matrix)
      ? feed
      : undefined;
  const [original, showOriginal] = useState(false);
  const [cursor, seek] = useState<number | null>(null);
  useEffect(() => {
    showOriginal(false);
    seek(null);
  }, [frame?.id]);
  const stepIndex = cursor ?? (frame?.steps.length ?? 0) - 1;
  const step = frame?.steps[stepIndex];
  useEffect(() => {
    if (cursor === null || !frame) return;
    const timer = setTimeout(
      () => seek(cursor + 1 < frame.steps.length ? cursor + 1 : null),
      step?.title === "MCP proposes FML" ? 5500 : 1500
    );
    return () => clearTimeout(timer);
  }, [cursor, frame, step]);
  const draft =
    frame?.draft && (frame.draft.step ?? Infinity) <= stepIndex
      ? frame.draft
      : undefined;
  const result =
    frame?.matrix &&
    stepIndex >= frame.matrix.step &&
    ["running", "review", "passed"].includes(frame.state)
      ? frame.matrix
      : undefined;
  const output = original ? undefined : result;
  const selectedFiles = useMemo(
    () => (file && files ? [files[Number(file)]] : files),
    [files, file]
  );
  const [query, search] = useState("");
  const [severity, filter] = useState("all");
  const [selection, pick] = useState<{ type?: string; category?: Category }>(
    {}
  );
  const [limit, more] = useState(30);
  const matrix = useMemo(
    () =>
      aggregateMatrix({
        files:
          selectedFiles && output && frame
            ? previewRows(selectedFiles, frame.path, output)
            : selectedFiles,
        report,
        input,
        profiles,
      }),
    [selectedFiles, output, frame?.path, report, input, profiles]
  );
  const baseline = useMemo(
    () =>
      output && selectedFiles
        ? filterMatrix(
            aggregateMatrix({ files: selectedFiles }),
            severity,
            query
          )
        : undefined,
    [output, selectedFiles, severity, query]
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
  const [review, showReview] = useState(!!profiles?.blocks?.length);
  const release = files?.find(f=>f.fhirVersion)?.fhirVersion ?? "R4";
  const scope = profiles
    ? "R4 + profiles"
    : files
    ? "Source · "+release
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
          <small>{output ? "MCP preview · "+release : scope}</small>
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
        {snapshot && (
          <span className="em-follow">
            {queryParams.has("trace")
              ? "MCP · Saved preview"
              : !online
              ? "MCP · Connecting…"
              : frame?.state === "running"
              ? "● Live MCP"
              : "MCP · Following"}
          </span>
        )}
        <button className="vr-toggle" onClick={() => showReview(!review)}>
          {review ? "Show matrix" : "Review errors"}
        </button>
        <button aria-label="Close validation matrix" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {review ? (
        <div className="vr-matrix">
          {matrix.skipped > 0 && <p>{matrix.skipped} unchecked files</p>}
          <ValidationReview
            key={file}
            initial={
              selection.type ||
              selection.category ||
              query ||
              severity !== "all"
                ? matches[0]
                : undefined
            }
            result={output ? undefined : profiles}
            matrix={matrix}
          />
        </div>
      ) : (
        <>
          <div className="em-summary">
            <div>
              <strong>{num(matrix.checked)}</strong>{release} checked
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
              <strong className="em-warn">{num(matrix.warnings)}</strong>
              Warnings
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
                          aria-pressed={
                            !selection.type && selection.category === c
                          }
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
                        const prior =
                          baseline?.rows
                            .find((row) => row.type === r.type)
                            ?.counts.get(c) ?? 0;
                        return (
                          <td key={c}>
                            {prior > 0 && !n ? (
                              <span className="em-resolved">{prior} → 0</span>
                            ) : n ? (
                              <button
                                aria-label={r.type + " " + c + " " + n}
                                aria-pressed={
                                  selection.type === r.type &&
                                  selection.category === c
                                }
                                data-level={Math.ceil(4 * Math.sqrt(n / max))}
                                onClick={() =>
                                  pick({ type: r.type, category: c })
                                }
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
              {frame && step && (
                <div className="em-broadcast" aria-live="polite">
                  <div className="em-run">
                    <b>
                      {cursor !== null
                        ? "Replay"
                        : frame.state === "running"
                        ? "Live MCP"
                        : "MCP preview"}{" "}
                      · {frame.path}
                    </b>
                    <span>
                      {stepIndex + 1} · {step.title}
                    </span>
                    {frame.state !== "running" && (
                      <button
                        onClick={() => {
                          showOriginal(false);
                          seek(cursor === null ? 0 : null);
                        }}
                      >
                        {cursor === null ? "Replay steps" : "End replay"}
                      </button>
                    )}
                    {result && (
                      <button onClick={() => showOriginal(!original)}>
                        {original ? "Show output" : "Show input"}
                      </button>
                    )}
                  </div>
                  {step.detail &&
                    step.title !== "Compare completeness" &&
                    step.title !== "MCP proposes FML" && <p>{step.detail}</p>}
                  {result && (
                    <div className="em-delta">
                      <b>
                        {release} errors · {frame.before?.errors} → {result.errors}
                      </b>
                      {frame.coverage?.map((c) => (
                        <span key={c.path}>
                          {c.path} · {c.before}/{c.total} → {c.after}/
                          {c.outTotal} filled
                        </span>
                      ))}
                      {frame.kept != null && (
                        <span>{+frame.kept.toFixed(1)}% retained</span>
                      )}
                    </div>
                  )}
                  {draft && <LiveMapping draft={draft} />}
                </div>
              )}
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
              {frame?.state === "passed" &&
                draft &&
                output &&
                cursor === null &&
                frame.kept != null &&
                frame.kept >= 100 && (
                  <FrozenRepair key={frame.id} frame={frame} />
                )}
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
                    <span
                      className={i.severity === "error" ? "em-err" : "em-warn"}
                    >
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
        </>
      )}
      <footer>
        {frame && (
          <b>Matrix shows the MCP preview · Source snapshot unchanged. </b>
        )}
        One resource can contribute multiple findings.{" "}
        {review
          ? "Select a finding to review it."
          : "Select a cell for details."}{" "}
        Totals cover the selected source. Only aggregate counts and field paths
        are shown.
      </footer>
    </dialog>
  );
}
