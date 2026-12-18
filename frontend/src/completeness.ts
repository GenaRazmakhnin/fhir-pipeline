type Quality = {
  nulls: number;
  blank: number;
  emptyArrays: number;
  observed: string[];
};

export class QualityCounter {
  private observed = new Set<string>();
  private totals = { nulls: 0, blank: 0, emptyArrays: 0 };
  private last = { nulls: -1, blank: -1, emptyArrays: -1 };

  observe(value: unknown, index: number, arrayItem = false) {
    const type =
      value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    if (!arrayItem) this.observed.add(type);
    const gap =
      value === null
        ? "nulls"
        : typeof value === "string" && !value.trim()
        ? "blank"
        : Array.isArray(value) && !value.length
        ? "emptyArrays"
        : null;
    if (gap && this.last[gap] !== index) {
      this.last[gap] = index;
      this.totals[gap]++;
    }
    return type;
  }

  summary(): Quality {
    return { ...this.totals, observed: Array.from(this.observed).sort() };
  }
}

type Field = {
  quality?: Quality;
  schemaType?: string | null;
  path: string;
  present: number;
  buckets: number[];
};
export type Group = {
  type: string;
  total: number;
  bucketSize: number;
  fields: Field[];
};
type Accumulator = {
  total: number;
  fields: Map<string, Field & { last: number; counter: QualityCounter }>;
};

const bucketSize = 500;
// Match the R4 seed and scan bounds in backend/src/sources.rs, including zero-coverage fields.
const patientFields = [
  "id",
  "meta",
  "implicitRules",
  "language",
  "text",
  "contained",
  "extension",
  "modifierExtension",
  "identifier",
  "identifier.system",
  "identifier.value",
  "active",
  "name",
  "name.family",
  "name.given",
  "telecom",
  "telecom.system",
  "telecom.value",
  "gender",
  "birthDate",
  "deceasedBoolean",
  "deceasedDateTime",
  "address",
  "address.line",
  "address.city",
  "address.state",
  "address.postalCode",
  "address.country",
  "maritalStatus",
  "multipleBirthBoolean",
  "multipleBirthInteger",
  "photo",
  "contact",
  "communication",
  "generalPractitioner",
  "managingOrganization",
  "link",
];
const encoder = new TextEncoder();
function fits(path: string) {
  return (
    path.length <= 160 &&
    (path.length <= 53 || encoder.encode(path).length <= 160)
  );
}

function add(
  group: Accumulator,
  type: string,
  row: Record<string, unknown>,
  seed: boolean
) {
  const { fields } = group;
  if (seed && !group.total && type === "Patient") {
    for (const path of patientFields)
      fields.set(path, {
        path,
        present: 0,
        last: 0,
        buckets: [],
        counter: new QualityCounter(),
      });
  }
  const record = ++group.total;
  const bucket = Math.floor((record - 1) / bucketSize);

  function visit(
    value: unknown,
    path: string,
    depth: number,
    arrayItem = false
  ): boolean {
    if (depth > 128 || !fits(path)) return false;
    let present = false;
    if (Array.isArray(value)) {
      for (const item of value)
        if (visit(item, path, depth + 1, true)) present = true;
    } else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (visit(item, path + "." + key, depth + 1)) present = true;
      }
    } else {
      present =
        typeof value === "string"
          ? Boolean(value.trim())
          : typeof value === "boolean" || typeof value === "number";
    }
    let field = fields.get(path);
    if (!field && fields.size < 256) {
      field = {
        path,
        present: 0,
        last: 0,
        buckets: [],
        counter: new QualityCounter(),
      };
      fields.set(path, field);
    }
    field?.counter.observe(value, record, arrayItem);
    if (field && present && field.last !== record) {
      field.last = record;
      field.present++;
      field.buckets[bucket] = (field.buckets[bucket] ?? 0) + 1;
    }
    return present;
  }

  for (const [key, item] of Object.entries(row)) {
    if (key === "resourceType" || (type === "Bundle" && key === "entry"))
      continue;
    visit(item, key, 1);
  }
}

export function completeness(value: unknown, seed = true): Group[] {
  const groups = new Map<string, Accumulator>();
  let records = 0;
  function collect(item: unknown, depth: number) {
    if (depth > 128 || records >= 250000 || !item || typeof item !== "object")
      return;
    if (Array.isArray(item)) {
      for (const child of item) collect(child, depth + 1);
      return;
    }
    const row = item as Record<string, unknown>;
    const type = row.resourceType;
    if (
      typeof type === "string" &&
      /^[A-Z][a-zA-Z0-9]{0,63}$/.test(type) &&
      (groups.has(type) || groups.size < 64)
    ) {
      const group = groups.get(type) ?? { total: 0, fields: new Map() };
      groups.set(type, group);
      add(group, type, row, seed);
      records++;
    }
    for (const child of Object.values(row)) collect(child, depth + 1);
  }
  collect(value, 0);
  // Treat a headerless JSON source as a table until it has been mapped to FHIR.
  if (!groups.size) {
    const group: Accumulator = { total: 0, fields: new Map() };
    for (const row of Array.isArray(value) ? value : [value]) {
      if (group.total >= 250000) break;
      if (row && typeof row === "object" && !Array.isArray(row))
        add(group, "JSON", row, seed);
    }
    if (group.total) groups.set("JSON", group);
  }

  return [...groups.keys()].sort().map((type) => {
    const { fields, total } = groups.get(type)!;
    const length = Math.ceil(total / bucketSize);
    return {
      type,
      total,
      bucketSize,
      fields: [...fields.keys()].sort().map((path) => {
        const { present, buckets, counter } = fields.get(path)!;
        return {
          path,
          quality: counter.summary(),
          present,
          buckets: Array.from({ length }, (_, i) => buckets[i] ?? 0),
        };
      }),
    };
  });
}

export function compare(current: Group, baseline?: Group) {
  const fields = new Map(current.fields.map((f) => [f.path, f]));
  const before = new Map(baseline?.fields.map((f) => [f.path, f.present]));
  const paths = new Set([...fields.keys(), ...before.keys()]);
  return [...paths].sort().map((path) => {
    const field = fields.get(path);
    const present = field?.present ?? 0;
    const percent = current.total ? (100 * present) / current.total : 0;
    const delta =
      baseline?.total && current.total
        ? percent - (100 * (before.get(path) ?? 0)) / baseline.total
        : null;
    return {
      path,
      present,
      missing: current.total - present,
      percent,
      delta,
      buckets:
        field?.buckets ??
        new Array<number>(Math.ceil(current.total / current.bucketSize)).fill(
          0
        ),
    };
  });
}

// Aggregating counts is exact. Bucket boundaries in separate files need not line up.
export function mergeGroups(groups: Group[]): Group[] {
  const totals = new Map<
    string,
    { total: number; fields: Map<string, Field> }
  >();
  for (const item of groups) {
    const group = totals.get(item.type) ?? {
      total: 0,
      fields: new Map<string, Field>(),
    };
    group.total += item.total;
    for (const field of item.fields) {
      const previous = group.fields.get(field.path);
      const a = previous?.quality;
      const b = field.quality;
      // Older snapshots have no gap counters. Never present a partial
      // count as an aggregate for a path with missing measurements.
      const quality = !previous
        ? b
        : a && b
        ? {
            nulls: a.nulls + b.nulls,
            blank: a.blank + b.blank,
            emptyArrays: a.emptyArrays + b.emptyArrays,
            observed: [...new Set([...a.observed, ...b.observed])].sort(),
          }
        : undefined;
      group.fields.set(field.path, {
        quality,
        path: field.path,
        present: (previous?.present ?? 0) + field.present,
        schemaType: field.schemaType ?? previous?.schemaType,
        buckets: [],
      });
    }
    totals.set(item.type, group);
  }
  return Array.from(totals, ([type, g]) => ({
    type,
    total: g.total,
    bucketSize: Math.max(1, g.total),
    fields: Array.from(g.fields.values()),
  })).sort((a, b) => b.total - a.total);
}

// A parent is filled when at least one of its descendants is populated.
// Repeated elements still contribute at most one record to the denominator.
export function parentCoverage(path: string, fields: Map<string, Field>) {
  // In arbitrary JSON, dots in field names are escaped and array elements
  // have a distinct [] path. FHIR paths omit the array suffix.
  let parent = "";
  for (let i = 0; i < path.length; i++) {
    if (path[i] === "\\") i++;
    else if (path[i] === "." || path.startsWith("[]", i))
      parent = path.slice(0, i);
  }
  const total = parent ? fields.get(parent)?.present : undefined;
  const present = fields.get(path)?.present;
  if (total === undefined || present === undefined || present > total)
    return null;
  return {
    parent,
    total,
    present,
    percent: total ? (100 * present) / total : null,
  };
}
