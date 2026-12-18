import { completeness, mergeGroups, type Group } from "./completeness.ts";

export function createContract(input: unknown): ContractConfig {
  return { rules: completeness(input, false).map((group) => makeRule(group)) };
}

export type Rule = {
  type: string;
  enabled: boolean;
  known: string[];
  pass: string[];
  required: string[];
};
export type ContractConfig = { rules: Rule[] };
export type ContractReport = {
  violations: number;
  warnings: number;
  excluded: number;
  details: { type: string; path: string; reason: string; count: number }[];
};
export type Preset = "All fields" | "100% filled" | "Above 90%" | "IG required";
export function fixed(type: string, path: string) {
  return (
    (type !== "JSON" && path === "id") || (type === "Bundle" && path === "type")
  );
}
function ancestors(path: string) {
  const parts = path.split(".");
  return parts.map((_, i) => parts.slice(0, i + 1).join("."));
}
export function makeRule(
  group: Group,
  preset: Preset = "All fields",
  igPaths: string[] = [],
): Rule {
  const known = group.fields.map((f) => f.path);
  const required = preset === "IG required" ? igPaths : [];
  const chosen = group.fields
    .filter(
      (f) =>
        fixed(group.type, f.path) ||
        preset === "All fields" ||
        (preset === "100% filled" && f.present === group.total) ||
        (preset === "Above 90%" && f.present / group.total > 0.9) ||
        required.some((key) => f.path.startsWith(key + ".")),
    )
    .map((f) => f.path);
  return {
    type: group.type,
    enabled: true,
    known,
    pass: [...new Set([...chosen, ...required].flatMap(ancestors))],
    required,
  };
}
export function changeRule(
  rule: Rule,
  path: string,
  field: "pass" | "required",
  checked: boolean,
): Rule {
  const pass = new Set(rule.pass),
    required = new Set(rule.required);
  if (checked) {
    const newlySelected = !pass.has(path);
    ancestors(path).forEach((k) => pass.add(k));
    if (field === "required") required.add(path);
    if (field === "pass" || newlySelected)
      rule.known
        .filter((k) => k.startsWith(path + "."))
        .forEach((k) => pass.add(k));
  } else if (field === "required") required.delete(path);
  else
    for (const k of pass) {
      if ((k === path || k.startsWith(path + ".")) && !fixed(rule.type, k)) {
        pass.delete(k);
        required.delete(k);
      }
    }
  return { ...rule, pass: [...pass], required: [...required] };
}

type Row = Record<string, unknown>;
function record(v: unknown): v is Row {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function resource(v: unknown): v is Row & { resourceType: string } {
  return (
    record(v) &&
    typeof v.resourceType === "string" &&
    /^[A-Z][a-zA-Z0-9]{0,63}$/.test(v.resourceType)
  );
}
function filled(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(filled);
  if (record(v)) return Object.values(v).some(filled);
  return v != null && (typeof v !== "string" || !!v.trim());
}

export function applyContract(
  input: unknown,
  config?: ContractConfig,
): { output: unknown; report: ContractReport } {
  const report: ContractReport = {
    violations: 0,
    warnings: 0,
    excluded: 0,
    details: [],
  };
  if (!config) return { output: input, report };
  const rules = new Map(
    config.rules.map((r) => [
      r.type,
      { ...r, pass: new Set(r.pass), known: new Set(r.known) },
    ]),
  );
  const details = new Map<string, ContractReport["details"][number]>();
  function note(type: string, path: string, reason: string) {
    const key = JSON.stringify([type, path, reason]);
    const detail = details.get(key);
    if (detail) detail.count++;
    else if (details.size < 500)
      details.set(key, { type, path, reason, count: 1 });
  }
  const dropped = Symbol("excluded");
  function visit(v: unknown, type: string, canDrop = false): unknown {
    if (!record(v)) return v;
    const rule = rules.get(type);
    if (!rule?.enabled) {
      if (!rule) {
        report.warnings++;
        note(type, "$", "Unexpected resource type");
      }
      if (canDrop) {
        report.excluded++;
        note(type, "$", "Resource excluded");
        return dropped;
      }
      report.violations++;
      note(
        type,
        "$",
        "Cannot exclude a required container or embedded resource",
      );
      return v;
    }
    const { pass, known } = rule;
    const found = new Set<string>(),
      omitted = new Set<string>();
    function project(value: unknown, path: string): unknown {
      if (Array.isArray(value))
        return value
          .map((item) => project(item, path))
          .filter((item) => item !== dropped);
      if (!record(value)) return value;
      if (path && resource(value)) return visit(value, value.resourceType);
      const out: Row = Object.create(null);
      for (const [key, child] of Object.entries(value)) {
        const p = path ? path + "." + key : key;
        if (!path && type !== "JSON" && key === "resourceType") {
          out[key] = child;
          continue;
        }
        // Bundle entry metadata is the envelope, not part of a resource's field list.
        if (
          !path &&
          type === "Bundle" &&
          key === "entry" &&
          Array.isArray(child)
        ) {
          out[key] = child.flatMap((e) => {
            if (!record(e) || !resource(e.resource)) return [e];
            const next = visit(
              e.resource,
              e.resource.resourceType,
              value.type === "collection",
            );
            return next === dropped ? [] : [{ ...e, resource: next }];
          });
          continue;
        }
        if (!fixed(type, p) && (!pass.has(p) || key.includes("."))) {
          if (!omitted.has(p)) {
            omitted.add(p);
            report.excluded++;
            if (!known.has(p) || key.includes(".")) {
              report.warnings++;
              note(type, p, "Unexpected field excluded");
            } else note(type, p, "Excluded by policy");
          }
          continue;
        }
        const next = project(child, p);
        if (next === dropped || (!filled(next) && filled(child))) continue;
        out[key] = next;
        if (filled(next)) found.add(p);
      }
      return path && !Object.keys(out).length && Object.keys(value).length
        ? dropped
        : { ...out };
    }
    const result = project(v, "");
    for (const path of rule.required) {
      if (!found.has(path)) {
        report.violations++;
        note(type, path, "Required field missing");
      }
    }
    return result;
  }
  function root(v: unknown, canDrop = false): unknown {
    if (Array.isArray(v))
      return v
        .map((item) => root(item, true))
        .filter((item) => item !== dropped);
    if (resource(v)) return visit(v, v.resourceType, canDrop);
    if (record(v) && rules.has("JSON")) return visit(v, "JSON", canDrop);
    if (
      record(v) &&
      Object.values(v).some((child) => resource(child) || Array.isArray(child))
    )
      return Object.fromEntries(
        Object.entries(v).map(([k, child]) => [k, root(child)]),
      );
    report.violations++;
    note("JSON", "$", "Unsupported input shape");
    return v;
  }
  const output = root(input);
  report.details = [...details.values()];
  return { output, report };
}

// The zero-coverage R4 seed is for visualization only. Adding every seeded path
// here would silently allow future fields that the source never supplied.
export function snapshotContractGroups(
  files: { problem?: string; groups: Group[] }[],
) {
  const groups = mergeGroups(
    files.filter((f) => !f.problem).flatMap((f) => f.groups),
  );
  if (groups.some((g) => g.type.startsWith("JSON · "))) return undefined;
  return groups.map((g) => ({
    ...g,
    fields: g.fields.filter(
      (f) => f.present > 0 || !!f.quality?.observed.length,
    ),
  }));
}

export function requiredGaps(group: Group, required: string[]) {
  const counts = new Map(group.fields.map((f) => [f.path, f.present]));
  return [...new Set(required)]
    .map((path) => ({ path, missing: group.total - (counts.get(path) ?? 0) }))
    .filter((f) => f.missing > 0)
    .sort((a, b) => b.missing - a.missing);
}
