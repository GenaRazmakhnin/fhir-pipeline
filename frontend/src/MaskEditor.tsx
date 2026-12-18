import { useEffect, useRef, useMemo, useState } from "react";
import {
  ShieldCheck,
  X,
  ChevronDown,
  ChevronRight,
  ArrowRight,
} from "lucide-react";
import { maskGroups, previewMask } from "./maskPreview";
import { completeness, type Group } from "./completeness";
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
  snapshotGroups?: Group[];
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
const off = preset("off", []);
export default function Mask({
  input,
  snapshotGroups,
  config = off,
  onChange,
  report,
}: Props) {
  const groups = useMemo(
    () => maskGroups(snapshotGroups ?? completeness(input)),
    [input, snapshotGroups]
  );
  const modal = useRef<HTMLDialogElement>(null);
  const [open, show] = useState(false);
  const [collapsed, collapse] = useState(new Set<string>());
  const [preview, display] =
    useState<Awaited<ReturnType<typeof previewMask>>>();
  const [selected, select] = useState("");
  const [filter, search] = useState("");
  const group =
    groups.find((g) => g.type === selected) ??
    groups.find((g) => g.type === "Patient") ??
    groups.find((g) => g.type !== "Bundle") ??
    groups[0];
  useEffect(() => {
    if (!open || !group) return;
    let active = true;
    display(undefined);
    previewMask(group, config).then((result) => {
      if (active) display(result);
    });
    return () => {
      active = false;
    };
  }, [group, config, open]);
  if (!group)
    return <p>Run the previous block to choose which fields to mask.</p>;
  const fields = group.fields;
  const all = groups.flatMap((g) => g.fields.map((f) => g.type + "." + f.path));
  const parents = new Set<string>();
  const byPath = new Map(fields.map((f) => [f.path, f]));
  for (const { path } of fields) {
    for (
      let dot = path.indexOf(".");
      dot >= 0;
      dot = path.indexOf(".", dot + 1)
    ) {
      parents.add(path.slice(0, dot));
    }
  }
  const tree = fields
    .map(({ path, present }) => {
      const field = group.type + "." + path;
      let parent;
      for (
        let dot = path.indexOf(".");
        dot >= 0;
        dot = path.indexOf(".", dot + 1)
      ) {
        const key = path.slice(0, dot);
        if (config.rules[group.type + "." + key]) {
          parent = byPath.get(key);
          break;
        }
      }
      const linked = linkField(path);
      const action = parent
        ? config.rules[group.type + "." + parent.path]
        : linked && config.linkIds
        ? "token"
        : config.rules[field];
      const branch = parents.has(path);
      return {
        path,
        field,
        action,
        linked,
        parent,
        branch,
        pct: +((100 * present) / group.total).toFixed(1),
      };
    })
    .filter((row) =>
      row.path.toLowerCase().includes(filter.trim().toLowerCase())
    );
  const rows = tree.filter(
    (row) =>
      filter || !Array.from(collapsed).some((p) => row.path.startsWith(p + "."))
  );
  function change(field: string, action: string) {
    const rules = { ...config.rules };
    if (!action) delete rules[field];
    else rules[field] = action as Action;
    onChange({ ...config, rules });
  }
  const controls = (
    <>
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
          (a) => a === "token" || a === "synthetic"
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
    </>
  );
  return (
    <div className="mask-editor">
      <button
        className="primary mask-open"
        onClick={() => {
          show(true);
          modal.current?.showModal();
        }}
      >
        Privacy preview <ArrowRight size={15} />
      </button>
      <p>
        {snapshotGroups ? "Snapshot · " : ""}
        {groups.length} types · {Object.keys(config.rules).length} field rules ·
        linked IDs {config.linkIds ? "on" : "off"}
      </p>
      {controls}
      <dialog
        ref={modal}
        className="privacy-board"
        aria-label="Privacy preview"
        onClose={() => show(false)}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="privacy-head">
          <strong>Privacy preview</strong>
          <span>Synthetic examples only</span>
          <button
            aria-label="Close privacy preview"
            onClick={() => modal.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        <div className="privacy-grid">
          <div className="privacy-options">
            {controls}
            <p>
              Each click updates the draft immediately. Select a value to toggle
              removal. IDs and references switch together.
            </p>
            <p>
              Only populated, addressable paths are shown. Examples illustrate
              individual fields and are not valid test resources.
            </p>
          </div>
          <div className="privacy-main">
            <div className="mask-filters">
              <select
                aria-label="Resource type"
                value={group.type}
                onChange={(e) => {
                  select(e.target.value);
                  search("");
                  collapse(new Set());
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
            <div className="privacy-scroll" key={group.type}>
              <div className="privacy-row privacy-heading">
                <span>Field</span>
                <span>Filled</span>
                <span>Before</span>
                <span>Strategy</span>
                <span>After</span>
              </div>
              {rows.map(
                ({ path, field, action, linked, parent, branch, pct }) => {
                  const example = preview?.get(path);
                  const parts = path.split(".");
                  function toggle() {
                    if (parent) return;
                    if (linked)
                      onChange({ ...config, linkIds: !config.linkIds });
                    else change(field, action ? "" : "remove");
                  }
                  return (
                    <div
                      key={field}
                      className="privacy-row"
                      data-masked={!!action}
                    >
                      <button
                        className="privacy-name"
                        title={path}
                        style={{
                          paddingLeft: Math.min(5, parts.length - 1) * 12,
                        }}
                        aria-expanded={
                          branch ? !collapsed.has(path) : undefined
                        }
                        onClick={() => {
                          if (!branch) return toggle();
                          const next = new Set(collapsed);
                          if (next.has(path)) next.delete(path);
                          else next.add(path);
                          collapse(next);
                        }}
                      >
                        {branch ? (
                          collapsed.has(path) ? (
                            <ChevronRight size={15} />
                          ) : (
                            <ChevronDown size={15} />
                          )
                        ) : (
                          <span className="privacy-dot" />
                        )}
                        {filter ? path : parts.at(-1)}
                      </button>
                      <span>{pct}%</span>
                      <button
                        disabled={!!parent}
                        aria-label={"Toggle mask for " + field}
                        onClick={toggle}
                      >
                        {example?.before ?? "…"}
                      </button>
                      {parent ? (
                        <span title={parent.path}>Via parent</span>
                      ) : linked ? (
                        <button onClick={toggle}>
                          {config.linkIds ? "Linked token" : "Keep ID"}
                        </button>
                      ) : (
                        <select
                          aria-label={field}
                          value={action ?? ""}
                          onChange={(e) => change(field, e.target.value)}
                        >
                          <option value="">Keep</option>
                          {Object.entries(labels)
                            .filter(
                              ([key]) =>
                                !branch || key === "remove" || key === action
                            )
                            .map(([key, label]) => (
                              <option key={key} value={key}>
                                {label}
                              </option>
                            ))}
                        </select>
                      )}
                      <button
                        disabled={!!parent}
                        aria-label={"Change mask for " + field}
                        title={example?.after}
                        className="privacy-result"
                        onClick={toggle}
                      >
                        {example ? example.after ?? "Removed" : "…"}
                      </button>
                    </div>
                  );
                }
              )}
              {!rows.length && (
                <p>
                  No populated fields match. Choose another type or clear the
                  filter.
                </p>
              )}
            </div>
            <div className="privacy-caption">
              {tree.filter((r) => r.action).length} of {tree.length} paths
              masked · {group.total.toLocaleString()} records in source
            </div>
          </div>
        </div>
      </dialog>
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
