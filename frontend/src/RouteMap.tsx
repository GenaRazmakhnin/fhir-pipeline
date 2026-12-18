import { useState } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import { PathEditor } from "./PathEditor";
import type {
  Decision,
  Policy,
  ProfileInfo,
  ProfileResult,
} from "./profileTypes";

type Props = {
  draft: Policy;
  result?: ProfileResult;
  profiles: ProfileInfo[];
  disabled: boolean;
  update: (changes: Partial<Policy>) => void;
  edit: (rule: Decision) => void;
  patch: (index: number, change: Partial<Decision>) => void;
};

export function RouteMap({
  draft,
  result,
  profiles,
  disabled,
  update,
  edit,
  patch,
}: Props) {
  const [pinned, pin] = useState("");
  const [focused, focus] = useState("");
  const groups = new Map(result?.routing?.map((g) => [g.type, g]));
  const types = [...new Set(draft.rules.map((r) => r.type))];
  function priority(type: string) {
    const g = groups.get(type);
    if (!g) return 0;
    if (g.overlap && draft.mode === "unique") return 3;
    if (g.unmatched && draft.strict) return 2;
    return g.unmatched || g.overlap ? 1 : 0;
  }
  types.sort((a, b) => priority(b) - priority(a));
  const type = types.includes(pinned) ? pinned : types[0];
  const group = groups.get(type);
  const routes = draft.rules
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.type === type);
  const blocked = (r: Decision) =>
    draft.mode === "unique" && group?.overlapRules.includes(r.id);
  const profileByUrl = new Map(profiles.map((p) => [p.url, p.name]));
  const guides = new Map(
    draft.packages.flatMap((pkg) =>
      pkg.profiles.map(
        (profile) => [profile.url, pkg.name + " " + pkg.version] as const
      )
    )
  );
  const stats = new Map(result?.routes.map((r) => [r.id, r]));
  const conflicts = types.filter((t) => priority(t) > 1);
  return (
    <div className="pe-map">
      {types.length > 1 && (
        <div className="pe-map-types">
          {types.map((t) => (
            <button
              key={t}
              aria-pressed={t === type}
              onClick={() => {
                pin(t);
                focus("");
              }}
            >
              {t}
              {priority(t) > 1 && <span>Needs review</span>}
            </button>
          ))}
          {conflicts.length > 0 && type !== conflicts[0] && (
            <button onClick={() => pin(conflicts[0])}>
              Review first issue <ChevronRight size={14} />
            </button>
          )}
        </div>
      )}
      <div className="pe-map-main">
        <div className="pe-map-type">
          <strong>{type}</strong>
          {group ? (
            <>
              <small>{group.total.toLocaleString()} resources</small>
              {group.total > 0 && (
                <small>
                  {((group.matched / group.total) * 100).toLocaleString(
                    undefined,
                    { maximumFractionDigits: 1 }
                  )}
                  % matched
                </small>
              )}
              <div className="pe-map-meter" aria-hidden="true">
                <i
                  style={{
                    width:
                      (group.total ? (100 * group.matched) / group.total : 0) +
                      "%",
                  }}
                />
              </div>
              <div>
                Matched <b>{group.matched.toLocaleString()}</b>
              </div>
              <div data-alert={!!group.unmatched && draft.strict}>
                Unmatched <b>{group.unmatched.toLocaleString()}</b>
              </div>
              <div data-alert={!!group.overlap && draft.mode === "unique"}>
                Overlap <b>{group.overlap.toLocaleString()}</b>
              </div>
              <small>
                Overlap is part of matched. Common profiles are counted
                separately.
              </small>
            </>
          ) : (
            <small>
              {routes.some(({ r }) => r.enabled)
                ? "Awaiting simulation"
                : "All rules off"}
            </small>
          )}
        </div>
        <div className="pe-map-routes">
          {routes.map(({ r, i }) => {
            const stat = stats.get(r.id);
            const shared = draft.conditions?.find(
              (c) => c.name === r.condition
            );
            const value = shared?.expression ?? r.expression;
            const editing = focused === r.id;
            const count =
              shared &&
              draft.rules.filter((x) => x.condition === shared.name).length;
            const name = profileByUrl.get(r.profile);
            return (
              <div
                key={r.id}
                className="pe-map-link"
                data-alert={!!blocked(r)}
                data-off={!r.enabled}
              >
                <div className="pe-map-when">
                  <button
                    aria-expanded={editing}
                    onClick={() => {
                      pin(type);
                      focus(editing ? "" : r.id);
                    }}
                  >
                    <small>
                      {shared
                        ? shared.name +
                          " · " +
                          count +
                          (count === 1 ? " rule" : " rules")
                        : "FHIRPath"}{" "}
                      · {editing ? "Done" : "Edit"}
                    </small>
                    {!editing && (
                      <code>
                        {value === "true" ? "All " + type + " records" : value}
                      </code>
                    )}
                  </button>
                  {editing && (
                    <PathEditor
                      resource={type}
                      disabled={disabled}
                      value={value}
                      onChange={(expression) => {
                        if (shared)
                          update({
                            conditions: draft.conditions?.map((c) =>
                              c === shared ? { ...c, expression } : c
                            ),
                          });
                        else patch(i, { expression });
                      }}
                    />
                  )}
                </div>
                <ArrowRight size={16} />
                <div className="pe-map-target">
                  <input
                    type="checkbox"
                    aria-label={"Enable " + r.label}
                    checked={r.enabled}
                    onChange={(e) => {
                      pin(type);
                      patch(i, { enabled: e.target.checked });
                    }}
                  />
                  <button
                    title={r.profile}
                    aria-label={"Edit " + r.label}
                    onClick={() => edit(r)}
                  >
                    <b>{r.label}</b>
                    {name && (
                      <small>{guides.get(r.profile) ?? "Local profile"}</small>
                    )}
                    {name !== r.label && (
                      <small>{name ?? "Missing profile"}</small>
                    )}
                    <small>
                      {r.group} ·{" "}
                      {!r.enabled
                        ? "Off"
                        : stat
                        ? stat.matched +
                          " matched · " +
                          stat.assigned +
                          " assigned"
                        : "—"}
                    </small>
                    {blocked(r) && <strong>Overlapping rule</strong>}
                  </button>
                  <ChevronRight size={14} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
