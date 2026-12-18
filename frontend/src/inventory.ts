export function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}
export function resourceType(value: unknown): string {
  if (
    value &&
    typeof value === "object" &&
    "resourceType" in value &&
    typeof value.resourceType === "string"
  )
    return value.resourceType;
  return "";
}
export function inventory(input: unknown) {
  const fields = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  const records = Array.isArray(input) ? input : [input];
  let missing = 0,
    bundles = 0,
    entries = 0,
    scanned = 0;
  const pending = [...records];
  while (pending.length) {
    const item = pending.pop();
    const name = resourceType(item);
    if (!name) {
      missing++;
      continue;
    }
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (name === "Bundle") {
      bundles++;
      if (Array.isArray(item.entry))
        for (const e of item.entry) {
          entries++;
          pending.push(e?.resource);
        }
    }
  }
  function walk(v: unknown, path: string, depth: number) {
    if (++scanned > 50000 || depth > 24 || fields.size >= 400) return;
    const types = fields.get(path) ?? new Set<string>();
    types.add(kindOf(v));
    fields.set(path, types);
    if (Array.isArray(v)) {
      for (const child of v) {
        if (scanned > 50000) break;
        walk(child, path + "[]", depth + 1);
      }
    } else if (v && typeof v === "object") {
      for (const [k, child] of Object.entries(v)) {
        if (scanned > 50000 || fields.size >= 400) break;
        walk(child, path + "." + k, depth + 1);
      }
    }
  }
  walk(input, "$", 0);
  const paths = Array.from(
    fields,
    ([path, types]) => path + " · " + Array.from(types).join(" | "),
  );
  return {
    paths,
    counts: [...counts],
    records: records.length,
    entries,
    missing,
    bundles,
    sampled: scanned > 50000 || fields.size >= 400,
    fhir: records.length > 0 && records.every((r) => resourceType(r) !== ""),
  };
}

export async function request(path: string, body?: unknown, signal?: AbortSignal) {
  const response = await fetch(
    "/api/" + path,
    body === undefined
      ? {signal}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const text = await response.text();
  if (!response.ok) {
    let message;
    try {
      message = JSON.parse(text).error;
    } catch {
      /* Plain HTTP error. */
    }
    throw new Error(message || text.slice(0, 300) || response.statusText);
  }
  return JSON.parse(text);
}
