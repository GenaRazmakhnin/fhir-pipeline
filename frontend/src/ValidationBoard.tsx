import { useState } from "react";
import { category } from "./validationMatrix";
import type { Finding, ValidationSnapshot } from "./validationStatus";
import "./validationBoard.css";

type Counts = Record<string, [number, number]>;
type Section = {
  label: string;
  types: Counts;
  items: Finding[];
  routing?: boolean;
};

export function ValidationBoard({
  result,
  jump,
}: {
  result: ValidationSnapshot;
  jump?: (index: number) => void;
}) {
  const { base, resources, owners = {}, guides = {} } = result;
  const [selected, select] = useState("");
  const sections: Section[] = [
    {
      label: "FHIR " + (base.fhirVersion ?? "R4") + " · Base",
      types: base.byType ?? {},
      items: base.findings ?? [],
    },
  ];
  const guideFor = (url: string) => owners[url] ?? "Local profiles";
  const names = new Set([
    ...Object.keys(guides),
    ...result.findings.flatMap((i) => (i.profile ? [guideFor(i.profile)] : [])),
  ]);
  for (const label of names)
    sections.push({
      label,
      types: guides[label] ?? {},
      items: result.findings.filter(
        (i) => i.profile && guideFor(i.profile) === label
      ),
    });
  const routing = result.findings.filter((i) => !i.profile);
  if (routing.length || resources.unmatched || resources.conflicts)
    sections.push({
      label: "Profile routing",
      types: {},
      items: routing,
      routing: true,
    });
  const all: Section = {
    label: "All findings",
    types: {},
    items: sections.flatMap((s) =>
      s.items.map((i) => ({ ...i, scope: s.label }))
    ),
  };
  const current = sections.find((s) => s.label === selected) ?? all;
  const types = new Set([
    ...Object.keys(current.types),
    ...current.items.map((i) => i.path.split(".")[0]),
  ]);
  return (
    <div className="guide-board">
      <strong>
        {result.output ? "Output" : "Input"} · {base.errors + result.errors}{" "}
        errors · {base.warnings + result.warnings} warnings · {base.checked}{" "}
        checked
      </strong>
      <div className="guide-cards">
        {sections.map((section) => {
          const [n, bad] = Object.values(section.types).reduce(
            ([n, b], [x, y]) => [n + x, b + y],
            [0, 0]
          );
          return (
            <button
              type="button"
              key={section.label}
              aria-pressed={section === current}
              onClick={() => select(section.label)}
            >
              <span>{section.label}</span>
              {section.routing ? (
                <b>
                  {resources.unmatched} unmatched · {resources.conflicts}{" "}
                  conflicts
                </b>
              ) : n ? (
                <>
                  <b data-fail={bad > 0}>
                    {Number(((100 * bad) / n).toFixed(1))}% failed
                  </b>
                  <small>
                    {bad} of {n} resources
                  </small>
                </>
              ) : (
                <small>Not applied</small>
              )}
            </button>
          );
        })}
      </div>
      <div key={current.label}>
        <button
          className="guide-all"
          aria-pressed={current === all}
          onClick={() => select("")}
        >
          All findings
        </button>{" "}
        {current !== all && <strong> / {current.label}</strong>}
        {[...types].map((type) => {
          const counts = current.types[type];
          const issues = current.items
            .filter((i) => i.path.split(".")[0] === type)
            .sort((a, b) => a.severity.localeCompare(b.severity));
          return (
            <details key={type} open={types.size <= 3}>
              <summary>
                {type}{" "}
                {counts && (
                  <span>
                    · {counts[1]} of {counts[0]} failed
                  </span>
                )}
              </summary>
              {issues.map((issue, i) => (
                <details
                  className="guide-issue"
                  data-level={issue.severity}
                  key={i}
                >
                  <summary>
                    {issue.path} <b>× {issue.count}</b>
                    <small>
                      {"scope" in issue ? String(issue.scope) + " · " : ""}
                      {issue.severity} · {category(issue.message)} ·{" "}
                      {issue.message}
                    </small>
                  </summary>
                  <p>{issue.hint}</p>
                  {issue.profile && <code>{issue.profile}</code>}
                  {result.routes.map((route, index) =>
                    route.profile === issue.profile && route.expression ? (
                      <div key={index}>
                        FHIRPath route<code>{route.expression}</code>
                      </div>
                    ) : null
                  )}
                </details>
              ))}
              {!issues.length && <small>No findings</small>}
            </details>
          );
        })}
      </div>
      {!!result.routes.length && (
        <details>
          <summary>
            Profile assignments · {resources.checked} checked ·{" "}
            {resources.failed} failed
          </summary>
          {result.routes.map((r, i) => (
            <div className="guide-rule" key={i}>
              <button disabled={!jump} onClick={() => jump?.(i)}>
                {r.profile.split("/").at(-1)} ·{" "}
                {r.assigned
                  ? r.failed + " / " + r.assigned + " failed"
                  : "Not applied"}
              </button>
              {r.expression && <code>{r.expression}</code>}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
