import { delta } from "./audit";
import type { Report } from "./runtime";
import "./diagnostics.css";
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
