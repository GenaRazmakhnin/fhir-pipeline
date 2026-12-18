import { useEffect, useState } from "react";
import { grouped, delta } from "./audit";
import { validate } from "./engine";
import { inventory, request } from "./inventory";
import type { Report } from "./runtime";
import "./diagnostics.css";

type FileSummary = {
  path: string;
  error?: string;
  resourceTypes: Record<string, number>;
};
type Check = {
  name: string;
  status: string;
  rows: ReturnType<typeof grouped>;
  bad: boolean;
};
export function DirectoryChecks({
  files,
  choose,
}: {
  files: FileSummary[];
  choose: (path: string) => void;
}) {
  const [checks, set] = useState<Check[]>([]);
  useEffect(() => {
    let cancelled = false;
    set([]);
    async function scan() {
      for (const file of files) {
        if (cancelled) return;
        const result: Check = {
          name: file.path,
          status: file.error || "JSON · map first",
          rows: [],
          bad: !!file.error,
        };
        if (!file.error && Object.keys(file.resourceTypes).length) {
          try {
            const input = await request(
              "sources/file?path=" + encodeURIComponent(file.path),
            );
            if (cancelled) return;
            if (inventory(input).fhir) {
              const report = await validate(input);
              result.rows = grouped(report);
              result.bad = !report.valid;
              result.status = report.issues.length
                ? report.issues.length +
                  (report.issues.length === 1 ? " finding" : " findings")
                : report.checked.toLocaleString() + " checked";
            }
          } catch {
            result.status = "Check unavailable";
            result.bad = true;
          }
        }
        if (cancelled) return;
        set((old) => [...old, result]);
      }
    }
    void scan();
    return () => {
      cancelled = true;
    };
  }, [files]);
  return (
    <div className="checklist">
      <b>Source checks · R4</b>
      <p>
        {checks.length}/{files.length} files scanned ·{" "}
        {checks.filter((c) => c.bad).length} flagged
      </p>
      {[...checks]
        .sort((a, b) => Number(b.bad) - Number(a.bad))
        .map((c) => (
          <details key={c.name} open={c.bad || undefined}>
            <summary>
              {c.name} <span className={c.bad ? "flag" : ""}>{c.status}</span>
            </summary>
            {c.rows.map((row, i) => (
              <div key={i} className="finding">
                <b>
                  {row.path} × {row.count}
                </b>
                <div>{row.message}</div>
                <small>{row.hint}</small>
              </div>
            ))}
            {!files.find((f) => f.path === c.name)?.error && (
              <button className="minor" onClick={() => choose(c.name)}>
                Select for mapping
              </button>
            )}
          </details>
        ))}
    </div>
  );
}

export function Comparison({
  before,
  after,
  label,
}: {
  before: Report;
  after: Report;
  label: string;
}) {
  const rows = delta(before, after);
  if (!rows.length) return null;
  return (
    <div className="checklist">
      <b>{label}</b>
      {rows.map((d, i) => (
        <div className="finding" key={i}>
          <span
            className={
              d.after > d.before ? "flag" : d.after === 0 ? "resolved" : ""
            }
          >
            {d.before} → {d.after}
          </span>
          <b>{d.path}</b>
          <div>
            {d.message} · {d.severity}
          </div>
          <small>
            {d.after === 0
              ? "No longer detected. Verify the field was preserved."
              : d.hint}
          </small>
        </div>
      ))}
    </div>
  );
}
