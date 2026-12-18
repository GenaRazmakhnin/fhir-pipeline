import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronRight,
  Download,
  ShieldCheck,
  ShieldAlert,
  X,
} from "lucide-react";
import type { ProfileIssue, ProfileResult, RouteStat } from "./profileTypes";
import fontURL from "dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url";
import "./profileReport.css";

type Props = { result: ProfileResult; before?: ProfileResult };
const num = (n: number) => n.toLocaleString("en-US");
const name = (url: string) => url.split("/").pop() || url;
const count = (prev: number | undefined, now: number) =>
  prev === undefined ? num(now) : num(prev) + " → " + num(now);
const issueId = (i: ProfileIssue) =>
  JSON.stringify([i.type, i.path, i.code, i.message, i.severity]);
const routeId = (r: RouteStat) =>
  JSON.stringify([r.id, r.type, r.profile, r.group, r.expression]);
function compare<T>(
  rows: T[],
  baseline: T[] | undefined,
  id: (row: T) => string,
) {
  const map = new Map<string, { current?: T; prior?: T }>();
  for (const current of rows) map.set(id(current), { current });
  for (const prior of baseline ?? [])
    map.set(id(prior), { ...map.get(id(prior)), prior });
  return [...map.entries()].map(([key, { current, prior }]) => ({
    key,
    current,
    prior,
    item: (current ?? prior)!,
  }));
}
function Export({ result, before }: Props) {
  const [label, set] = useState("PDF");
  return (
    <button
      className="minor"
      type="button"
      title="Export complete validation report"
      disabled={label === "Preparing…"}
      onClick={async () => {
        set("Preparing…");
        try {
          const [{ profilePdf }, res] = await Promise.all([
            import("./profilePdf"),
            fetch(fontURL),
          ]);
          if (!res.ok) throw Error();
          const bytes = await profilePdf(
            result,
            new Uint8Array(await res.arrayBuffer()),
            before,
          );
          const a = document.createElement("a");
          a.href = URL.createObjectURL(
            new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
          );
          a.download = "profile-validation.pdf";
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
          set("PDF");
        } catch {
          set("Retry PDF");
        }
      }}
    >
      <Download />
      {label}
    </button>
  );
}
function Criteria({ rule }: { rule: RouteStat }) {
  // Only expose known structural selectors. Free-form FHIRPath can contain identifiers.
  const expr = rule.expression.trim();
  const path = expr.match(
    /^(?:[A-Z][a-zA-Z]+\.)?(code\.coding|category\.coding|identifier|meta\.profile|component\.code\.coding|status|subject|performer)(?:\.|\s|$)/,
  )?.[1];
  return (
    <>
      <b>{rule.label || name(rule.profile)}</b>
      <p>
        {rule.type} · {rule.group} · {rule.enabled ? "enabled" : "disabled"}
      </p>
      <code>{rule.profile}</code>
      <p>
        {!expr || expr === "true"
          ? "All resources of this type"
          : path
            ? "FHIRPath on " + path + " · criteria hidden"
            : "Custom FHIRPath · criteria hidden"}
      </p>
      <p>
        {num(rule.matched)} matched · {num(rule.assigned)} assigned ·{" "}
        {num(rule.failed)} failed
      </p>
    </>
  );
}
function ReportDialog({
  result: r,
  before: b,
  close,
}: Props & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const [view, setView] = useState<"Findings" | "Rules">(
    r.issues.length || b?.issues.length ? "Findings" : "Rules",
  );
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(50);
  const types = [
    ...new Set(
      [
        ...r.routes,
        ...r.issues,
        ...(b?.issues ?? []),
        ...(b?.routes ?? []),
      ].map((s) => s.type),
    ),
  ].sort();
  const matches = (t: string, ...values: string[]) =>
    (!type || t === type) &&
    [t, ...values].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const issues = compare(r.issues, b?.issues, issueId)
    .filter(
      ({ item: i, current, prior }) =>
        matches(i.type, i.path, i.code, i.message, ...i.profiles) &&
        (!filter ||
          filter === i.severity ||
          (filter === "changed" && current?.count !== prior?.count)),
    )
    .sort(
      (a, b) =>
        Number(!a.current) - Number(!b.current) ||
        a.item.severity.localeCompare(b.item.severity) ||
        b.item.count - a.item.count,
    );
  const routes = compare(r.routes, b?.routes, routeId).filter(
    ({ item: t, current, prior }) =>
      matches(t.type, t.label, t.profile, t.group) &&
      (!filter ||
        (filter === "failed" && !!current?.failed) ||
        (filter === "unused" && current?.enabled && !current.assigned) ||
        (filter === "changed" &&
          (current?.assigned !== prior?.assigned ||
            current?.failed !== prior?.failed))),
  );
  const total = view === "Findings" ? issues.length : routes.length;
  const stats: [string, number, number | undefined][] = [
    ["Resources", r.checked, b?.checked],
    ["Base R4 failed", r.baseFailed, b?.baseFailed],
    ["Profile failed", r.profileFailed, b?.profileFailed],
    ["Conflicts", r.conflicts, b?.conflicts],
    ["Unmatched", r.unmatched, b?.unmatched],
  ];
  return (
    <dialog
      ref={ref}
      className="pr-modal"
      aria-label="Profile validation"
      onCancel={close}
    >
      <div className="pr-head">
        <div>
          <small>DATA CONTRACT　/　FHIR R4</small>
          <strong>Profile validation</strong>
        </div>
        <span className={"pr-pill " + (r.valid ? "pr-ok" : "pr-err")}>
          {r.valid ? "Passed" : "Review required"}
        </span>
        <Export result={r} before={b} />
        <button type="button" aria-label="Close profile report" onClick={close}>
          <X />
        </button>
      </div>
      <div className="pr-content">
        <div className="pr-kpis">
          {stats.map(([title, n, previous], idx) => (
            <div key={title}>
              {title}
              <strong
                className={
                  idx && n
                    ? idx === 4 && !r.strict
                      ? "pr-warn"
                      : "pr-err"
                    : ""
                }
              >
                {num(n)}
              </strong>
              {previous !== undefined && (
                <small>Before · {num(previous)}</small>
              )}
            </div>
          ))}
        </div>
        <p className="pr-row">
          <span className="pr-pill">{r.mode.toUpperCase()}</span>
          <span className="pr-pill">
            {r.strict ? "Strict" : "Permissive"}
          </span>{" "}
          {count(b?.assignments, r.assignments)} profile assignments ·{" "}
          {r.packages.join(" · ") || "No IG packages"}
        </p>
        {r.warnings.length > 0 && (
          <details className="pr-notice">
            <summary style={{ cursor: "pointer" }}>
              {r.warnings.length} validation notes · Check dependencies and
              coverage
            </summary>
            {r.warnings.map((w, i) => (
              <p key={i}>{w}</p>
            ))}
          </details>
        )}
        {b && (
          <p className="pr-muted">
            Before → current · Counts compare groups. Check field retention and
            profile assignments before treating a drop as a fix.
          </p>
        )}
        <div className="pr-filters">
          <div className="pr-tabs">
            {(["Findings", "Rules"] as const).map((v) => (
              <button
                type="button"
                key={v}
                aria-pressed={view === v}
                onClick={() => {
                  setView(v);
                  setFilter("");
                  setQuery("");
                  setLimit(50);
                }}
              >
                {v}
              </button>
            ))}
          </div>
          <input
            placeholder={
              view === "Findings"
                ? "Search path, issue or profile"
                : "Search rule or profile"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            aria-label="Filter resource type"
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            <option value="">All resources</option>
            {types.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <select
            aria-label="Filter profile results"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">All {view.toLowerCase()}</option>
            {view === "Findings" ? (
              <>
                <option value="error">Errors</option>
                <option value="warning">Warnings</option>
              </>
            ) : (
              <>
                <option value="failed">Failed checks</option>
                <option value="unused">No assignments</option>
              </>
            )}
            {b && <option value="changed">Changed counts</option>}
          </select>
        </div>
        {!total ? (
          <p>No matching {view.toLowerCase()}.</p>
        ) : (
          <div className="pr-list">
            {view === "Findings"
              ? issues
                  .slice(0, limit)
                  .map(({ item: i, current, prior, key }) => {
                    const rules = (current ? r : b!).routes.filter((t) =>
                      i.rules.includes(t.id),
                    );
                    return (
                      <details key={key}>
                        <summary>
                          <ChevronRight />
                          <div className="pr-main">
                            <b>
                              {i.path.startsWith(i.type)
                                ? i.path
                                : i.type + " · " + i.path}
                            </b>
                            <small>
                              {i.code} · {i.message}
                            </small>
                          </div>
                          <span
                            className={
                              "pr-pill " +
                              (!current
                                ? ""
                                : i.severity === "error"
                                  ? "pr-err"
                                  : "pr-warn")
                            }
                          >
                            {!current ? "No longer found" : i.severity}
                          </span>
                          <b>
                            {count(
                              b ? (prior?.count ?? 0) : undefined,
                              current?.count ?? 0,
                            )}
                          </b>
                        </summary>
                        <div className="pr-detail">
                          <div>
                            <b>Recommended action</b>
                            <p>{i.hint}</p>
                            <p className="pr-muted">
                              {i.code === "FS1011"
                                ? "Check the source for equivalent data before mapping a required field. Never invent missing values."
                                : "Review the source and mapping before changing a rule."}
                            </p>
                            <b>Validation sources</b>
                            {i.profiles.length ? (
                              i.profiles.map((p) => <code key={p}>{p}</code>)
                            ) : (
                              <p>Base R4 or contract policy</p>
                            )}
                            {prior &&
                              current &&
                              prior.profiles.join() !==
                                current.profiles.join() && (
                                <p>
                                  Previously ·{" "}
                                  {prior.profiles.join(", ") ||
                                    "Base or policy"}
                                </p>
                              )}
                          </div>
                          <div>
                            {rules.length ? (
                              rules.map((t) => (
                                <div key={t.id}>
                                  <Criteria rule={t} />
                                </div>
                              ))
                            ) : (
                              <p>No linked assignment rule.</p>
                            )}
                          </div>
                        </div>
                      </details>
                    );
                  })
              : routes
                  .slice(0, limit)
                  .map(({ item: t, current, prior, key }) => (
                    <details key={key}>
                      <summary>
                        <ChevronRight />
                        <div className="pr-main">
                          <b>
                            {t.type} · {t.label || name(t.profile)}
                          </b>
                          <small>
                            {t.group} · {name(t.profile)}
                          </small>
                        </div>
                        <span>
                          {count(
                            b ? (prior?.assigned ?? 0) : undefined,
                            current?.assigned ?? 0,
                          )}{" "}
                          assigned
                        </span>
                        <span
                          className={
                            "pr-pill " +
                            (current?.failed
                              ? "pr-err"
                              : current?.assigned
                                ? "pr-ok"
                                : "")
                          }
                        >
                          {!current
                            ? "Removed"
                            : !t.enabled
                              ? "Disabled"
                              : count(
                                  b ? (prior?.failed ?? 0) : undefined,
                                  t.failed,
                                ) + " failed"}
                        </span>
                      </summary>
                      <div className="pr-detail">
                        <div>
                          <Criteria rule={t} />
                        </div>
                        <div>
                          <b>Linked findings</b>
                          {(current ? r : b!).issues
                            .filter((i) => i.rules.includes(t.id))
                            .map((i, k) => (
                              <p key={k}>
                                {i.path} · {i.message} × {num(i.count)}
                              </p>
                            ))}
                          {!t.assigned && (
                            <p className="pr-muted">
                              No checks assigned. Review the criteria, conflicts
                              and rule priority.
                            </p>
                          )}
                        </div>
                      </div>
                    </details>
                  ))}
          </div>
        )}
        {total > limit && (
          <button type="button" onClick={() => setLimit(limit + 50)}>
            Show more · {num(total - limit)} remaining
          </button>
        )}
        <p className="pr-muted">
          One resource can fail multiple checks. Counts overlap. The local
          validator does not verify terminology bindings. Rule literals and
          resource values are hidden.
        </p>
      </div>
    </dialog>
  );
}
export function ProfileReport(props: Props) {
  const [open, setOpen] = useState(false);
  const r = props.result;
  return (
    <div className="pr-actions">
      <button type="button" className="minor" onClick={() => setOpen(true)}>
        {r.valid ? <ShieldCheck /> : <ShieldAlert />}Profile report ·{" "}
        {num(r.checked)} checked · {r.valid ? "Passed" : "Review"}
      </button>
      <Export {...props} />
      {open &&
        createPortal(
          <ReportDialog {...props} close={() => setOpen(false)} />,
          document.body,
        )}
    </div>
  );
}
