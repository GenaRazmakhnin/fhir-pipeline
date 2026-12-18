import { PathEditor } from "./PathEditor";
import { Plus, Trash2 } from "lucide-react";
import type { Policy, ProfileResult } from "./profileTypes";

export function ConditionLibrary({
  draft,
  update,
  result,
  disabled,
  openRule,
}: {
  draft: Policy;
  update: (next: Partial<Policy>) => void;
  result?: ProfileResult;
  disabled?: boolean;
  openRule: (id: string) => void;
}) {
  const conditions = draft.conditions ?? [];
  return (
    <>
      <div className="pe-card pe-row">
        <div className="pe-grow">
          <h3>FHIRPath library</h3>
          <small>
            Share one predicate across profile rules and FML guards. Use only
            non-sensitive constants. Renaming updates linked profile rules.
            Update FML references separately.
          </small>
        </div>
        <button
          className="primary"
          onClick={() => {
            let n = conditions.length + 1;
            while (conditions.some((c) => c.name === "Condition" + n)) n++;
            update({
              conditions: [
                ...conditions,
                { name: "Condition" + n, expression: "" },
              ],
            });
          }}
        >
          <Plus />
          New condition
        </button>
      </div>
      {conditions.map(({ name, expression }, i) => {
        const linked = draft.rules.filter((r) => r.condition === name);
        const change = (newName: string, value: string) =>
          update({
            conditions: conditions.map((c, j) =>
              i === j ? { name: newName, expression: value } : c
            ),
            rules: draft.rules.map((r) =>
              r.condition === name
                ? { ...r, condition: newName, expression: value }
                : r
            ),
          });
        return (
          <div className="pe-card" key={i}>
            <div className="pe-row">
              <label className="pe-cell pe-grow">
                Name
                <input
                  value={name}
                  maxLength={64}
                  spellCheck={false}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (!conditions.some((c, j) => j !== i && c.name === next))
                      change(next, expression);
                  }}
                />
              </label>
              <code>where (@condition({name}))</code>
              <button
                aria-label={"Remove " + name}
                disabled={!!linked.length}
                title={
                  linked.length
                    ? "Unlink profile rules first"
                    : "Remove condition"
                }
                onClick={() =>
                  update({ conditions: conditions.filter((_, j) => j !== i) })
                }
              >
                <Trash2 />
              </button>
            </div>
            <div className="pe-cell pe-expression">
              FHIRPath
              <PathEditor
                disabled={disabled}
                value={expression}
                resource={linked[0]?.type ?? ""}
                onChange={(v) => change(name, v)}
              />
            </div>
            <div className="pe-row">
              <small>{linked.length} linked rules</small>
              {linked.map((r) => {
                const stat = result?.routes.find((s) => s.id === r.id);
                return (
                  <button
                    className="minor"
                    key={r.id}
                    onClick={() => openRule(r.id)}
                  >
                    {r.label}
                    {!r.enabled
                      ? " · off"
                      : stat
                      ? " · " + stat.matched + " matched"
                      : ""}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </>
  );
}
