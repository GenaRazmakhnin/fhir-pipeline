import { contractResources, ruleDescription } from "./contractBoardModel";
import { useState, type ReactNode } from "react";
import { Plus, Check, Undo2, ArrowRight } from "lucide-react";
import type { Group } from "./completeness";
import type {
  Policy,
  ProfileInfo,
  ProfileResult,
  Decision,
} from "./profileTypes";
import { PathEditor } from "./PathEditor";
import "./contractBoard.css";

type Props = {
  groups: Group[];
  policy: Policy;
  profiles: ProfileInfo[];
  suggestions: Decision[];
  serverResult?: import("./validationStatus").ValidationSnapshot;
  result?: ProfileResult;
  locked: boolean;
  linked: boolean;
  attach: () => void;
  upload: ReactNode;
  useLinked: () => void;
  add: (profile: ProfileInfo) => void;
  update: (change: Partial<Policy>) => void;
  advanced: () => void;
  fields: (type: string) => void;
  simulate: () => void;
};
export function ContractBoard({
  groups,
  policy,
  profiles,
  suggestions,
  serverResult,
  result,
  locked,
  linked,
  attach,
  upload,
  useLinked,
  add,
  update,
  advanced,
  fields,
  simulate,
}: Props) {
  const [editing, edit] = useState("");
  const [selected, selectType] = useState("");
  const owners = new Map(
    policy.packages.flatMap((pkg) =>
      pkg.profiles.map((p) => [p.url, pkg] as const)
    )
  );
  const resources = contractResources(groups, policy, result);
  const activeType = resources.some((r) => r.type === selected) ? selected : "";
  const remaining = resources.filter((r) => r.state === "needs").length;
  function patch(rule: Decision, changes: Partial<Decision>) {
    update({
      rules: policy.rules.map((r) => (r === rule ? { ...r, ...changes } : r)),
    });
  }
  return (
    <div className="cb-wrap">
      <div className="cb-tools">
        <div className="cb-guides">
          <span>Guides in use</span>
          {policy.packages.map((pkg) => (
            <button
              key={pkg.hash}
              onClick={advanced}
              title="Manage attached guides"
            >
              <Check size={14} />
              {pkg.name} {pkg.version}
            </button>
          ))}
          {linked && (
            <button disabled={locked} onClick={useLinked}>
              <Plus />
              Use linked IG
            </button>
          )}
          <button
            className="cb-attach"
            aria-expanded={!!upload}
            disabled={locked}
            onClick={attach}
          >
            {upload ? (
              "Cancel"
            ) : (
              <>
                <Plus /> Add IG
              </>
            )}
          </button>
        </div>
        {policy.rules.some((r) => r.enabled) && (
          <div className="cb-mode">
            <span>On overlap</span>
            <div>
              {(["unique", "first", "collect"] as const).map((mode, i) => (
                <button
                  key={mode}
                  disabled={locked}
                  aria-pressed={policy.mode === mode}
                  onClick={() => update({ mode })}
                >
                  {["Report error", "Use the first", "Apply all"][i]}
                </button>
              ))}
            </div>
            <label>
              <input
                type="checkbox"
                disabled={locked}
                checked={policy.strict}
                onChange={(e) => update({ strict: e.target.checked })}
              />{" "}
              Require a match
            </label>
          </div>
        )}
      </div>
      {upload}
      {!!policy.rules.length && (
        <div className="cb-explain">
          <details>
            <summary>FHIRPath selects the profile · The IG defines its checks</summary>
            <p>
              Studio suggests templates for some US Core profiles. Otherwise a
              new rule starts with all resources of this type. You or an MCP
              client can set the expression. Studio does not copy profile
              invariants into routing rules.
            </p>
            <p>
              Library conditions are shared. Editing a copy here detaches this
              rule. Inline conditions affect one row.
            </p>
            <p>
              Common rules always apply when matched. Specific rules compete by
              the overlap setting. Fallback runs only if no specific rule
              matches. Require a match makes a missing specific or fallback
              selection an error.
            </p>
            <p>
              Validate evaluates the rules again after mapping. Matched counts
              true conditions, assigned counts selections after overlap
              handling, and failed counts resources rejected by that profile.
            </p>
          </details>
        </div>
      )}
      {resources.length > 0 && (
        <div className="cb-index">
          <nav aria-label="Resource types">
            {resources.length > 1 && (
              <button aria-pressed={!activeType} onClick={() => selectType("")}>
                All
              </button>
            )}
            {resources.map(({ type, state }) => (
              <button
                key={type}
                data-tone={state}
                aria-pressed={activeType === type}
                onClick={() => selectType(activeType === type ? "" : type)}
              >
                {type}
              </button>
            ))}
          </nav>
          <span
            className="cb-count"
            data-tone={remaining ? "needs" : "defined"}
          >
            {remaining
              ? remaining + " of " + resources.length + " to review"
              : policy.rules.some((r) => r.enabled)
              ? "Rules configured"
              : "Base R4 only"}
          </span>
        </div>
      )}
      {!resources.length && (
        <div className="cb-empty">
          <strong>No resource types yet</strong>
          <p>Load a source or choose a profile from a guide to start.</p>
          <button onClick={advanced}>
            Browse guides <ArrowRight />
          </button>
        </div>
      )}
      {resources.map(({ type, group, rules, state, label, stats }) => {
        if (activeType && activeType !== type) return null;
        const available = profiles.filter(
          (p) => p.type === type && !rules.some((r) => r.profile === p.url)
        );
        return (
          <section
            className={
              "cb-group" +
              (!rules.length && !available.length ? " cb-simple" : "")
            }
            data-tone={state}
            key={type}
          >
            <div className="cb-resource">
              <h3>{type}</h3>
              <span>
                {group
                  ? group.total.toLocaleString() +
                    (group.total === 1 ? " resource" : " resources")
                  : "No input"}
              </span>
              <b>{label}</b>
              {group && (
                <button onClick={() => fields(type)}>
                  Fields · {group.fields.length} <ArrowRight />
                </button>
              )}
            </div>
            <div className="cb-rows">
              {!rules.some((r) => r.enabled) && (
                <p className="cb-base">
                  {type === "JSON"
                    ? "Choose fields to keep before mapping to FHIR."
                    : "No profile selected. Validate against FHIR R4."}
                </p>
              )}
              {rules.map((rule) => {
                const pkg = owners.get(rule.profile);
                const route = result?.routes.find((r) => r.id === rule.id);
                const suggested = suggestions.find(
                  (r) => r.profile === rule.profile
                );
                const expression = rule.condition
                  ? policy.conditions?.find((c) => c.name === rule.condition)
                      ?.expression ?? ""
                  : rule.expression;
                const { source, when } = ruleDescription(
                  rule.condition,
                  expression,
                  suggested?.expression
                );
                const saved = serverResult?.routes.find(
                  (s) =>
                    s.id === rule.id &&
                    s.profile === rule.profile &&
                    s.expression === expression
                );
                const profile = profiles.find((p) => p.url === rule.profile);
                const all = expression.trim() === "true" && !rule.condition;
                return rule.enabled ? (
                  <div
                    className="cb-row"
                    key={rule.id}
                    data-overlap={
                      policy.mode === "unique" &&
                      stats?.overlapRules.includes(rule.id)
                    }
                  >
                    <div className="cb-name">
                      <strong title={rule.profile}>{rule.label}</strong>
                      <small>
                        Validate against{" "}
                        {profile?.name ?? rule.profile.split("/").at(-1)}
                      </small>
                      <small>
                        {pkg ? pkg.name + " " + pkg.version : "Local profile"}
                        {rule.group !== "specific" ? " · " + rule.group : ""}
                      </small>
                    </div>
                    <div className="cb-expr">
                      <div className="cb-origin">
                        <b>{when}</b>
                        <small>{source}</small>
                      </div>
                      {all && editing !== rule.id ? (
                        <button disabled={locked} onClick={() => edit(rule.id)}>
                          Every {type} · Add condition
                        </button>
                      ) : rule.condition && editing !== rule.id ? (
                        <>
                          <details><summary>FHIRPath</summary><code>{expression}</code></details>
                          <button
                            title="Editing creates an inline rule without changing the shared condition"
                            disabled={locked}
                            onClick={() => {
                              edit(rule.id);
                            }}
                          >
                            Edit a local copy
                          </button>
                        </>
                      ) : (
                        <>
                          <PathEditor
                            value={expression}
                            disabled={locked}
                            resource={type}
                            onChange={(expression) =>
                              patch(rule, { expression, condition: undefined })
                            }
                          />
                          <div className="cb-hints">
                            {!expression.trim() && <span>Needs a rule</span>}
                            {suggested &&
                              suggested.expression !== expression && (
                                <button
                                  disabled={locked}
                                  onClick={() =>
                                    patch(rule, {
                                      expression: suggested.expression,
                                      condition: undefined,
                                    })
                                  }
                                >
                                  Use Studio preset
                                </button>
                              )}
                            {!all && (
                              <button
                                disabled={locked}
                                onClick={() => {
                                  edit("");
                                  patch(rule, {
                                    expression: "true",
                                    condition: undefined,
                                  });
                                }}
                              >
                                Apply to all
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                    <div className="cb-end">
                      {!route && saved && (
                        <div className="cb-stats">
                          <b>{serverResult?.output ? "Output" : "Input"}</b>
                          {saved.matched !== undefined && (
                            <span>{saved.matched} matched</span>
                          )}
                          <span>{saved.assigned} assigned</span>
                          <span data-bad={!!saved.failed}>
                            {saved.failed} failed
                          </span>
                          {saved.inputAssigned !== undefined &&
                            saved.inputAssigned !== saved.assigned && (
                              <small>
                                Input · {saved.inputAssigned} assigned
                              </small>
                            )}
                        </div>
                      )}
                      {route && (
                        <span title="Assigned after resolving overlaps">
                          {route.matched} matched
                          <br />
                          {route.assigned.toLocaleString()} assigned
                          <br />
                          {route.failed} failed
                          {policy.mode === "unique" &&
                            stats?.overlapRules.includes(rule.id) && (
                              <b>Overlap</b>
                            )}
                        </span>
                      )}
                      <button
                        disabled={locked}
                        aria-label={"Skip " + rule.label}
                        onClick={() =>
                          patch(rule, {
                            enabled: false,
                          })
                        }
                      >
                        Skip
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="cb-skipped" key={rule.id}>
                    <s>{rule.label}</s>
                    <span>Skipped</span>
                    <button
                      disabled={locked}
                      aria-label={"Put back " + rule.label}
                      onClick={() => patch(rule, { enabled: true })}
                    >
                      <Undo2 />
                      Put back
                    </button>
                  </div>
                );
              })}
              {(available.length > 0 || stats) && (
                <div className="cb-add">
                  {available.length > 0 && (
                    <select
                      disabled={locked}
                      aria-label={"Add profile for " + type}
                      value=""
                      onChange={(e) => {
                        const p = available.find(
                          (p) => p.url === e.target.value
                        );
                        if (p) add(p);
                      }}
                    >
                      <option value="">+ Add profile</option>
                      {available.map((p) => (
                        <option key={p.url} value={p.url}>
                          {p.name} · {owners.get(p.url)?.name ?? "Local"}
                        </option>
                      ))}
                    </select>
                  )}
                  {stats && (
                    <button onClick={simulate}>
                      {stats.matched} / {stats.total} matched ·{" "}
                      {stats.unmatched} unmatched · {stats.overlap}{" "}
                      {stats.overlap === 1 ? "overlap" : "overlaps"}{" "}
                      <ArrowRight />
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
