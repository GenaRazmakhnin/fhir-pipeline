import { useState } from "react";
import { ChevronDown, ChevronRight, ArrowRight } from "lucide-react";
import type {
  ProfileResult,
  ProfileIssue,
  ValidationBlock,
} from "./profileTypes";
import type { Matrix } from "./validationMatrix";
import "./validationReview.css";

type Finding = Pick<
  ProfileIssue,
  "type" | "path" | "message" | "count" | "hint"
> & {
  severity: string;
  code?: string;
  profiles?: string[];
  rules?: string[];
};
type Scope = Omit<
  ValidationBlock,
  "issues" | "checked" | "failed" | "resources" | "kind"
> & {
  kind: ValidationBlock["kind"] | "summary";
  issues: Finding[];
  checked: number;
  failed?: number;
  resources: { type: string; checked?: number; failed?: number }[];
};
const fmt = (n: number) => n.toLocaleString("en-US");
function rate(n: number, total: number) {
  const pct = (n / total) * 100;
  return pct > 0 && pct < 0.1 ? "<0.1%" : Number(pct.toFixed(1)) + "%";
}
function explain(i: Finding) {
  const field = i.path.split(".").at(-1) || i.type;
  if (i.message === "No local match")
    return [
      "Reference not found locally",
      "No target in the local data",
      "A local target or a resolvable server reference",
      "Source links or FHIR server",
    ];
  if (i.code === "CONFLICT")
    return [
      "Multiple profiles match",
      "Overlapping conditions",
      "One matching rule in Report error mode",
      "Data contract",
    ];
  if (i.code === "UNMATCHED")
    return [
      "No matching profile",
      "No specific rule or fallback matched",
      "A specific rule or fallback for profile assignment",
      "Data contract",
    ];
  if (
    /missing|required field/i.test(i.message) &&
    !/reference/i.test(i.message)
  )
    return [
      field + " is missing",
      "Required element absent",
      "At least one populated element",
      "Source or FML · map only a verified value",
    ];
  if (/invalid (FHIR|calendar) date/i.test(i.message))
    return [
      field + " is not a valid date",
      "Invalid date · value hidden",
      "YYYY, YYYY-MM or YYYY-MM-DD with a valid calendar day",
      "Source or FML · preserve the original precision",
    ];
  if (/administrative gender/i.test(i.message))
    return [
      "Unrecognized gender code",
      "Code outside the allowed set",
      "male, female, other or unknown",
      "FML · approved code mapping",
    ];
  if (i.code === "FS1003" || i.message === "FS1003")
    return [
      "Unexpected field type",
      "Incompatible representation",
      "The declared FHIR type and cardinality",
      "FML · field structure",
    ];
  if (i.code === "FS1001" || i.message === "FS1001")
    return [
      "Unknown field",
      "Unrecognized property",
      "A field defined on this resource",
      "FML · target path",
    ];
  if (i.code === "FS1014" && i.message === "Profile value constraint failed")
    return [
      "Value constraint failed",
      "A constrained value failed validation",
      "A value allowed by the selected profile",
      "Profile or FML",
    ];
  return [
    /^FS\d+$/.test(i.message) ? "FHIR constraint failed" : i.message,
    "Check failed at " + field,
    "Meet the constraint at " + i.path,
    "Review source and validation rule",
  ];
}
function summarize(s: Scope) {
  const errors = s.issues.reduce(
    (n, i) => n + (i.severity === "error" ? i.count : 0),
    0
  );
  const warnings = s.issues.reduce(
    (n, i) => n + (i.severity === "warning" ? i.count : 0),
    0
  );
  const failed = s.failed;
  if (failed && s.checked)
    return (
      fmt(failed) +
      " of " +
      fmt(s.checked) +
      " failed · " +
      rate(failed, s.checked)
    );
  if (errors) return fmt(errors) + " error" + (errors === 1 ? "" : "s");
  if (warnings) return fmt(warnings) + " warning" + (warnings === 1 ? "" : "s");
  return s.checked
    ? fmt(s.checked) + " checked · Passed"
    : "No resources checked";
}
export function ValidationReview({
  result,
  matrix,
  initial,
  edit,
}: {
  result?: ProfileResult;
  matrix?: Matrix;
  initial?: Finding;
  edit?: () => void;
}) {
  const [choice, setChoice] = useState("");
  const scopes: Scope[] = result?.blocks?.length
    ? result.blocks
    : [
        {
          title: result ? "FHIR R4 + profiles" : "Source checks",
          kind: "summary",
          issues: matrix?.issues ?? result?.issues ?? [],
          checked: result?.checked ?? matrix?.checked ?? 0,
          failed: matrix?.affected,
          resources: [],
        },
      ];
  // Local links are checked by the matrix after profile validation.
  const links = matrix?.issues.filter(
    (i) => i.message === "No local match" && !i.code
  );
  const checks: Scope[] =
    result?.blocks?.length && links?.length
      ? [
          ...scopes,
          {
            kind: "summary",
            title: "Local references",
            issues: links,
            checked: matrix?.checked ?? 0,
            resources: [],
          },
        ]
      : scopes;
  const id = (s: Scope) => s.kind + s.title;
  const matches = (i: Finding) =>
    initial &&
    i.type === initial.type &&
    i.path === initial.path &&
    i.message === initial.message &&
    i.severity === initial.severity;
  const active =
    checks.find((s) => id(s) === choice) ??
    checks.find((s) => s.issues.some(matches)) ??
    checks.find((s) => s.issues.some((i) => i.severity === "error")) ??
    checks.find((s) => s.issues.length) ??
    scopes[0];
  return (
    <div className="vr">
      {checks.length > 1 && (
        <nav className="vr-blocks" aria-label="Validation checks">
          {checks.map((s) => {
            const errors = s.issues.some((i) => i.severity === "error");
            return (
              <button
                key={id(s)}
                aria-pressed={s === active}
                onClick={() => setChoice(id(s))}
              >
                <strong>
                  {s.title.replace(/^hl7\.fhir\.us\.core /, "US Core ")}
                </strong>
                <span
                  data-level={
                    errors
                      ? "error"
                      : s.issues.length
                      ? "warning"
                      : s.checked
                      ? "pass"
                      : ""
                  }
                >
                  {summarize(s)}
                </span>
                <span className="vr-track">
                  <i
                    style={{
                      width: s.checked
                        ? ((s.failed ?? 0) / s.checked) * 100 + "%"
                        : 0,
                    }}
                  />
                </span>
              </button>
            );
          })}
        </nav>
      )}
      <ScopeDetail
        key={id(active)}
        initial={active.issues.find(matches)}
        scope={active}
        result={result}
        edit={edit}
      />
    </div>
  );
}
function ScopeDetail({
  initial,
  scope: s,
  result,
  edit,
}: {
  initial?: Finding;
  scope: Scope;
  result?: ProfileResult;
  edit?: () => void;
}) {
  const byType = new Map<string, Finding[]>();
  for (const i of s.issues) {
    if (!byType.has(i.type)) byType.set(i.type, []);
    byType.get(i.type)!.push(i);
  }
  for (const list of byType.values())
    list.sort(
      (a, b) => a.severity.localeCompare(b.severity) || b.count - a.count
    );
  const types = [
    ...new Set([...byType.keys(), ...s.resources.map((r) => r.type)]),
  ].sort((a, b) => {
    const first = byType.get(a)?.[0],
      second = byType.get(b)?.[0];
    return (
      (first?.severity ?? "z").localeCompare(second?.severity ?? "z") ||
      (second?.count ?? 0) - (first?.count ?? 0)
    );
  });
  const [selection, pick] = useState(() => ({
    type: initial?.type ?? "",
    index: initial ? byType.get(initial.type)?.indexOf(initial) ?? 0 : 0,
  }));
  const type = types.includes(selection.type) ? selection.type : types[0];
  const items = byType.get(type) ?? [];
  const issue = items[selection.index] ?? items[0];
  const total = s.resources.find((r) => r.type === type)?.checked;
  if (!types.length) return <p>{summarize(s)}</p>;
  return (
    <div className="vr-body">
      <nav aria-label="Resources and their errors" className="vr-types">
        {types.map((t) => {
          const group = byType.get(t) ?? [];
          const res = s.resources.find((r) => r.type === t);
          const level = group[0]?.severity ?? "pass";
          const open = type === t;
          return (
            <div key={t}>
              <button
                className="vr-type"
                aria-expanded={open}
                onClick={() => pick({ type: t, index: 0 })}
              >
                {open ? <ChevronDown /> : <ChevronRight />}
                <strong>{t}</strong>
                <span data-level={level}>
                  {res?.failed
                    ? fmt(res.failed) + " failed"
                    : group.length
                    ? fmt(group.reduce((n, i) => n + i.count, 0)) + " findings"
                    : "Passed"}
                </span>
              </button>
              {open &&
                group.map((i, index) => (
                  <button
                    className="vr-item"
                    key={index}
                    aria-pressed={issue === i}
                    onClick={() => pick({ type: t, index })}
                  >
                    <span className="vr-dot" data-level={i.severity} />
                    <span>
                      {explain(i)[0]}
                      <small>{i.path}</small>
                    </span>
                    <b>× {fmt(i.count)}</b>
                  </button>
                ))}
            </div>
          );
        })}
      </nav>
      {issue ? (
        <Issue
          key={JSON.stringify([type, issue.path, issue.code, issue.message])}
          i={issue}
          total={total}
          scope={s}
          result={result}
          edit={edit}
        />
      ) : (
        <article>
          <strong>{type} passed</strong>
          <p>{fmt(total ?? 0)} checked · No findings in this check.</p>
        </article>
      )}
    </div>
  );
}
function Issue({
  i,
  total,
  scope,
  result,
  edit,
}: {
  i: Finding;
  total?: number;
  scope: Scope;
  result?: ProfileResult;
  edit?: () => void;
}) {
  const [title, found, expected, where] = explain(i);
  const rules = result?.routes.filter((r) => i.rules?.includes(r.id)) ?? [];
  const profiles = i.profiles
    ?.filter((p) => p !== "R4")
    .map((p) => p.split("/").at(-1));
  const ruleLabels = [...new Set(rules.map((r) => r.label))].join(" · ");
  const leaf = i.path.split(".").at(-1);
  const missing = i.message === "Required field is missing";
  return (
    <article>
      <div className="vr-path">
        <b data-level={i.severity}>{i.severity}</b>
        <code>{i.path}</code>
      </div>
      <h3>{title}</h3>
      <p>
        {total
          ? fmt(i.count) +
            " of " +
            fmt(total) +
            " " +
            i.type +
            " resources · " +
            rate(i.count, total)
          : fmt(i.count) + " occurrence" + (i.count === 1 ? "" : "s")}{" "}
        · {scope.title.replace(/^hl7\.fhir\.us\.core /, "US Core ")}
      </p>
      {ruleLabels && (
        <div className="vr-rules">
          <strong>
            {scope.kind === "routing" ? "Rules" : "Applied rules"}
          </strong>{" "}
          {ruleLabels}
        </div>
      )}
      <details>
        <summary>
          How this was checked {i.code && <code>{i.code}</code>}
        </summary>
        <ol>
          <li>
            {scope.kind === "base"
              ? "Apply base R4 validation to each resource."
              : scope.kind === "routing"
              ? "Evaluate the contract conditions for this resource type."
              : scope.title + " · " + i.type}
          </li>
          {rules.map((r) => (
            <li key={r.id}>
              {r.label} · {fmt(r.matched)} matched · {fmt(r.assigned)} assigned
            </li>
          ))}
          {!!profiles?.length && <li>{profiles.join(", ")}</li>}
          <li>
            {i.path} · {i.message}
          </li>
        </ol>
      </details>
      <div className="vr-compare">
        <div>
          <strong>Found</strong>
          {missing && <code>− {leaf}</code>}
          <span>{found}</span>
        </div>
        <div>
          <strong>Expected</strong>
          {missing && <code>+ {leaf} · required</code>}
          <span>{expected}</span>
        </div>
      </div>
      <div className="vr-fix">
        <strong>Where to fix it</strong>
        <span>{where}</span>
      </div>
      <p>{i.hint}</p>
      {edit && (scope.kind === "guide" || scope.kind === "routing") && (
        <button className="vr-edit" onClick={edit}>
          Review profile rules <ArrowRight />
        </button>
      )}
    </article>
  );
}
