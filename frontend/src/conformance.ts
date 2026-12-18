import type { Issue } from "./engine";

type Row = Record<string, unknown>;
const object = (item: unknown): item is Row =>
  Boolean(item) && typeof item === "object" && !Array.isArray(item);
const validName = (s: string) =>
  /^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(s) ? s : "[field]";
type Group = { total: number; fields: Map<string, number> };
export type Metrics = {
  groups: Map<string, Group>;
  locations: Map<string, string>;
  local: number;
  external: number;
  missing: number;
  referenceIssues: Issue[];
};
function addKeys(keys: Set<string>, item: unknown, url?: unknown) {
  if (!object(item)) return;
  if (typeof url === "string") keys.add(url);
  if (typeof item.id === "string" && typeof item.resourceType === "string")
    keys.add(item.resourceType + "/" + item.id);
}

/** Per-resource counts of populated leaf paths. No primitive values leave the traversal. */
export function metrics(value: unknown): Metrics {
  const result: Metrics = {
    groups: new Map(),
    locations: new Map(),
    local: 0,
    external: 0,
    missing: 0,
    referenceIssues: [],
  };
  function walk(
    item: unknown,
    location: string,
    keys: Set<string>,
    container?: Set<string>,
    depth = 0,
  ) {
    if (!object(item) || typeof item.resourceType !== "string" || depth > 80)
      return;
    const type = validName(item.resourceType);
    const group: Group = result.groups.get(type) ?? {
      total: 0,
      fields: new Map(),
    };
    group.total++;
    result.groups.set(type, group);
    result.locations.set(location, type);
    const seen = new Set<string>();
    const contained = container ?? new Set<string>();
    if (Array.isArray(item.contained))
      for (const c of item.contained)
        if (object(c) && typeof c.id === "string") contained.add("#" + c.id);
    const entries =
      type === "Bundle" && Array.isArray(item.entry) ? item.entry : [];
    if (type === "Bundle") {
      keys = new Set();
      for (const e of entries)
        if (object(e)) addKeys(keys, e.resource, e.fullUrl);
    }
    function field(v: unknown, path: string, nesting: number) {
      if (v == null || nesting > 100) return;
      if (Array.isArray(v)) {
        for (const element of v) field(element, path, nesting + 1);
        return;
      }
      if (object(v)) {
        for (const [key, child] of Object.entries(v))
          field(child, path + "." + validName(key), nesting + 1);
        return;
      }
      if (typeof v === "string" && !v.trim()) return;
      seen.add(path);
      if (typeof v !== "string" || !path.endsWith(".reference")) return;
      if (keys.has(v) || contained.has(v) || (v === "#" && container)) {
        result.local++;
        return;
      }
      if (
        !v.startsWith("#") &&
        !/^urn:(uuid|oid):/i.test(v) &&
        !/^[A-Z][A-Za-z0-9]*\/[A-Za-z0-9.-]+$/.test(v)
      ) {
        result.external++;
        return;
      }
      result.missing++;
      result.referenceIssues.push({
        severity: "warning",
        path: location + "." + path,
        message: "No local match",
        hint: "Check contained IDs, resource type and ID, or Bundle fullUrl. Relative targets can also exist on the server.",
      });
    }
    for (const [k, v] of Object.entries(item)) {
      if (
        k === "resourceType" ||
        k === "contained" ||
        (k === "entry" && type === "Bundle")
      )
        continue;
      field(v, validName(k), 0);
    }
    for (const p of seen) group.fields.set(p, (group.fields.get(p) ?? 0) + 1);
    if (Array.isArray(item.contained))
      item.contained.forEach((c, i) =>
        walk(c, location + ".contained[" + i + "]", keys, contained, depth + 1),
      );
    entries.forEach((e, i) => {
      if (object(e))
        walk(
          e.resource,
          location + ".entry[" + i + "].resource",
          keys,
          undefined,
          depth + 1,
        );
    });
  }
  const keys = new Set<string>();
  if (Array.isArray(value)) {
    for (const item of value) addKeys(keys, item);
    value.forEach((r, i) => walk(r, "$[" + i + "]", keys));
  } else {
    addKeys(keys, value);
    walk(value, "$", keys);
  }
  return result;
}

/** A path lost on one resource cannot be offset by adding an unrelated field. */
export function retained(before: Metrics, after: Metrics) {
  let previous = 0,
    kept = 0;
  for (const [type, group] of before.groups) {
    const output = after.groups.get(type);
    for (const [path, count] of group.fields) {
      previous += count;
      kept += Math.min(count, output?.fields.get(path) ?? 0);
    }
  }
  return previous ? (100 * kept) / previous : null;
}
export function retention(before: unknown, after: unknown): number | null {
  return retained(metrics(before), metrics(after));
}

export function breakdown(info: Metrics, issues: Issue[]) {
  const groups = new Map<
    string,
    {
      type: string;
      path: string;
      severity: string;
      message: string;
      hint: string;
      count: number;
    }
  >();
  for (const issue of [...issues, ...info.referenceIssues]) {
    let prefix = issue.path;
    while (prefix && !info.locations.has(prefix)) {
      const i = prefix.lastIndexOf(".");
      if (i < 0) {
        prefix = "";
        break;
      }
      prefix = prefix.slice(0, i);
    }
    const type = info.locations.get(prefix) ?? "Input";
    const path =
      issue.path
        .slice(prefix.length)
        .replace(/^\./, "")
        .replace(/\[\d+\]/g, "[]") || "$";
    const { severity, message, hint } = issue;
    const key = JSON.stringify([type, path, severity, message]);
    const row = groups.get(key) ?? {
      type,
      path,
      severity,
      message,
      hint,
      count: 0,
    };
    row.count++;
    groups.set(key, row);
  }
  return [...groups.values()].sort(
    (a, b) => a.severity.localeCompare(b.severity) || b.count - a.count,
  );
}
