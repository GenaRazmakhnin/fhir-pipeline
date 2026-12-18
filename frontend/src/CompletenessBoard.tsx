import { useState, useRef, useEffect, useMemo } from "react";
import { X, Search, ChevronDown, ChevronRight } from "lucide-react";
import {
  mergeGroups,
  compare,
  parentCoverage,
  type Group,
} from "./completeness";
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
  const rows = useMemo(() => compare(current, baseline), [current, baseline]);
  const parents = useMemo(
    () =>
      new Set(
        rows.flatMap(({ path }) => {
          const parts = path.split(".");
          return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("."));
        })
      ),
    [rows]
  );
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
  const lastChild = new Map<string, number>();
  if (!filter && !gaps)
    visible.forEach((row, index) => {
      const end = row.path.lastIndexOf(".");
      if (end >= 0) lastChild.set(row.path.slice(0, end), index);
    });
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
  const expected = fields.get(path)?.schemaType;
  const quality = fields.get(path)?.quality;
  const parent = parentCoverage(path, fields);
  const observed =
    quality?.observed ??
    file?.shapes?.find(
      (s) => s.path === path || s.path === current.type.slice(7) + "." + path
    )?.types;
  const counts = selected?.buckets ?? [];
  const tree = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = tree.current;
    const field = list?.querySelector<HTMLElement>('[data-selected="true"]');
    if (list && field) {
      const y = field.offsetTop - list.scrollTop;
      if (y < 0 || y + field.offsetHeight > list.clientHeight)
        list.scrollTop =
          field.offsetTop - (list.clientHeight - field.offsetHeight) / 2;
    }
  }, [current.type, path, filter, gaps]);
  return (
    <div className="cb">
      <div className="fill-tools">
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
          title="Darker green means more records have this field"
          aria-label="Field fill rate"
        >
          {levels.map((l, i) => (
            <span key={l} data-fill={i}>
              {l}%{i === 4 ? "+" : ""}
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
        <div ref={tree} className="cb-tree" key={current.type}>
          {visible.map((r, index) => {
            const parts = r.path.split(".");
            const parent = parents.has(r.path);
            const depth = filter || gaps ? 0 : Math.min(6, parts.length - 1);
            const closed = collapsed.has(r.path);
            return (
              <div
                className="fill-line"
                key={r.path}
                data-fill={shade(r.percent)}
                data-selected={r === selected}
                style={{ marginLeft: depth * 16 }}
                data-child={depth > 0}
              >
                {Array.from({ length: depth }, (_, level) => {
                  const ancestor = parts.slice(0, level + 1).join(".");
                  return (lastChild.get(ancestor) ?? -1) > index ? (
                    <span
                      aria-hidden="true"
                      className="fill-branch"
                      key={level}
                      style={{ left: -7 - 16 * (depth - level - 1) }}
                    />
                  ) : null;
                })}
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
                  <em>
                    {fields.get(r.path)?.schemaType ??
                      fields.get(r.path)?.quality?.observed.join(" / ")}
                  </em>
                  {r.delta !== null && (
                    <small data-change={Math.sign(r.delta)}>
                      {delta(r.delta)}
                    </small>
                  )}
                  <b>{current.total ? percent(r.percent) : "—"}</b>
                </button>
              </div>
            );
          })}
          {!visible.length && <div className="cb-none">No matching paths</div>}
        </div>
        <div className="cb-inspect" key={key} aria-live="polite">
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
              {parent && (
                <div className="cb-detail">
                  <span>When {parent.parent} is filled</span>
                  <strong>
                    {parent.percent === null
                      ? "No filled parents"
                      : percent(parent.percent) +
                        " · " +
                        num(parent.present) +
                        " of " +
                        num(parent.total)}
                  </strong>
                </div>
              )}
              {quality && (
                <div className="cb-detail">
                  <span>Records containing</span>
                  <div className="cb-gaps">
                    <div>
                      Null<strong>{num(quality.nulls)}</strong>
                    </div>
                    <div>
                      Blank<strong>{num(quality.blank)}</strong>
                    </div>
                    <div>
                      Empty []<strong>{num(quality.emptyArrays)}</strong>
                    </div>
                  </div>
                  {!!(quality.nulls + quality.blank + quality.emptyArrays) && (
                    <div>
                      Repeated fields can contain both filled and empty values.
                    </div>
                  )}
                </div>
              )}
              {expected || observed?.length || hint ? (
                <div className="cb-detail">
                  {expected && (
                    <>
                      <span>Expected · FHIR R4</span>
                      <strong>{expected}</strong>
                    </>
                  )}
                  {!!observed?.length && (
                    <>
                      <span>Observed · JSON</span>
                      <strong>{observed.join(" / ")}</strong>
                    </>
                  )}
                  {hint && <div>{hint}</div>}
                </div>
              ) : null}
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
  onContract,
  close,
}: {
  files: FileReport[];
  previous?: FileReport[];
  initial: string;
  onContract?: (type: string, file?: FileReport) => void | Promise<void>;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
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
        {failed && (
          <span role="alert">File unavailable or changed. Analyze again.</span>
        )}
        {onContract &&
          !currentFile &&
          groups.some((g) => g.type.startsWith("JSON · ")) && (
            <span>Select one file to configure nested JSON.</span>
          )}
        {onContract && current && (
          <button
            className="primary cb-contract"
            disabled={
              opening ||
              (!currentFile && groups.some((g) => g.type.startsWith("JSON · ")))
            }
            onClick={async () => {
              setFailed(false);
              setOpening(true);
              try {
                await onContract(current.type, currentFile);
              } catch {
                setFailed(true);
              } finally {
                setOpening(false);
              }
            }}
          >
            {currentFile ? "Open file in contract" : "Build snapshot contract"}{" "}
            →
          </button>
        )}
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
