import { useState, useRef, useEffect, useMemo } from "react";
import { X, Search, ChevronDown, ChevronRight } from "lucide-react";
import { mergeGroups, compare, type Group } from "./completeness";
import type { FileReport } from "./assessment";
import "./board.css";

const num = (n: number) => n.toLocaleString("en-US");
const percent = (n: number) =>
  n > 0 && n < 0.1
    ? "<0.1%"
    : n < 100 && n > 99.9
    ? ">99.9%"
    : +n.toFixed(1) + "%";
const levels = [0, 20, 40, 70, 90];
const shade = (n: number) =>
  n >= 90 ? 4 : n >= 70 ? 3 : n >= 40 ? 2 : n >= 20 ? 1 : 0;
const delta = (n: number) => (n > 0 ? "+" : "") + Number(n.toFixed(1)) + " pp";
function typeHint(field: string) {
  switch (field.split(".").at(-1)) {
    case "birthDate":
    case "date":
      return "YYYY-MM-DD · Partial dates may use YYYY or YYYY-MM.";
    case "dateTime":
    case "effectiveDateTime":
      return "FHIR dateTime · Include a time zone when specifying a time.";
    case "gender":
      return "AdministrativeGender · male, female, other, unknown";
    case "id":
      return "FHIR id · Letters, digits, hyphen or period, 1–64 characters.";
    case "reference":
      return "Check the resource type and ID, local fragment or Bundle fullUrl.";
  }
}
type Props = {
  groups: Group[];
  current: Group;
  choose: (type: string) => void;
  baseline?: Group;
  file?: Pick<FileReport, "shapes" | "findings">;
};
export function CompletenessBoard({
  groups,
  current,
  choose,
  baseline,
  file,
}: Props) {
  const [filter, search] = useState("");
  const [collapsed, fold] = useState(new Set<string>());
  const [focus, select] = useState("");
  const [gaps, toggle] = useState(false);
  const rows = compare(current, baseline);
  const matches = rows.filter(
    (r) =>
      (!gaps || r.missing > 0) &&
      r.path.toLowerCase().includes(filter.toLowerCase())
  );
  const visible =
    filter || gaps
      ? matches
      : matches.filter(
          (r) => !Array.from(collapsed).some((p) => r.path.startsWith(p + "."))
        );
  const firstIssue =
    file?.findings.find(
      (f) => f.severity === "error" && f.path.startsWith(current.type + ".")
    ) ?? file?.findings.find((f) => f.path.startsWith(current.type + "."));
  const selected =
    visible.find((r) => r.path === focus) ??
    visible.find((r) => current.type + "." + r.path === firstIssue?.path) ??
    visible.find((r) => r.path === "birthDate") ??
    visible.find((r) => r.present > 0) ??
    visible[0];
  const fields = new Map(current.fields.map((x) => [x.path, x]));
  const path = selected?.path ?? "";
  const key = current.type + "." + path;
  const issues =
    file?.findings.filter(
      (f) => f.path.replaceAll("[]", "") === key || f.path === path
    ) ?? [];
  const hint = current.type.startsWith("JSON") ? undefined : typeHint(path);
  const type =
    fields.get(path)?.schemaType ??
    file?.shapes
      ?.find(
        (s) => s.path === path || s.path === current.type.slice(7) + "." + path
      )
      ?.types.join(" / ");
  const counts = selected?.buckets ?? [];
  return (
    <div className="cb">
      <div className="cb-top">
        <label>
          <Search size={14} />
          <input
            placeholder="Find a field"
            aria-label="Find a field"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button aria-pressed={gaps} onClick={() => toggle(!gaps)}>
          Missing only
        </button>
        <div
          className="cb-scale"
          title="Brighter fields are more frequently populated"
          aria-label="Field fill rate"
        >
          {levels.map((l, i) => (
            <span key={l} data-fill={i}>
              {l}
              {i === 4 ? "%+" : ""}
            </span>
          ))}
        </div>
      </div>
      <div className="cb-grid">
        <div className="cb-types">
          {groups.map((g) => {
            const avg =
              g.total && g.fields.length
                ? (100 * g.fields.reduce((s, f) => s + f.present, 0)) /
                  (g.total * g.fields.length)
                : null;
            return (
              <button
                key={g.type}
                aria-pressed={current.type === g.type}
                title="Average fill across the field paths in this report"
                onClick={() => {
                  choose(g.type);
                  search("");
                  select("");
                  fold(new Set());
                  toggle(false);
                }}
              >
                <strong>{g.type}</strong>
                <b>{avg === null ? "—" : percent(avg)}</b>
                <span>
                  {num(g.total)} {g.total === 1 ? "record" : "records"}
                </span>
                <div>
                  {g.fields.slice(0, 32).map((f) => (
                    <i
                      key={f.path}
                      data-fill={shade(
                        g.total ? (100 * f.present) / g.total : 0
                      )}
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </div>
        <div className="cb-tree" key={current.type}>
          {visible.map((r) => {
            const parts = r.path.split(".");
            const parent = rows.some((x) => x.path.startsWith(r.path + "."));
            const closed = collapsed.has(r.path);
            return (
              <div
                className="cb-row"
                key={r.path}
                data-fill={shade(r.percent)}
                data-selected={r === selected}
                style={{ paddingLeft: Math.min(6, parts.length - 1) * 14 + 4 }}
              >
                {parent && !filter && !gaps ? (
                  <button
                    aria-label={(closed ? "Expand " : "Collapse ") + r.path}
                    aria-expanded={!closed}
                    onClick={() => {
                      const next = new Set(collapsed);
                      if (closed) next.delete(r.path);
                      else next.add(r.path);
                      fold(next);
                    }}
                  >
                    {closed ? <ChevronRight /> : <ChevronDown />}
                  </button>
                ) : (
                  <i />
                )}
                <button
                  className="cb-field"
                  title={r.path}
                  aria-pressed={r === selected}
                  onClick={() => select(r.path)}
                >
                  <span>{filter || gaps ? r.path : parts.at(-1)}</span>
                  {fields.get(r.path)?.schemaType && (
                    <em>{fields.get(r.path)?.schemaType}</em>
                  )}
                  {r.delta !== null && <small>{delta(r.delta)}</small>}
                  <b>{current.total ? percent(r.percent) : "—"}</b>
                </button>
              </div>
            );
          })}
          {!visible.length && <div className="cb-none">No matching paths</div>}
        </div>
        <div className="cb-inspect" aria-live="polite">
          {selected && (
            <>
              <span>{current.type}</span>
              <strong>{path}</strong>
              <div className="cb-number">
                {current.total ? percent(selected.percent) : "—"}
              </div>
              <span>
                {num(selected.present)} filled · {num(selected.missing)} missing
              </span>
              {selected.delta !== null && (
                <div className="cb-detail">
                  <span>Change vs. baseline</span>
                  <strong>{delta(selected.delta)}</strong>
                </div>
              )}
              {(type || hint) && (
                <div className="cb-detail">
                  <span>{type ? "Field type" : "Expected format"}</span>
                  {type && <strong>{type}</strong>}
                  {hint && <div>{hint}</div>}
                </div>
              )}
              {issues.map((x, i) => (
                <div key={i} className="cb-detail cb-issue">
                  <strong>
                    {x.message} × {num(x.count)}
                  </strong>
                  {x.hint}
                </div>
              ))}
              {counts.length > 1 && (
                <div className="cb-detail">
                  <span>By group of {num(current.bucketSize)}</span>
                  <div className="cb-samples">
                    {counts.map((n, i) => {
                      const start = i * current.bucketSize,
                        end = Math.min(
                          start + current.bucketSize,
                          current.total
                        );
                      const fill = (100 * n) / (end - start);
                      return (
                        <i
                          key={i}
                          data-fill={shade(fill)}
                          title={
                            num(start + 1) +
                            "–" +
                            num(end) +
                            " · " +
                            percent(fill)
                          }
                        />
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="cb-detail">
                Fill counts a field once per record. Empty optional fields can
                be valid.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function SnapshotBoard({
  files,
  previous,
  initial,
  close,
}: {
  files: FileReport[];
  previous?: FileReport[];
  initial: string;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const [type, choose] = useState(initial);
  const [file, pick] = useState("");
  const [diff, setDiff] = useState(false);
  const currentFile = files.find((f) => f.path === file);
  const aggregate = useMemo(
    () => mergeGroups(files.flatMap((f) => f.groups)),
    [files]
  );
  const groups = currentFile?.groups ?? aggregate;
  const current =
    groups.find((g) => g.type === type) ??
    groups.find((g) => g.type !== "Bundle") ??
    groups[0];
  const prior = useMemo(
    () =>
      file
        ? previous?.find((f) => f.path === file)?.groups
        : mergeGroups(previous?.flatMap((f) => f.groups) ?? []),
    [file, previous]
  );
  const baseline = prior?.find((g) => g.type === current?.type);
  const findings = useMemo(() => {
    const result = new Map<string, FileReport["findings"][number]>();
    for (const f of files)
      for (const item of f.findings) {
        const key = JSON.stringify([item.path, item.severity, item.message]);
        const old = result.get(key);
        result.set(key, { ...item, count: item.count + (old?.count ?? 0) });
      }
    return [...result.values()];
  }, [files]);
  return (
    <dialog
      className="heat cb-modal"
      ref={ref}
      aria-label="Snapshot completeness"
      onCancel={close}
    >
      <div className="head">
        <strong>Field completeness</strong>
        <span className="privacy">Aggregates only</span>
        <button aria-label="Close report" onClick={close}>
          <X />
        </button>
      </div>
      <div className="switches">
        <label>
          Source
          <select value={file} onChange={(e) => pick(e.target.value)}>
            <option value="">All analyzed files</option>
            {files
              .filter((f) => f.groups.length)
              .map((f) => (
                <option key={f.path}>{f.path}</option>
              ))}
          </select>
        </label>
        {previous && (
          <label>
            <input
              type="checkbox"
              checked={diff}
              onChange={(e) => setDiff(e.target.checked)}
            />
            Compare with previous snapshot
          </label>
        )}
        {diff && !baseline && <span>No matching baseline</span>}
      </div>
      {current && (
        <CompletenessBoard
          key={file}
          groups={groups}
          current={current}
          baseline={diff ? baseline : undefined}
          file={currentFile ?? { findings }}
          choose={choose}
        />
      )}
    </dialog>
  );
}
