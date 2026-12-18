import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { validate } from "./engine";
import { metrics, breakdown, retained } from "./conformance";
import "./conformance.css";

type Report = Awaited<ReturnType<typeof validate>>;
type Props = {
  input: unknown;
  output: unknown;
  report: Report;
  previous?: Report;
  ig?: Uint8Array;
  profile?: string;
  violations?: number;
};
const errors = (r: Report) =>
  r.issues.filter((i) => i.severity === "error").length;
const status = (r?: Report | null) =>
  r === undefined
    ? "Checking…"
    : r === null
      ? "Unavailable"
      : r.checked +
        " checked · " +
        errors(r) +
        " errors · " +
        (r.issues.length - errors(r)) +
        " warnings";
const percent = (v: number) => Number(v.toFixed(2)) + "%";
function Details({
  onClose,
  input,
  output,
  report,
  previous,
  ig,
  profile,
  violations,
}: Props & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const before = useMemo(() => metrics(input), [input]);
  const after = useMemo(() => metrics(output), [output]);
  const [checks, setChecks] = useState<{
    base?: Report | null;
    source?: Report | null;
    target?: Report | null;
  }>({});
  const [selected, setSelected] = useState("");
  const [original, setOriginal] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    setChecks({});
    async function run() {
      const base = before.groups.size
        ? await validate(input).catch(() => null)
        : null;
      if (!active) return;
      const target = profile
        ? await validate(output).catch(() => null)
        : report;
      if (!active) return;
      const source =
        profile && before.groups.size
          ? await validate(input, ig, profile).catch(() => null)
          : base;
      if (active) setChecks({ base, target, source });
    }
    void run();
    return () => {
      active = false;
    };
  }, [before, input, output, report, ig, profile]);
  const types = [
    ...new Set([...before.groups.keys(), ...after.groups.keys()]),
  ].sort(
    (a, b) =>
      (before.groups.get(b)?.total ?? 0) - (before.groups.get(a)?.total ?? 0),
  );
  const type = types.includes(selected) ? selected : types[0];
  const a = before.groups.get(type),
    b = after.groups.get(type);
  const paths = [
    ...new Set([...(a?.fields.keys() ?? []), ...(b?.fields.keys() ?? [])]),
  ].sort();
  const kept = retained(before, after);
  const issues = useMemo(
    () =>
      breakdown(
        original ? before : after,
        (original ? checks.source : report)?.issues ?? [],
      ),
    [original, before, after, checks.source, report],
  );
  const refs = (m: typeof before) =>
    m.local +
    " matched · " +
    m.missing +
    " missing locally · " +
    m.external +
    " unchecked";
  return createPortal(
    <dialog ref={dialog} className="cf-report" onCancel={onClose}>
      <header>
        <h2>Conformance report</h2>
        <button className="minor" onClick={onClose}>
          Close
        </button>
      </header>
      <main>
        <p>
          {report.checked} resources checked · {errors(report)} errors{" "}
          {previous && " (previous run " + errors(previous) + ")"}
          {violations != null && " · " + violations + " contract violations"}
        </p>
        <table>
          <thead>
            <tr>
              <th>Validation</th>
              <th>Before mapping</th>
              <th>After mapping</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>FHIR R4</th>
              <td>
                {before.groups.size ? status(checks.base) : "No FHIR input"}
              </td>
              <td>{status(profile ? checks.target : report)}</td>
            </tr>
            {profile && (
              <tr>
                <th>R4 + selected profile</th>
                <td>
                  {before.groups.size ? status(checks.source) : "No FHIR input"}
                </td>
                <td>{status(report)}</td>
              </tr>
            )}
            <tr>
              <th>References</th>
              <td>{refs(before)}</td>
              <td>{refs(after)}</td>
            </tr>
          </tbody>
        </table>
        <p>
          {profile ? "Selected profile · " + profile : "No profile selected."}{" "}
          Local references use exact matches only. External lookups, full
          terminology validation and Must Support review are not performed.
          Slicing and invariants are not independently verified.
        </p>
        <section>
          <h3>Findings by resource and path</h3>
          <select
            aria-label="Findings for"
            value={original ? "before" : "after"}
            onChange={(e) => setOriginal(e.target.value === "before")}
          >
            <option value="after">After mapping</option>
            <option value="before" disabled={!before.groups.size}>
              Before mapping
            </option>
          </select>
        </section>
        {issues.length > 0 ? (
          <table>
            <thead>
              <tr>
                <th>Path</th>
                <th>Finding</th>
                <th>Suggested action</th>
              </tr>
            </thead>
            <tbody>
              {issues.map((i, n) => (
                <tr key={n}>
                  <th>
                    {i.type}
                    {i.path === "$" ? "" : "." + i.path}
                  </th>
                  <td>
                    <strong className={i.severity}>
                      {i.count} × {i.severity}
                    </strong>{" "}
                    · {i.message}
                  </td>
                  <td>{i.hint}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>
            {original && !checks.source
              ? status(checks.source)
              : "No findings for these checks."}
          </p>
        )}
        <section>
          <h3>Field retention · {kept === null ? "N/A" : percent(kept)}</h3>
          {types.length > 0 && (
            <select
              aria-label="Resource type"
              value={type}
              onChange={(e) => setSelected(e.target.value)}
            >
              {types.map((t) => (
                <option key={t} value={t}>
                  {t} ({before.groups.get(t)?.total ?? 0} →{" "}
                  {after.groups.get(t)?.total ?? 0})
                </option>
              ))}
            </select>
          )}
        </section>
        <p>
          Counts populated fields once per resource. Retention compares counts
          at the same type and path. Renames count as losses. Values and
          individual identities are never compared.
        </p>
        {paths.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Field</th>
                <th>Before</th>
                <th>After</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {paths.map((path) => {
                const left = a?.fields.get(path) ?? 0,
                  right = b?.fields.get(path) ?? 0;
                const diff =
                  a && b ? 100 * (right / b.total - left / a.total) : null;
                return (
                  <tr key={path}>
                    <th>{path}</th>
                    <td>
                      {a
                        ? left +
                          " / " +
                          a.total +
                          " · " +
                          percent((100 * left) / a.total)
                        : "—"}
                    </td>
                    <td>
                      {b
                        ? right +
                          " / " +
                          b.total +
                          " · " +
                          percent((100 * right) / b.total)
                        : "—"}
                    </td>
                    <td className={right < left ? "error" : ""}>
                      {diff === null
                        ? a
                          ? "Removed"
                          : "Added"
                        : (diff > 0 ? "+" : "") +
                          Number(diff.toFixed(2)) +
                          " pp"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </main>
    </dialog>,
    document.body,
  );
}
export default function ConformanceReport(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="minor" onClick={() => setOpen(true)}>
        Open conformance report
      </button>
      {open && <Details {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
