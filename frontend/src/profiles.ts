import { validationBlocks } from "./validationBlocks.ts";
import { resolveConditions } from "./conditions.ts";
import { derivedDefinition } from "./exportDerived.ts";
import type {
  Decision,
  PackageInfo,
  Policy,
  ProfileInfo,
  ProfileIssue,
  ProfileResult,
  RouteStat,
  RoutingCount,
} from "./profileTypes.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

import type { Fhir } from "@octofhir/wasm-r4";
import { validate } from "./engine.ts";

let runtime: ReturnType<typeof initWasm> | undefined;
function loadWasm() {
  return (runtime ??= initWasm());
}
async function initWasm() {
  const api = await import("@octofhir/wasm-r4");
  if (typeof window !== "undefined" || !("process" in globalThis)) {
    const wasm = await import("@octofhir/wasm-r4/octofhir_wasm_bg.wasm?url");
    await api.default({ module_or_path: wasm.default });
  } else {
    // Node's fetch cannot load file: URLs. Keep filesystem access out of Vite.
    const fs = "node:fs/promises";
    const { readFile } = await import(/* @vite-ignore */ fs);
    const binary = new URL(
      import.meta.resolve("@octofhir/wasm-r4/octofhir_wasm_bg.wasm"),
    );
    await api.default({ module_or_path: await readFile(binary) });
  }
  return api;
}

type Resource = Record<string, unknown> & { resourceType: string };
type Entry = { resource: Resource; path: string };
function entries(input: unknown) {
  const rows: Entry[] = [];
  function visit(item: unknown, path: string) {
    if (
      !item ||
      typeof item !== "object" ||
      !("resourceType" in item) ||
      typeof item.resourceType !== "string"
    )
      return;
    const resource = item as Resource;
    rows.push({ resource, path });
    if (resource.resourceType === "Bundle" && Array.isArray(resource.entry)) {
      resource.entry.forEach((e, i) =>
        visit(e?.resource, path + ".entry[" + i + "].resource"),
      );
    }
  }
  if (Array.isArray(input))
    input.forEach((row, i) => visit(row, "$[" + i + "]"));
  else visit(input, "$");
  return rows;
}

type Element = { path: string; id?: string; min?: number };
type Definition = {
  resourceType: string;
  kind: string;
  derivation: string;
  type: string;
  url: string;
  name?: string;
  title?: string;
  version?: string;
  baseDefinition?: string;
  snapshot?: { element?: Element[] };
  differential?: { element?: Element[] };
};
const hash = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
export async function readIG(bytes: Uint8Array): Promise<PackageInfo> {
  const { readPackage } = await loadWasm();
  let data;
  try {
    data = readPackage(bytes);
  } catch {
    throw Error("Invalid IG. Choose an R4 package archive (.tgz).");
  }
  const { manifest, resources } = data;
  if (!manifest?.name || !manifest.version || !Array.isArray(resources))
    throw Error("Incomplete IG package.");
  if (
    Array.isArray(manifest.fhirVersions) &&
    !manifest.fhirVersions.some((v: string) => /^4\.0(\.|$)/.test(v))
  )
    throw Error("This IG does not target FHIR R4.");
  const profiles: ProfileInfo[] = [];
  for (const sd of resources as Definition[]) {
    if (
      sd.resourceType !== "StructureDefinition" ||
      sd.kind !== "resource" ||
      sd.derivation !== "constraint" ||
      !sd.url ||
      !sd.type
    )
      continue;
    const paths = new Set(
      (sd.snapshot?.element ?? sd.differential?.element ?? [])
        .filter(
          (e) =>
            e.min &&
            e.min > 0 &&
            !e.id?.includes(":") &&
            e.path?.startsWith(sd.type + ".") &&
            !e.path.includes("["),
        )
        .map((e) => e.path.slice(sd.type.length + 1)),
    );
    const required = [...paths].filter((p) =>
      p
        .split(".")
        .every((_, i, parts) => paths.has(parts.slice(0, i + 1).join("."))),
    );
    profiles.push({
      url: sd.url,
      type: sd.type,
      name: sd.title || sd.name || sd.url,
      version: sd.version,
      base: sd.baseDefinition,
      required,
    });
  }
  return {
    name: manifest.name,
    version: manifest.version,
    hash: hash(bytes),
    profiles,
    dependencies: manifest.dependencies ?? {},
    bytes,
  };
}

function definitions(policy: Policy, warnings: string[]) {
  const types = new Map<string, string>();
  const installed = new Map(policy.packages.map((p) => [p.name, p.version]));
  installed.set("hl7.fhir.r4.core", "4.0.1");
  if (!["unique", "collect", "first"].includes(policy.mode))
    throw Error("Unsupported profile decision mode.");
  for (const p of policy.packages) {
    if (hash(p.bytes) !== p.hash)
      throw Error("IG checksum mismatch. Reload the package.");
    for (const [name, version] of Object.entries(p.dependencies)) {
      if (installed.get(name) !== version)
        warnings.push(
          "Dependency not pinned locally: " +
            name +
            "@" +
            version +
            ". Review package coverage.",
        );
    }
    for (const profile of p.profiles) {
      if (types.has(profile.url))
        throw Error(
          "Duplicate profile canonical. Use one version in this contract.",
        );
      types.set(profile.url, profile.type);
    }
  }
  for (const d of policy.derived) {
    if (!/^https?:\/\/[^\s|]+$/.test(d.url) || types.has(d.url))
      throw Error("Derived profiles require unique canonical URLs.");
    types.set(d.url, d.type);
  }
  const extra = policy.derived.map((d, i) => {
    const base = d.base.split("|")[0];
    if (
      types.get(base) !== d.type &&
      base !== "http://hl7.org/fhir/StructureDefinition/" + d.type
    )
      throw Error("Missing or incompatible parent profile.");
    const seen = new Set([d.url]);
    let ancestor = base;
    while (types.has(ancestor)) {
      if (seen.has(ancestor)) throw Error("Circular profile inheritance.");
      seen.add(ancestor);
      const parent = policy.derived.find((p) => p.url === ancestor);
      if (!parent) break;
      ancestor = parent.base.split("|")[0];
    }
    const paths = new Set(
      d.required.map((p) =>
        p.startsWith(d.type + ".") ? p.slice(d.type.length + 1) : p,
      ),
    );
    if (
      !paths.size ||
      [...paths].some(
        (p) =>
          !/^([a-zA-Z][a-zA-Z0-9]*\.)*[a-zA-Z][a-zA-Z0-9]*(\[x\])?$/.test(p),
      )
    )
      throw Error("Choose required element paths for the derived profile.");
    return derivedDefinition(d);
  });
  const ids = new Set<string>();
  for (const rule of policy.rules.filter((r) => r.enabled)) {
    if (!rule.id || ids.has(rule.id))
      throw Error("Each active profile rule needs a unique ID.");
    ids.add(rule.id);
    if (
      !["common", "specific", "fallback"].includes(rule.group) ||
      types.get(rule.profile) !== rule.type
    )
      throw Error(
        "Rule target unavailable. Check the resource type, profile canonical and IG version.",
      );
  }
  return extra;
}
const safeType = (t: string) =>
  /^[A-Z][A-Za-z0-9]{0,63}$/.test(t) ? t : "Resource";
const safePath = (p: string) =>
  p
    .replace(/\[\d+\]/g, "")
    .split(".")
    .map((s) =>
      /^(?:[a-zA-Z_][a-zA-Z0-9_]*|ofType\([a-zA-Z]+\))$/.test(s)
        ? s
        : "[field]",
    )
    .join(".");
const codes: Record<string, string> = {
  "Required field is missing": "FS1011",
  "Invalid FHIR date": "FS1014",
};
type Diagnostic = {
  type?: string;
  path?: string[];
  message?: string;
  expected?: string;
};
function describe(
  item: Diagnostic,
): Pick<ProfileIssue, "message" | "hint" | "code"> {
  const code = item.type && /^FS\d+$/.test(item.type) ? item.type : "PROFILE";
  if (code === "FS1011")
    return {
      code,
      message: "Required field is missing",
      hint: "Map a source field or request the missing information. Do not invent a value.",
    };
  if (item.expected === "date")
    return {
      code,
      message: "Invalid FHIR date",
      hint: "Check the source date format before mapping.",
    };
  if (code === "FS1014")
    return {
      code,
      message: "Profile value constraint failed",
      hint: "Verify the selected profile and required coding or fixed value.",
    };
  return {
    code,
    message: "FHIR constraint failed",
    hint: "Inspect the profile constraint and the source-to-target mapping.",
  };
}
type Check = { valid: boolean; errors?: Diagnostic[]; warnings?: Diagnostic[] };
async function matches(ctx: Fhir, rule: Decision, row: Resource) {
  const expression = rule.expression.trim();
  if (!expression) return true;
  let result;
  try {
    result = await ctx.evaluate(expression, row);
  } catch {
    throw Error(
      "Decision " + rule.label + " failed. Check the FHIRPath expression.",
    );
  }
  if (
    !Array.isArray(result) ||
    result.length > 1 ||
    (result.length === 1 && typeof result[0] !== "boolean")
  )
    throw Error(
      "Decision " +
        rule.label +
        " must return a single Boolean or an empty collection.",
    );
  return result[0] === true;
}

/** Inspect immutable input. Only aggregate diagnostics and rule metadata leave the engine. */
export async function checkProfiles(
  input: unknown,
  policy: Policy,
  onAssign?: (resource: object, canonical: string) => void,
  baseline?: Awaited<ReturnType<typeof validate>>,
): Promise<ProfileResult> {
  policy = resolveConditions(policy);
  const { Fhir } = await loadWasm();
  const rows = entries(input);
  const warnings = ["Terminology bindings are not checked locally."];
  const extra = definitions(policy, warnings);
  const routes: RouteStat[] = policy.rules.map((r) => ({
    ...r,
    matched: 0,
    assigned: 0,
    failed: 0,
  }));
  const result: ProfileResult = {
    checked: rows.length,
    baseFailed: 0,
    profileFailed: 0,
    valid: false,
    conflicts: 0,
    unmatched: 0,
    assignments: 0,
    packages: policy.packages.map((p) => p.name + "@" + p.version),
    mode: policy.mode,
    strict: policy.strict,
    warnings: [...new Set(warnings)],
    routes,
    issues: [],
  };
  const blocks = validationBlocks(policy);
  for (const row of rows) blocks.base.check(safeType(row.resource.resourceType), row.path);
  const grouped = new Map<string, ProfileIssue>();
  const occurrences = new Set<string>();
  const badBase = new Set<string>(),
    badProfiles = new Set<string>();
  function record(
    row: Entry,
    path: string,
    issue: Pick<ProfileIssue, "severity" | "code" | "message" | "hint">,
    profiles: string[],
    rules: RouteStat[],
  ) {
    const type = safeType(row.resource.resourceType);
    const field = path ? type + "." + safePath(path) : type;
    const scope = issue.code === "CONFLICT" || issue.code === "UNMATCHED"
      ? blocks.routing : profiles[0] === "R4" ? blocks.base : blocks.guide(profiles[0]);
    scope.record(row.path, {...issue,type,path:field,count:1,profiles,rules:rules.map(r=>r.id)});
    const key = JSON.stringify([field, issue.code, issue.severity]);
    const occurrence = JSON.stringify([
      row.path,
      path,
      issue.code,
      issue.severity,
    ]);
    const finding: ProfileIssue = grouped.get(key) ?? {
      ...issue,
      type,
      path: field,
      count: 0,
      profiles: [],
      rules: [],
    };
    if (!occurrences.has(occurrence)) {
      finding.count++;
      occurrences.add(occurrence);
    }
    for (const url of profiles)
      if (!finding.profiles.includes(url)) finding.profiles.push(url);
    for (const r of rules)
      if (!finding.rules.includes(r.id)) finding.rules.push(r.id);
    grouped.set(key, finding);
  }
  const loc = new Map(rows.map((row) => [row.path, row]));
  const base = baseline ?? (await validate(input));
  for (const item of base.issues) {
    const owner =
      item.path.match(/^\$(?:\[\d+\])?(?:\.entry\[\d+\]\.resource)*/)?.[0] ??
      "$";
    const row = loc.get(owner) ?? {
      path: owner,
      resource: { resourceType: "Resource" },
    };
    const code =
      codes[item.message] ??
      (/^FS\d+$/.test(item.message)
        ? item.message
        : "BASE_" + item.message.replace(/\W/g, "_").toUpperCase());
    record(
      row,
      item.path.slice(owner.length + 1),
      { severity: item.severity, code, message: item.message, hint: item.hint },
      ["R4"],
      [],
    );
    if (item.severity === "error") badBase.add(row.path);
  }
  const assignments = new Map<string, Map<Entry, RouteStat[]>>();
  let ctx: Fhir;
  try {
    ctx = await Fhir.fromPackages(
      "R4",
      policy.packages.map((p) => p.bytes),
      extra,
    );
  } catch {
    throw Error(
      "Unable to load the R4 profile context. Check package versions, dependencies and derived profiles.",
    );
  }
  try {
    const active = routes.filter((r) => r.enabled);
    const groups = new Map<string, RoutingCount>();
    for (const rule of active) {
      groups.set(rule.type, {
        type: rule.type, total: 0, matched: 0, overlap: 0, unmatched: 0, overlapRules: [],
      });
    }
    result.routing = [...groups.values()];
    for (const row of rows) {
      const group = groups.get(row.resource.resourceType);
      if (!group) continue;
      blocks.routing.check(safeType(row.resource.resourceType), row.path);
      group.total++;
      const rules = active.filter((r) => r.type === row.resource.resourceType);
      const hit: RouteStat[] = [];
      for (const r of rules) {
        if (r.group !== "fallback" && (await matches(ctx, r, row.resource))) {
          r.matched++;
          hit.push(r);
        }
      }
      const chosen = hit.filter((r) => r.group === "common");
      const candidates = hit.filter((r) => r.group === "specific");
      if (!candidates.length) {
        for (const r of rules) {
          if (r.group === "fallback" && (await matches(ctx, r, row.resource))) {
            r.matched++;
            candidates.push(r);
          }
        }
      }
      // Count each resource once, before applying the overlap policy.
      if (candidates.length) group.matched++;
      if (candidates.length > 1) {
        group.overlap++;
        for (const rule of candidates) {
          if (!group.overlapRules.includes(rule.id)) group.overlapRules.push(rule.id);
        }
      }
      if (!candidates.length) {
        group.unmatched++;
        result.unmatched++;
        record(
          row,
          "",
          {
            severity: policy.strict ? "error" : "warning",
            code: "UNMATCHED",
            message: "No specific profile matched",
            hint: "Review classification rules or add an explicit fallback.",
          },
          [],
          rules.filter((r) => r.group !== "common"),
        );
      } else if (policy.mode === "unique" && candidates.length > 1) {
        result.conflicts++;
        record(
          row,
          "",
          {
            severity: "error",
            code: "CONFLICT",
            message: "Multiple profile rules matched",
            hint: "Disambiguate the conditions or use Collect for compatible profiles.",
          },
          candidates.map((r) => r.profile),
          candidates,
        );
      } else
        chosen.push(
          ...(policy.mode === "first" ? candidates.slice(0, 1) : candidates),
        );
      for (const r of chosen) {
        r.assigned++;
        const bucket =
          assignments.get(r.profile) ?? new Map<Entry, RouteStat[]>();
        const by = bucket.get(row) ?? [];
        if (!by.length) {
          onAssign?.(row.resource, r.profile);
          result.assignments++;
        }
        by.push(r);
        bucket.set(row, by);
        assignments.set(r.profile, bucket);
      }
    }
    for (const [url, bucket] of assignments) {
      const list = [...bucket.keys()];
      const guide = blocks.guide(url);
      for (const row of list) guide.check(safeType(row.resource.resourceType),row.path);
      for (let start = 0; start < list.length; start += 512) {
        const batch = list.slice(start, start + 512);
        let checks: Check[];
        try {
          checks = await ctx.validateMany(
            batch.map((r) => r.resource),
            url,
          );
        } catch {
          throw Error(
            "Profile validation unavailable. Check the canonical URL and dependencies for " +
              url,
          );
        }
        if (checks.length !== batch.length)
          throw Error("Incomplete profile validation results.");
        checks.forEach((check, i) => {
          const row = batch[i],
            rules = bucket.get(row)!;
          if (!check.valid) {
            badProfiles.add(row.path);
            for (const r of rules) r.failed++;
            if (!check.errors?.length)
              throw Error("Incomplete profile error report.");
          }
          for (const severity of ["error", "warning"] as const) {
            for (const diagnostic of (severity === "error"
              ? check.errors
              : check.warnings) ?? []) {
              const segments = diagnostic.path ?? [];
              const tail =
                segments[0] === row.resource.resourceType
                  ? segments.slice(1)
                  : segments;
              const missing = diagnostic.message?.match(
                /Required element '([^']+)' is missing/,
              )?.[1];
              record(
                row,
                [...tail, ...(missing ? [missing] : [])].join("."),
                { severity, ...describe(diagnostic) },
                [url],
                rules,
              );
            }
          }
        });
      }
    }
  } finally {
    ctx.free();
  }
  result.blocks = blocks.finish();
  result.baseFailed = badBase.size;
  result.profileFailed = badProfiles.size;
  result.issues = [...grouped.values()].sort(
    (a, b) => a.severity.localeCompare(b.severity) || b.count - a.count,
  );
  result.valid =
    base.valid &&
    !badProfiles.size &&
    !result.issues.some((i) => i.severity === "error");
  return result;
}
