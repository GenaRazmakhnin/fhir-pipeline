import { CompletenessBoard } from "./CompletenessBoard";
import { useEditorQuery } from "./EditorRoute";
import { useState, useEffect, useRef, useMemo } from "react";
import { Grid3X3, X, Search, ShieldCheck, Download } from "lucide-react";
import { compare, completeness, type Group } from "./completeness";
import { request } from "./inventory";
import "./heat.css";

type Report = { groups: Group[]; skipped?: number; truncated?: boolean };
type Props = {
  launch?: boolean;
  file?: string;
  data?: unknown;
  before?: unknown;
  label?: string;
};
const num = (n: number) => n.toLocaleString("en-US");
const pct = (n: number) => Number(n.toFixed(2)) + "%";
const diff = (n: number) => (n > 0 ? "+" : "") + Number(n.toFixed(2)) + " pp";
const palette = [
  "#eff0f6",
  "#e2e2fc",
  "#ccc9fc",
  "#b5b0f9",
  "#9e96f1",
  "#857bea",
  "#6d61da",
  "#594acc",
  "#4535ac",
  "#332489",
];
const changes = [
  "#a62b44",
  "#cf4258",
  "#e06875",
  "#f18e93",
  "#ffc0bb",
  "#edeef5",
  "#a9e6d4",
  "#6dd3b6",
  "#38b096",
  "#17876d",
  "#086952",
];
const color = (x: number) => palette[Math.round(x * (palette.length - 1))];
function useReport(path: string, data: unknown, enabled = true) {
  const [value, set] = useState<Report>(),
    [error, warn] = useState("");
  useEffect(() => {
    let stale = false;
    set(undefined);
    warn("");
    if (!enabled) return;
    async function run() {
      try {
        const result: Report =
          data !== undefined
            ? { groups: completeness(data) }
            : await request(
                "sources/completeness" +
                  (path ? "?path=" + encodeURIComponent(path) : "")
              );
        if (!stale) set(result);
      } catch (e) {
        if (!stale) warn(String(e));
      }
    }
    void run();
    return () => {
      stale = true;
    };
  }, [path, data, enabled]);
  return { value, error };
}
export function CoverageButton(props: Props) {
  const params = useEditorQuery();
  const [open, show] = useState(!!props.launch && params.has("coverage"));
  return (
    <>
      <button className="coverage" onClick={() => show(true)}>
        <Grid3X3 />
        {props.label || "Field completeness"}
      </button>
      {open && (
        <Heatmap
          {...props}
          file={
            props.file ??
            (props.launch ? params.get("coverage") ?? undefined : undefined)
          }
          close={() => show(false)}
        />
      )}
    </>
  );
}
function Heatmap({
  file,
  data,
  before,
  close,
  launch,
}: Props & { close: () => void }) {
  const params = useEditorQuery();
  const dialog = useRef<HTMLDialogElement>(null);
  const [files, list] = useState<string[]>([]);
  const [path, pick] = useState(file || ""),
    [base, compareTo] = useState(
      before === undefined
        ? launch
          ? params.get("baseline") ?? ""
          : ""
        : "original"
    );
  const [tree, setTree] = useState(true);
  const [type, choose] = useState("Patient");
  const [filter, search] = useState(""),
    [sort, order] = useState("path"),
    [highlight, focus] = useState("birthDate");
  const [tip, hover] = useState("");
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    if (data === undefined)
      request("sources")
        .then((r) => list(r.files.map((f: { path: string }) => f.path)))
        .catch(() => {});
    return () => d.close();
  }, [data]);
  const source = useReport(path, data);
  const baseline = useReport(base, before, !!base);
  const groups = source.value?.groups ?? [];
  const group =
    groups.find((g) => g.type === type) ??
    groups.find((g) => g.type !== "Bundle") ??
    groups[0];
  const ref = baseline.value?.groups.find((g) => g.type === group?.type);
  const [deltaMode, toggle] = useState(false);
  const comparable =
    ref && ref.total === group?.total && ref.bucketSize === group.bucketSize;
  const showDelta = comparable && deltaMode;
  const baselineBuckets = useMemo(
    () => new Map(ref?.fields.map((f) => [f.path, f.buckets])),
    [ref]
  );
  const rows = useMemo(() => (group ? compare(group, ref) : []), [group, ref]);
  const visible = rows
    .filter((r) => r.path.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) =>
      sort === "missing"
        ? b.missing - a.missing
        : sort === "delta"
        ? Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0)
        : a.path.localeCompare(b.path)
    );
  const selected = visible.find((r) => r.path === highlight) ?? visible[0];
  const download = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            {
              file: path || undefined,
              baseline: base || undefined,
              type: group.type,
              total: group.total,
              baselineTotal: ref?.total,
              bucketSize: group.bucketSize,
              fields: rows,
            },
            null,
            2
          ),
        ],
        { type: "application/json" }
      )
    );
    link.download = "completeness.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 3000);
  };
  return (
    <dialog
      className="heat"
      ref={dialog}
      onCancel={close}
      aria-label="Field completeness"
    >
      <div className="head">
        <span className="icon">
          <Grid3X3 size={21} />
        </span>
        <strong>Field completeness</strong>
        <span className="privacy">
          <ShieldCheck size={15} />
          Aggregates only
        </span>
        <button className="minor" disabled={!group} onClick={download}>
          <Download />
          Export report
        </button>
        <button aria-label="Close report" onClick={close}>
          <X />
        </button>
      </div>
      <div className="switches">
        {data === undefined && (
          <label>
            Source
            <select
              aria-label="Source file"
              value={path}
              onChange={(e) => pick(e.target.value)}
            >
              <option value="">Entire directory</option>
              {[...new Set([...files, ...(path ? [path] : [])])].map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
        )}
        {!tree && (
          <label>
            Resource
            <select
              value={group?.type ?? ""}
              onChange={(e) => choose(e.target.value)}
            >
              {groups.map((g) => (
                <option value={g.type} key={g.type}>
                  {g.type} · {num(g.total)}
                </option>
              ))}
            </select>
          </label>
        )}
        {(data === undefined || before !== undefined) && (
          <label>
            Compare to
            <select
              aria-label="Baseline"
              value={base}
              onChange={(e) => compareTo(e.target.value)}
            >
              <option value="">No comparison</option>
              {before !== undefined ? (
                <option value="original">Before mapping</option>
              ) : (
                files.map((f) => <option key={f}>{f}</option>)
              )}
            </select>
          </label>
        )}
        <button
          className="coverage"
          style={{ marginLeft: "auto" }}
          onClick={() => setTree(!tree)}
        >
          {tree ? "Bucket matrix" : "Field tree"}
        </button>
      </div>
      {source.error || baseline.error ? (
        <p className="bad">{source.error || baseline.error}</p>
      ) : !source.value ? (
        <p>Counting fields…</p>
      ) : !group ? (
        <p>No FHIR resources found in this selection.</p>
      ) : (
        <>
          {!!(
            source.value.skipped ||
            source.value.truncated ||
            baseline.value?.skipped ||
            baseline.value?.truncated
          ) && (
            <p className="bad">
              Partial report. Files were skipped or limits reached.
            </p>
          )}
          {!!base && baseline.value && !ref && (
            <p>
              No {group.type} resources in the baseline. Difference unavailable.
            </p>
          )}
          {tree ? (
            <CompletenessBoard
              key={path}
              groups={groups}
              current={group}
              choose={choose}
              baseline={ref}
            />
          ) : (
            <>
              <div className="metrics">
                <div>
                  <small>Resources</small>
                  <b>{num(group.total)}</b>
                  <small>{group.type}</small>
                </div>
                <div>
                  <small>Field paths</small>
                  <b>{rows.length}</b>
                  <small>
                    {rows.filter((r) => r.missing === 0).length} fully populated
                  </small>
                </div>
                <div className="metric-selected">
                  <small>{selected?.path || "No matching fields"}</small>
                  {selected && (
                    <>
                      <b>
                        {pct(selected.percent)} <em>present</em>
                      </b>
                      <small>
                        {num(selected.present)} filled · {num(selected.missing)}{" "}
                        missing
                      </small>
                    </>
                  )}
                </div>
                {ref && selected && (
                  <div>
                    <small>Change vs. baseline</small>
                    <b>
                      {selected.delta === null ? "—" : diff(selected.delta)}
                    </b>
                    <small>{num(ref.total)} baseline resources</small>
                  </div>
                )}
              </div>
              <div className="actions">
                <label>
                  <Search size={15} />
                  <input
                    placeholder="Find field path"
                    value={filter}
                    onChange={(e) => search(e.target.value)}
                  />
                </label>
                <select
                  aria-label="Sort fields"
                  value={sort}
                  onChange={(e) => order(e.target.value)}
                >
                  <option value="path">Field name</option>
                  <option value="missing">Most missing</option>
                  {ref && <option value="delta">Largest change</option>}
                </select>
                {comparable && (
                  <button
                    className="minor"
                    aria-pressed={deltaMode}
                    onClick={() => toggle(!deltaMode)}
                  >
                    {showDelta ? "Show coverage" : "Show changes"}
                  </button>
                )}
                <div className="scale">
                  {showDelta ? "−100 pp" : "0%"}{" "}
                  {(showDelta ? changes : palette).map((c) => (
                    <i key={c} style={{ background: c }} />
                  ))}{" "}
                  {showDelta ? "+100 pp" : "100%"}
                </div>
              </div>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Field path</th>
                      <th>Present</th>
                      <th>Missing</th>
                      <th>Filled %</th>
                      {ref && (
                        <>
                          <th>Baseline</th>
                          <th>Δ pp</th>
                        </>
                      )}
                      <th>Consecutive groups of {group.bucketSize}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((r) => (
                      <tr
                        key={r.path}
                        className={r === selected ? "highlight" : ""}
                        onClick={() => focus(r.path)}
                      >
                        <td>
                          <button onClick={() => focus(r.path)}>
                            {r.path}
                          </button>
                        </td>
                        <td>{num(r.present)}</td>
                        <td>{num(r.missing)}</td>
                        <td>
                          <b>{pct(r.percent)}</b>
                        </td>
                        {ref && (
                          <>
                            <td>
                              {r.delta === null
                                ? "—"
                                : pct(r.percent - r.delta)}
                            </td>
                            <td
                              className={
                                (r.delta || 0) < 0
                                  ? "decline"
                                  : (r.delta || 0) > 0
                                  ? "gain"
                                  : ""
                              }
                            >
                              {r.delta === null ? "—" : diff(r.delta)}
                            </td>
                          </>
                        )}
                        <td>
                          <div className="strip">
                            {r.buckets.map((count, i) => {
                              const start = i * group.bucketSize,
                                size = Math.min(
                                  group.bucketSize,
                                  group.total - start
                                );
                              const change =
                                (count -
                                  (baselineBuckets.get(r.path)?.[i] ?? 0)) /
                                size;
                              const description =
                                r.path +
                                " · " +
                                num(start + 1) +
                                "–" +
                                num(start + size) +
                                " · " +
                                count +
                                "/" +
                                size +
                                " present (" +
                                pct((100 * count) / size) +
                                ")" +
                                (showDelta ? " · " + diff(change * 100) : "");
                              return (
                                <i
                                  key={i}
                                  title={description}
                                  onMouseEnter={() => hover(description)}
                                  onMouseLeave={() => hover("")}
                                  style={{
                                    background: showDelta
                                      ? changes[
                                          5 +
                                            Math.sign(change) *
                                              Math.ceil(Math.abs(change) * 5)
                                        ]
                                      : color(count / size),
                                  }}
                                />
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!visible.length && <p>No matching fields</p>}
              </div>
              <div className="footnote">
                {tip ||
                  (showDelta
                    ? "Groups are compared by position in the files, not by patient identity. Green = increase. Red = decrease."
                    : "One count per resource and path. Blank strings, nulls and empty containers are missing. False and zero count as present. Δ = current − baseline.")}
              </div>
            </>
          )}
        </>
      )}
    </dialog>
  );
}
