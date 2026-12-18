import { completeness, QualityCounter, type Group } from "./completeness.ts";
import { metrics, breakdown } from "./conformance.ts";
import { validate, type Issue } from "./engine.ts";

type Finding = Pick<Issue, "path" | "message" | "hint"> & {
  severity: string;
  count: number;
};
export type FileReport = {
  fhirVersion?:string;
  validated?:boolean;
  path: string;
  size: number;
  kind: string;
  /** Top-level items or rows in detected tables; checked includes Bundle containers. */
  records: number;
  checked: number;
  errors: number;
  warnings: number;
  /** Distinct checked resources with errors. A warning alone does not count. */
  affected: number;
  problem?: string;
  groups: Group[];
  findings: Finding[];
  shapes?: Shape[];
};
export type Assessment = {
  fhirVersion?:string;
  validated?:boolean;
  directory: string;
  time: string;
  files: FileReport[];
};

function report(path: string, size: number, kind: string): FileReport {
  return {
    path,
    size,
    kind,
    records: 0,
    checked: 0,
    errors: 0,
    warnings: 0,
    affected: 0,
    groups: [],
    findings: [],
  };
}
type Row = Record<string, unknown>;
function row(v: unknown): v is Row {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function hasType(v: unknown): v is Row {
  return row(v) && Object.hasOwn(v, "resourceType");
}

type Shape = { path: string; types: string[]; present: number; total: number };
type Profile = {
  counter: QualityCounter;
  types: Map<string, number>;
  last: number;
  present: number;
  buckets: number[];
};

function empty(value: unknown): boolean {
  if (value == null || (typeof value === "string" && !value.trim()))
    return true;
  if (Array.isArray(value)) return value.every(empty);
  return row(value) && Object.values(value).every(empty);
}

// One observation per row for repeated paths. Values never enter the output.
function profile(result: FileReport, items: unknown[], prefix: string) {
  const profiles = new Map<string, Profile>();
  const seen = new Set<string>();
  let duplicates = 0,
    blank = 0,
    truncated = false;
  function warn(path: string, count: number, message: string, hint: string) {
    if (count)
      result.findings.push({ path, count, message, hint, severity: "warning" });
  }
  function visit(v: unknown, path: string, i: number, depth: number): boolean {
    if (path.length > 160 || depth > 64) {
      truncated = true;
      return !empty(v);
    }
    let field = profiles.get(path);
    if (path && !field) {
      if (profiles.size >= 256) {
        truncated = true;
        return !empty(v);
      }
      field = {
        counter: new QualityCounter(),
        types: new Map(),
        last: -1,
        present: 0,
        buckets: [],
      };
      profiles.set(path, field);
    }
    if (field) {
      const type = field.counter.observe(v, i);
      field.types.set(type, (field.types.get(type) ?? 0) + 1);
    }
    let filled = false;
    if (row(v)) {
      for (const [name, value] of Object.entries(v)) {
        const key = name
          .replaceAll("\\", "\\\\")
          .replaceAll(".", "\\.")
          .replaceAll("[", "\\[");
        if (visit(value, path ? path + "." + key : key, i, depth + 1))
          filled = true;
      }
    } else if (Array.isArray(v)) {
      for (const child of v)
        if (visit(child, path + "[]", i, depth + 1)) filled = true;
    } else filled = !empty(v);
    if (field && filled && field.last !== i) {
      field.last = i;
      field.present++;
      const b = Math.floor(i / 500);
      field.buckets[b] = (field.buckets[b] ?? 0) + 1;
    }
    return filled;
  }
  for (const [i, item] of items.entries()) {
    if (!visit(item, row(item) ? "" : "$", i, 0)) blank++;
    // Object key order is irrelevant; array order, primitive types and every field matter.
    const canonical = JSON.stringify(item, (_, v) =>
      row(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    );
    if (seen.has(canonical)) duplicates++;
    else seen.add(canonical);
  }
  const fields = [];
  result.shapes ??= [];
  const label = prefix || "JSON";
  warn(
    label,
    blank,
    "Empty records",
    "Review records containing only nulls, blank strings or empty structures.",
  );
  warn(
    label,
    duplicates,
    "Duplicate records",
    "Exact repeats after the first occurrence. Check whether repeated observations are expected.",
  );
  if (!items.length) warn(label, 1, "Empty table", "No records to profile.");
  if (truncated)
    warn(
      label,
      1,
      "Partial profile",
      "Some fields exceed the path, depth or field-count limit.",
    );
  for (const [key, f] of profiles) {
    const path = prefix ? prefix + "." + key : key;
    const types = [...f.types.keys()].sort();
    const counts = [...f.types]
      .filter(([type]) => type !== "null")
      .map(([, n]) => n);
    if (counts.length > 1)
      warn(
        path,
        counts.reduce((a, b) => a + b) - Math.max(...counts),
        "Inconsistent types",
        "Occurrences outside the most common non-null type. Check " +
          types.filter((t) => t !== "null").join(" / ") +
          ".",
      );
    result.shapes.push({
      path,
      types,
      present: f.present,
      total: items.length,
    });
    fields.push({
      path: key,
      quality: f.counter.summary(),
      present: f.present,
      buckets: Array.from(
        { length: Math.ceil(items.length / 500) },
        (_, j) => f.buckets[j] ?? 0,
      ),
    });
  }
  result.groups.push({
    type: prefix ? "JSON · " + prefix : "JSON",
    total: items.length,
    bucketSize: 500,
    fields,
  });
}

// Resolve envelope tables (e.g. {data: {orders: [...]}}) without treating
// nested arrays in each record of a top-level array as separate records.
function tables(
  input: unknown,
  prefix = "",
  depth = 0,
): { prefix: string; items: unknown[] }[] {
  if (!row(input) || depth >= 5) return [];
  const out: { prefix: string; items: unknown[] }[] = [];
  for (const [key, v] of Object.entries(input)) {
    if (out.length >= 32) break;
    const path = prefix ? prefix + "." + key : key;
    if (path.length > 120) continue;
    if (
      Array.isArray(v) &&
      (v.some(row) || (!v.length && Object.keys(input).length === 1))
    )
      out.push({ prefix: path, items: v });
    else if (row(v))
      out.push(...tables(v, path, depth + 1).slice(0, 32 - out.length));
  }
  return out;
}

const knownTypes = new Set<string>();
async function r4Types(items: unknown[]) {
  const names = [
    ...new Set(
      items
        .filter(hasType)
        .map((r) => r.resourceType)
        .filter(
          (t): t is string =>
            typeof t === "string" && /^[A-Z][a-zA-Z0-9]{0,63}$/.test(t),
        ),
    ),
  ];
  const missing = names.filter((t) => !knownTypes.has(t)).slice(0, 256);
  if (missing.length) {
    const probe = await validate(
      missing.map((resourceType) => ({ resourceType })),
    );
    const unknown = new Set(
      probe.issues.filter((i) => i.message === "FS1002").map((i) => i.path),
    );
    missing.forEach((name, i) => {
      if (!unknown.has("$[" + i + "]")) knownTypes.add(name);
    });
  }
  const hasFHIR = names.some((name) => knownTypes.has(name));
  return (v: unknown): v is Row =>
    hasType(v) &&
    ((typeof v.resourceType === "string" && knownTypes.has(v.resourceType)) ||
      ((!v.resourceType || typeof v.resourceType !== "string") && hasFHIR));
}

export async function assessFile(
  path: string,
  size: number,
  input: unknown,
  validateBase = true,
): Promise<FileReport> {
  const items = Array.isArray(input) ? input : [input];
  let isR4;
  try {
    isR4 = validateBase ? await r4Types(items) :
      (v:unknown):v is Row => hasType(v) && typeof v.resourceType === "string" && /^[A-Z][a-zA-Z0-9]{0,63}$/.test(v.resourceType);
  } catch {
    return {
      ...report(path, size, "JSON"),
      records: items.length,
      problem: "R4 resource type check unavailable",
    };
  }
  const resources = items.filter(isR4);
  const json = items.filter((v) => !isR4(v));
  const result = report(
    path,
    size,
    !resources.length
      ? "JSON"
      : json.length
      ? "Mixed"
      : resources.every((r) => r.resourceType === "Bundle")
      ? "Bundle"
      : "FHIR",
  );
  result.records = items.length;
  if (json.length || !items.length) {
    const wrapped =
      Array.isArray(input) || resources.length ? [] : tables(input);
    if (wrapped.length) {
      result.records = 0;
      for (const table of wrapped) {
        result.records += table.items.length;
        profile(result, table.items, table.prefix);
      }
    } else profile(result, json, "");
    const unknown = json.filter(hasType).length;
    if (unknown)
      result.findings.push({
        path: "resourceType",
        severity: "warning",
        count: unknown,
        message: "Unrecognized resource type",
        hint: "Check the source schema. These records are profiled as generic JSON.",
      });
    if (resources.length)
      result.findings.push({
        severity: "warning",
        path: "JSON",
        count: json.length,
        message: "Mixed input",
        hint: "Rows without a recognized resourceType are excluded from R4 checks. Review the source shape.",
      });
  }
  if (!resources.length) {
    result.warnings = result.findings.reduce((n, f) => n + f.count, 0);
    return result;
  }
  const target = Array.isArray(input) ? resources : resources[0];
  result.groups.push(...completeness(target));
  if (!validateBase) {result.warnings=result.findings.reduce((n,f)=>n+f.count,0);return result;}
  const info = metrics(target);
  // Empty type markers are errors but the validator does not count them as
  // checked resources. Assign nested failures to the enclosing Bundle.
  for (const [location, type] of info.locations)
    if (type === "[field]") info.locations.delete(location);
  try {
    const validation = await validate(target);
    result.checked = validation.checked;
    const bad = new Set<string>();
    for (const issue of validation.issues) {
      if (issue.severity !== "error") continue;
      result.errors++;
      // Engine counts top-level resources and Bundle entries. Contained-resource
      // failures belong to their owning resource, not another checked row.
      let owner = issue.path.match(
        /^\$(?:\[\d+\])?(?:\.entry\[\d+\]\.resource)*/,
      )?.[0];
      while (owner && !info.locations.has(owner)) {
        const split = owner.lastIndexOf(".entry[");
        owner = split === -1 ? undefined : owner.slice(0, split);
      }
      if (owner) bad.add(owner);
    }
    result.affected = bad.size;
    result.findings.push(
      ...breakdown(info, validation.issues).map(({ type, path, ...rest }) => ({
        ...rest,
        path: type + "." + path,
      })),
    );
  } catch {
    result.problem = "R4 validation unavailable";
  }
  result.warnings = result.findings.reduce(
    (n, f) => n + (f.severity === "warning" ? f.count : 0),
    0,
  );
  return result;
}

type Source = { path: string; size: number; error?: string };
export async function assess(
  get: (path: string) => Promise<any>,
  progress?: (
    done: number,
    total: number,
    path: string,
    files: FileReport[],
  ) => void,
  signal?: AbortSignal,
  validateBase = true,
): Promise<Assessment> {
  signal?.throwIfAborted();
  const { directory, files: sources }: { directory: string; files: Source[] } =
    await get("sources/summary");
  signal?.throwIfAborted();
  const files: FileReport[] = [];
  for (const source of sources) {
    const { path, size, error } = source;
    progress?.(files.length, sources.length, path, [...files]);
    signal?.throwIfAborted();
    if (error) {
      const skipped = error.startsWith("Skipped");
      files.push({
        ...report(path, size, skipped ? "Skipped" : "Unreadable"),
        problem: [
          "Skipped: unsupported format",
          "Skipped: duplicate path",
          "Skipped: scan limits",
          "Skipped: file exceeds 16 MiB",
        ].includes(error)
          ? error
          : skipped
          ? "Skipped by scan limits"
          : error === "Invalid JSON"
          ? error
          : "Cannot read JSON file",
      });
      continue;
    }
    try {
      const input = await get("sources/file?path=" + encodeURIComponent(path));
      signal?.throwIfAborted();
      files.push(await assessFile(path, size, input,validateBase));
    } catch {
      files.push({
        ...report(path, size, "Unreadable"),
        problem: "Cannot read or analyze file",
      });
    }
    signal?.throwIfAborted();
  }
  progress?.(files.length, sources.length, "", [...files]);
  return { directory, time: new Date().toISOString(), files,validated:validateBase };
}

export const fileFormat = (f: FileReport) =>
  f.kind === "JSON" && /\.(csv|tsv|jsonl|ndjson)$/i.test(f.path)
    ? f.path.split(".").pop()!.toUpperCase()
    : f.kind;
