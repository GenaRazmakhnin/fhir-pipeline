import { useRef } from "react";
import { ValidationBoard } from "./ValidationBoard";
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
  compact,
  jump,
}: {
  result: ValidationSnapshot;
  compact?: boolean;
  jump?: (i: number) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const { base, resources: r } = result;
  if (base.byType && result.guides)
    return (
      <div className="validation-brief">
        <button type="button" onClick={() => modal.current?.showModal()}>
          <b>Validation details ↗</b>
          {!compact && (
            <>
              <span>
                {base.checked} checked · {base.errors + result.errors} errors ·{" "}
                {base.warnings + result.warnings} warnings
              </span>
              <small>{result.source?.path}</small>
            </>
          )}
        </button>
        <dialog
          aria-label="Validation details"
          className="validation-dialog"
          ref={modal}
        >
          <div className="validation-title">
            <strong>Validation details</strong>
            <button onClick={() => modal.current?.close()}>Close</button>
          </div>
          {result.source && (
            <div className="validation-file">
              <b>{result.source.path}</b> · Snapshot #{result.source.snapshot} ·
              Pipeline v{result.source.revision}
            </div>
          )}
          <ValidationBoard
            result={result}
            jump={
              jump
                ? (i) => {
                    modal.current?.close();
                    jump(i);
                  }
                : undefined
            }
          />
        </dialog>
      </div>
    );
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
