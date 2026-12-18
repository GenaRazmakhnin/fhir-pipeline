import { useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { completeness } from "./completeness";
import {
  linkField,
  preset,
  type Action,
  type MaskConfig,
  type MaskReport,
} from "./mask";
import "./mask.css";

type Props = {
  input: unknown;
  config?: MaskConfig;
  onChange: (c: MaskConfig) => void;
  report?: MaskReport;
};
const labels = {
  remove: "Remove",
  shift: "Shift date",
  token: "Tokenize",
  synthetic: "Alias",
};
const placeholders = {
  remove: "<removed>",
  token: "<token>",
  synthetic: "<alias>",
  shift: "<shifted date>",
};
export default function Mask({
  input,
  config = preset("off", []),
  onChange,
  report,
}: Props) {
  const groups = useMemo(() => completeness(input), [input]);
  const [selected, select] = useState("");
  const [filter, search] = useState("");
  const group =
    groups.find((g) => g.type === selected) ??
    groups.find((g) => g.type === "Patient") ??
    groups[0];
  if (!group)
    return <p>Run the previous block to choose which fields to mask.</p>;
  const fields = group.fields.filter((f) => f.present);
  const all = groups.flatMap((g) =>
    g.fields.filter((f) => f.present).map((f) => g.type + "." + f.path),
  );
  const rows = fields
    .map(({ path, present }) => {
      const field = group.type + "." + path;
      const parent = fields.find(
        (f) =>
          path.startsWith(f.path + ".") &&
          config.rules[group.type + "." + f.path],
      );
      const linked = linkField(path);
      const action = parent
        ? config.rules[group.type + "." + parent.path]
        : linked && config.linkIds
          ? "token"
          : config.rules[field];
      const branch = fields.some((f) => f.path.startsWith(path + "."));
      return {
        path,
        field,
        action,
        linked,
        parent,
        branch,
        pct: Math.round((100 * present) / group.total),
      };
    })
    .filter((row) =>
      row.path.toLowerCase().includes(filter.trim().toLowerCase()),
    );
  function change(field: string, action: string) {
    const rules = { ...config.rules };
    if (!action) delete rules[field];
    else rules[field] = action as Action;
    onChange({ ...config, rules });
  }
  return (
    <div className="mask-editor">
      <h3>
        <ShieldCheck size={16} /> Masking policy
      </h3>
      <div className="mask-presets">
        <button
          className="minor"
          onClick={() => onChange(preset("pseudonymize", all))}
        >
          Pseudonymize
        </button>
        <button
          className="minor"
          onClick={() => onChange(preset("minimize", all))}
        >
          Minimize
        </button>
        <button className="minor" onClick={() => onChange(preset("off", []))}>
          Reset
        </button>
      </div>
      <p>
        Presets replace rules across all resource types. Review free text and
        extensions separately. Masking does not guarantee anonymity.
      </p>
      <label className="mask-link">
        <input
          type="checkbox"
          checked={config.linkIds}
          onChange={(e) => onChange({ ...config, linkIds: e.target.checked })}
        />{" "}
        Tokenize IDs, references and Bundle full URLs together
      </label>
      {(config.linkIds ||
        Object.values(config.rules).some(
          (a) => a === "token" || a === "synthetic",
        )) && (
        <p>Tokens and aliases stay consistent until you reload this tab.</p>
      )}
      {Object.values(config.rules).includes("shift") && (
        <>
          <label className="mask-link">
            Shift dates by{" "}
            <select
              value={config.shiftDays}
              onChange={(e) =>
                onChange({ ...config, shiftDays: Number(e.target.value) })
              }
            >
              {[-90, -28, -7, 7, 28, 90].map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </label>
          <p>Partial or unsupported dates will be removed.</p>
        </>
      )}
      <h3>Field coverage &amp; mask preview</h3>
      <div className="mask-filters">
        <select
          aria-label="Resource type"
          value={group.type}
          onChange={(e) => {
            select(e.target.value);
            search("");
          }}
        >
          {groups.map((g) => (
            <option key={g.type} value={g.type}>
              {g.type} · {g.total.toLocaleString()}
            </option>
          ))}
        </select>
        <input
          aria-label="Filter fields"
          placeholder="Filter fields…"
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div className="mask-list">
        {rows.map(({ path, field, action, linked, parent, branch, pct }) => (
          <div key={field} className={action ? "masked" : ""}>
            <code>{path}</code>
            <small>{pct}%</small>
            {parent ? (
              <span title={parent.path}>Via parent</span>
            ) : linked ? (
              <span>{config.linkIds ? "Linked token" : "Keep ID"}</span>
            ) : (
              <select
                aria-label={field}
                value={action ?? ""}
                onChange={(e) => change(field, e.target.value)}
              >
                <option value="">Keep</option>
                {Object.entries(labels)
                  .filter(([key]) => !branch || key === "remove")
                  .map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
              </select>
            )}
          </div>
        ))}
        {!rows.length && <p>No matching fields.</p>}
      </div>
      <details className="mask-shape">
        <summary>Preview {group.type} paths without values</summary>
        <pre>
          {JSON.stringify(
            Object.fromEntries(
              rows
                .filter((r) => !r.parent && (!r.branch || r.action))
                .map((r) => [r.path, placeholders[r.action] ?? "<unchanged>"]),
            ),
            null,
            2,
          )}
        </pre>
      </details>
      {report && (
        <>
          <h3>Last run · {report.changed.toLocaleString()} changes</h3>
          {report.invalidDates > 0 && (
            <p className="bad">
              {report.invalidDates} unsupported dates removed.
            </p>
          )}
          {report.details.map((d) => (
            <div className="line" key={d.field + d.action}>
              <code>{d.field}</code>
              <span>
                {labels[d.action]} × {d.count.toLocaleString()}
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
