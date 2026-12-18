import type { Finding, ValidationSnapshot } from "./validationStatus";
import type { ProfileIssue } from "./profileTypes";

function short(url: string) {
  return url.split("/").at(-1);
}

export function IssueDetails({ items }: { items: Finding[] }) {
  return (
    <div className="validation-findings">
      {items.map((item, i) => (
        <div key={i} data-severity={item.severity}>
          <strong>
            {item.path} × {item.count}
          </strong>
          <span>
            {item.severity} · {item.profile || "Routing"} · {item.message}
          </span>
          {item.hint && <small>{item.hint}</small>}
        </div>
      ))}
    </div>
  );
}

export function ProfileFindings({ issues }: { issues: ProfileIssue[] }) {
  return (
    <IssueDetails
      items={issues.map((i) => ({
        ...i,
        profile: i.profiles.map(short).join(", "),
      }))}
    />
  );
}

export function ValidationSummary({
  result,
  jump,
}: {
  result: ValidationSnapshot;
  jump?: (i: number) => void;
}) {
  const { base, resources: r } = result;
  const issues = [
    ...(base.findings || []).map((item) => ({ ...item, profile: "R4" })),
    ...result.findings.map((item) => ({
      ...item,
      profile: item.profile && short(item.profile),
    })),
  ].sort((a, b) => a.severity.localeCompare(b.severity));
  return (
    <div className="input-validation">
      <strong>{result.output ? "Output" : "Input"} · FHIR R4</strong>
      <div>
        {base.checked} checked · {base.affected} failed · {base.warnings}{" "}
        warnings
      </div>
      {!!result.routes.length && (
        <>
          <strong>IG · {r.checked} checked</strong>
          <div>
            {r.checked - r.failed} passed · {r.failed} failed · {r.unmatched}{" "}
            unmatched · {r.conflicts} conflicts
          </div>
          {result.routes.map((row, i) => (
            <button key={i} disabled={!jump} onClick={() => jump?.(i)}>
              <span title={row.profile}>{short(row.profile)}</span>
              <b data-bad={row.failed > 0}>
                {row.assigned
                  ? row.failed + "/" + row.assigned + " failed"
                  : "Not applied"}
              </b>
            </button>
          ))}
        </>
      )}
      <IssueDetails items={issues} />
      {!result.output && (
        <small>Source snapshot · Check output separately</small>
      )}
    </div>
  );
}
