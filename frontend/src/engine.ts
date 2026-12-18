import { expandFml } from "./conditions.ts";
import type { Policy } from "./profileTypes.ts";
import { derivedDefinition } from "./exportDerived.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Fhir } from "@octofhir/wasm-r4";

async function loadR4() {
  const api = await import("@octofhir/wasm-r4");
  // Vite may move the JS wrapper into its prebundle cache. Resolve the binary independently.
  if (typeof window !== "undefined") {
    const wasm = await import("@octofhir/wasm-r4/octofhir_wasm_bg.wasm?url");
    await api.default({ module_or_path: wasm.default });
  } else {
    await api.default();
  }
  return api;
}

let ready: ReturnType<typeof loadR4> | undefined;
const engine = () => (ready ??= loadR4());

type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function inspectIG(ig: Uint8Array) {
  const { readPackage } = await engine();
  const { manifest, resources } = readPackage(ig);
  const profiles = (resources as JsonObject[])
    .filter(
      (r) =>
        r.resourceType === "StructureDefinition" &&
        r.kind === "resource" &&
        r.derivation === "constraint",
    )
    .map((r) => ({
      url: String(r.url),
      name: String(r.title || r.name || r.url),
      type: String(r.type),
    }));
  return {
    name: String(manifest.name),
    version: String(manifest.version),
    profiles,
  };
}

export async function fhirContext(ig?: Uint8Array, policy?: Policy) {
  const { Fhir } = await engine();
  const archives = policy?.packages.map((p) => p.bytes) ?? [];
  if (
    ig &&
    !policy?.packages.some(
      (p) => p.bytes === ig || p.hash === bytesToHex(sha256(ig)),
    )
  )
    archives.push(ig);
  return Fhir.fromPackages(
    "R4",
    archives,
    policy?.derived.map(derivedDefinition) ?? [],
  );
}
async function withContext<T>(
  ig: Uint8Array | undefined,
  run: (ctx: Fhir) => Promise<T>,
  policy?: Policy,
) {
  const ctx = await fhirContext(ig, policy);
  try {
    return await run(ctx);
  } finally {
    ctx.free();
  }
}

// Suggest only known direct mappings. Never insert user values into FML source.
export function propose(input: unknown): string {
  const row = Array.isArray(input) ? input.find(object) : input;
  if (!object(row) || row.resourceType) return "";
  const wrapper = Object.keys(row).find(
    (k) => /^(patient|person|demographics)$/i.test(k) && object(row[k]),
  );
  const src = (wrapper ? row[wrapper] : row) as JsonObject;
  function field(...aliases: string[]) {
    const keys = Object.keys(src).filter(
      (k) =>
        /^[a-zA-Z][a-zA-Z0-9_]*$/.test(k) &&
        !object(src[k]) &&
        !Array.isArray(src[k]),
    );
    for (const alias of aliases) {
      const key = keys.find(
        (k) => k.toLowerCase().replaceAll("_", "") === alias,
      );
      if (key) return "p." + key;
    }
  }
  const id = field("patientid", "uid", "mrn", "identifier", "id");
  const given = field("given", "givenname", "firstname");
  const family = field("family", "familyname", "lastname", "surname");
  const full = field("fullname", "fio", "name");
  const dob = field("birthdate", "dateofbirth", "dob", "birthday");
  const gender = field("gender", "sex");
  const rules = [];
  if (id)
    rules.push(`    ${id} as i -> tgt.identifier as ident then {
      i -> ident.value = append(i);
    };`);
  if (given || family || full) {
    const fields = [];
    if (given) fields.push(`      ${given} as g -> n.given = g;`);
    if (family) fields.push(`      ${family} as f -> n.family = f;`);
    if (full) fields.push(`      ${full} as t -> n.text = t;`);
    rules.push(`    p -> tgt.name as n then {
${fields.join("\n")}
    };`);
  }
  if (dob) rules.push(`    ${dob} as d -> tgt.birthDate = d;`);
  if (gender) rules.push(`    ${gender} as s -> tgt.gender = s;`);
  if (!rules.length) return "";
  return `map "http://example.org/StructureMap/ToPatient" = "ToPatient"
uses "http://hl7.org/fhir/StructureDefinition/Patient" as target

group ToPatient(source src, target tgt : Patient) {
  src${wrapper ? "." + wrapper : ""} as p then {
${rules.join("\n")}
  };
}`;
}

export async function transform(
  input: unknown,
  map: string,
  ig?: Uint8Array,
  policy?: Policy,
): Promise<unknown> {
  map = expandFml(map, policy);
  return withContext(
    ig,
    async (ctx) => {
      const diagnostics: { severity: string; message: string }[] =
        ctx.fmlCheck(map);
      const errors = diagnostics.filter((d) => d.severity === "error");
      if (errors.length)
        throw new Error(errors.map((d) => d.message).join("\n"));
      const results = [];
      for (const row of Array.isArray(input) ? input : [input]) {
        const { target, warnings, produced } = await ctx
          .fmlTransform(map, row)
          .catch(() => {
            throw new Error(
              "Execution failed. Check input types and mapping expressions.",
            );
          });
        if (warnings?.length)
          throw new Error(
            "Mapping warnings. Check code translations and source types.",
          );
        if (produced?.length)
          throw new Error(
            "Mapping produced extra resources. Map them into a Bundle to keep all results.",
          );
        if (
          !object(target) ||
          !target.resourceType ||
          Object.keys(target).length === 1
        ) {
          throw new Error(
            "No fields mapped. Check the FML source paths against the input structure.",
          );
        }
        results.push(target);
      }
      return Array.isArray(input) ? results : results[0];
    },
    policy,
  );
}

export type Issue = {
  severity: "error" | "warning";
  path: string;
  message: string;
  hint: string;
};
type Diagnostic = {
  path?: string[];
  message?: string;
  type?: string;
  expected?: string;
};
function suggestion(issue: Diagnostic) {
  if (issue.expected === "date")
    return "Use a calendar date in YYYY-MM-DD format, or YYYY / YYYY-MM for partial dates.";
  switch (issue.type) {
    case "FS1011":
      return "Add an FML rule for the required element and check for missing source values.";
    case "FS1001":
      return "Check the target property spelling and the FHIR R4 resource type.";
    case "FS1003":
      return "Map repeated elements to a JSON array, even when only one item is present.";
    case "FS1002":
      return "Verify resourceType and load the matching R4 profile.";
    default:
      return "Check this target path against the selected profile and adjust the FML rule.";
  }
}

function calendarDate(date: string) {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(date);
  if (!m || +m[1] === 0) return false;
  const month = Number(m[2] ?? 1),
    day = Number(m[3] ?? 1);
  const parsed = new Date(0);
  parsed.setUTCFullYear(+m[1], month - 1, day);
  return (
    parsed.getUTCFullYear() === +m[1] &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function administrativeGender(value: unknown) {
  return (
    typeof value === "string" &&
    ["male", "female", "other", "unknown"].includes(value)
  );
}

// Only send a format assertion if all observed, non-null values pass locally.
export function formatHints(input: unknown) {
  const hints = new Map<string, string>();
  function visit(value: unknown, path: string, depth: number) {
    if (depth > 24 || path.length > 100) return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child, path + "[]", depth + 1);
      return;
    }
    if (!object(value)) return;
    for (const [key, v] of Object.entries(value)) {
      if (v == null || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) continue;
      const next = path + "." + key;
      if (hints.get(next) === "") continue;
      const k = key.toLowerCase().replaceAll("_", "");
      if (["dob", "birthdate", "dateofbirth"].includes(k))
        hints.set(
          next,
          typeof v === "string" && calendarDate(v) ? "FHIR date" : "",
        );
      else if (k === "gender")
        hints.set(
          next,
          administrativeGender(v)
            ? "FHIR R4 AdministrativeGender code syntax"
            : "",
        );
      else visit(v, next, depth + 1);
    }
  }
  visit(input, "$", 0);
  return [...hints]
    .filter(([, kind]) => kind)
    .slice(0, 12)
    .map(([path, kind]) => path + " · all observed values match " + kind);
}

export async function validate(
  input: unknown,
  ig?: Uint8Array,
  profile?: string,
) {
  const kind =
    ig && profile
      ? (await inspectIG(ig)).profiles.find((p) => p.url === profile)?.type
      : undefined;
  return withContext(ig, async (ctx) => {
    const issues: Issue[] = [];
    let checked = 0;
    let matched = false;
    async function visit(r: unknown, path: string, root = false) {
      if (!object(r) || typeof r.resourceType !== "string" || !r.resourceType) {
        issues.push({
          severity: "error",
          path: path + ".resourceType",
          message: "Missing resourceType",
          hint: "Transform the source into a FHIR R4 resource first.",
        });
        return;
      }
      checked++;
      const selected = profile && (kind ? kind === r.resourceType : root);
      if (selected) matched = true;
      // FHIRSchema already checks nested Bundle resources. Re-run only when applying a custom profile.
      if (root || selected) {
        const result = await ctx
          .validate(r, selected ? profile : undefined)
          .catch(() => {
            throw new Error(
              "Cannot validate resource. Check its type and profile dependencies.",
            );
          });
        for (const severity of ["error", "warning"] as const) {
          for (const item of (result[severity + "s"] ?? []) as Diagnostic[]) {
            const segments = item.path ?? [];
            const tail =
              segments[0] === r.resourceType ? segments.slice(1) : segments;
            const missing = item.message?.match(
              /Required element '([^']+)' is missing/,
            );
            issues.push({
              severity,
              path: [path, ...tail, ...(missing ? [missing[1]] : [])].join("."),
              message: missing
                ? "Required field is missing"
                : item.expected === "date"
                  ? "Invalid FHIR date"
                  : item.type || "Invalid resource",
              hint: suggestion(item),
            });
          }
        }
      }
      if (r.resourceType === "Bundle" && Array.isArray(r.entry)) {
        for (const [i, entry] of r.entry.entries()) {
          if (object(entry) && "resource" in entry)
            await visit(entry.resource, path + ".entry[" + i + "].resource");
        }
      }
      if (r.resourceType === "Patient") {
        if ("gender" in r && !administrativeGender(r.gender)) {
          issues.push({
            severity: "error",
            path: path + ".gender",
            message: "Invalid administrative gender",
            hint: "Translate the source code to male, female, other or unknown using an approved ConceptMap.",
          });
        }
        if (
          typeof r.birthDate === "string" &&
          !calendarDate(r.birthDate) &&
          !issues.some((i) => i.path === path + ".birthDate")
        ) {
          issues.push({
            severity: "error",
            path: path + ".birthDate",
            message: "Invalid calendar date",
            hint: "Check year, month and day before copying the value into birthDate.",
          });
        }
      }
    }
    if (Array.isArray(input)) {
      for (const [i, r] of input.entries())
        await visit(r, "$[" + i + "]", true);
      if (!input.length)
        issues.push({
          severity: "error",
          path: "$",
          message: "Empty input",
          hint: "Provide at least one FHIR resource.",
        });
    } else await visit(input, "$", true);
    if (profile && !matched)
      issues.push({
        severity: "error",
        path: "$",
        message: "No resources match this profile",
        hint: "Select a profile for the target resource type.",
      });
    const unique = Array.from(
      new Map(issues.map((i) => [JSON.stringify(i), i])).values(),
    );
    return {
      valid: !unique.some((i) => i.severity === "error"),
      checked,
      issues: unique,
    };
  });
}
