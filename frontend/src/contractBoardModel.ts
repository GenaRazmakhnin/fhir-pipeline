import type { Group } from "./completeness";
import type { Policy, ProfileResult } from "./profileTypes";

export function contractResources(
  groups: Group[],
  policy: Policy,
  result?: ProfileResult
) {
  const types = [
    ...new Set([
      ...groups.map((g) => g.type),
      ...policy.rules.map((r) => r.type),
    ]),
  ];
  types.sort((a, b) => Number(a === "Bundle") - Number(b === "Bundle"));
  return types.map((type) => {
    const group = groups.find((g) => g.type === type);
    const rules = policy.rules.filter((r) => r.type === type);
    const active = rules.filter((r) => r.enabled);
    const stats = result?.routing?.find((row) => row.type === type);
    const missing = active.filter((r) => !r.expression.trim()).length;
    const overlaps = policy.mode === "unique" ? stats?.overlap ?? 0 : 0;
    const needs =
      missing > 0 || overlaps > 0 || !!(policy.strict && stats?.unmatched);
    const state = needs ? "needs" : active.length ? "defined" : "base";
    const label = missing
      ? missing + " missing " + (missing === 1 ? "rule" : "rules")
      : overlaps
      ? overlaps + (overlaps === 1 ? " overlap" : " overlaps")
      : needs
      ? stats!.unmatched + " unmatched"
      : active.length
      ? active.length + (active.length === 1 ? " profile" : " profiles")
      : "Base R4 only";
    return { type, group, rules, stats, state, label };
  });
}

// Describe the current configuration. A template match alone cannot prove authorship.
export function ruleDescription(
  condition: string | undefined,
  expression: string,
  preset?: string
) {
  const value = expression.trim();
  const source = condition
    ? "Library · " + condition
    : value === "true"
    ? "All resources"
    : value === preset
    ? "Matches Studio preset"
    : "Inline · this rule only";
  const loinc =
    /^code\.coding\.where\(system\s*=\s*'http:\/\/loinc\.org'\s+and\s+code\s*=\s*'(\d+-\d)'\)\.exists\(\)$/.exec(
      value
    );
  const field = /^([A-Za-z][A-Za-z0-9.]*)\.exists\(\)$/.exec(value);
  const when =
    value === "true"
      ? "Always"
      : loinc
      ? "When code contains LOINC " + loinc[1]
      : field
      ? "When " + field[1] + " exists"
      : "When FHIRPath returns true";
  return { source, when };
}
