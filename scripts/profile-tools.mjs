import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { z } from "zod";
import { readPackage } from "@octofhir/wasm-r4";
import { readIG, checkProfiles } from "../frontend/src/profiles.ts";
import { suggestRules } from "../frontend/src/profilePolicy.ts";

const name = z.string().min(1).max(256),
  url = z.string().min(1).max(2048);
const rule = z.object({
  id: name,
  type: name,
  label: name,
  profile: url,
  group: z.enum(["common", "specific", "fallback"]),
  enabled: z.boolean(),
  condition: name.optional(),
  expression: z.string().max(8192),
});
const child = z.object({
  type: name,
  name,
  url,
  base: url,
  required: z.array(name).min(1).max(100),
});
export const manifest = z.object({
  packages: z.array(z.object({ name, version: name, hash: name })).max(32),
  conditions: z
    .array(z.object({ name, expression: z.string().min(1).max(8192) }))
    .max(256)
    .optional(),
  rules: z.array(rule).max(256),
  derived: z.array(child).max(64),
  mode: z.enum(["unique", "first", "collect"]),
  strict: z.boolean(),
});
const root =
  process.env.FHIR_IG_DIR ||
  fileURLToPath(new URL("../frontend/src/fixtures/", import.meta.url));
async function catalog() {
  const files = (await readdir(root, { withFileTypes: true })).filter(
    (e) => e.isFile() && !e.name.startsWith(".") && e.name.endsWith(".tgz")
  );
  if (files.length > 32) throw Error();
  const result = [];
  for (const f of files) {
    const bytes = await readFile(join(root, f.name));
    if (bytes.byteLength > 32 * 1024 * 1024) throw Error();
    result.push(await readIG(new Uint8Array(bytes)));
  }
  return result;
}
function info(p) {
  return { name: p.name, version: p.version, hash: p.hash };
}
export async function resolvePolicy(config) {
  const packages = await catalog();
  const selected = config.packages.map((pin) =>
    packages.find(
      (p) =>
        p.hash === pin.hash && p.version === pin.version && p.name === pin.name
    )
  );
  if (selected.some((p) => !p)) throw Error();
  return { ...config, packages: selected };
}
async function inspect(canonical, hash) {
  const all = await catalog();
  const candidates = all.filter(
    (p) =>
      (!hash || p.hash === hash) && p.profiles.some((s) => s.url === canonical)
  );
  if (candidates.length !== 1) throw Error();
  const pkg = candidates[0];
  const sd = readPackage(pkg.bytes).resources.find(
    (s) => s.resourceType === "StructureDefinition" && s.url === canonical
  );
  const elements = (sd.snapshot?.element ?? sd.differential?.element ?? []).map(
    (e) => ({
      id: e.id ?? e.path,
      min: e.min,
      max: e.max,
      mustSupport: !!e.mustSupport,
      types: e.type?.map((t) => t.code),
      binding: e.binding?.valueSet,
      strength: e.binding?.strength,
      slices: e.slicing?.discriminator,
      invariants: e.constraint?.map((c) => c.key),
      fixed: Object.keys(e).filter((k) => /^fixed|^pattern/.test(k)),
    })
  );
  return {
    package: info(pkg),
    profile: pkg.profiles.find((s) => s.url === canonical),
    source: sd.snapshot ? "snapshot" : "differential",
    elements,
  };
}
export function profileTools(tool, file, load) {
  tool(
    "list_packages",
    "List locally installed IGs and their exact checksums. Optionally include profiles of one resource type.",
    { type: name.optional() },
    async ({ type }) =>
      (await catalog()).map((p) => ({
        ...info(p),
        dependencies: p.dependencies,
        count: p.profiles.length,
        profiles: type ? p.profiles.filter((q) => q.type === type) : undefined,
      }))
  );
  const query = { canonical: url, hash: name.optional() };
  tool(
    "inspect_profile",
    "Inspect declared profile constraints, cardinalities, slices and binding metadata.",
    query,
    ({ canonical, hash }) => inspect(canonical, hash)
  );
  tool(
    "explain_constraint",
    "Look up element constraints and invariant keys in the installed StructureDefinition.",
    { ...query, path: name },
    async ({ canonical, hash, path }) => {
      const p = await inspect(canonical, hash);
      return {
        ...p,
        elements: p.elements.filter(
          (e) =>
            e.id === path ||
            e.id.startsWith(path + ".") ||
            e.id.startsWith(path + ":")
        ),
      };
    }
  );
  tool(
    "compare_profiles",
    "Compare elements of two installed profile definitions by element id.",
    {
      left: url,
      right: url,
      leftHash: name.optional(),
      rightHash: name.optional(),
    },
    async ({ left, right, leftHash, rightHash }) => {
      const a = await inspect(left, leftHash),
        b = await inspect(right, rightHash);
      const l = new Map(a.elements.map((e) => [e.id, e])),
        r = new Map(b.elements.map((e) => [e.id, e]));
      return {
        left: a.source,
        right: b.source,
        changes: [...new Set([...l.keys(), ...r.keys()])]
          .filter(
            (id) => JSON.stringify(l.get(id)) !== JSON.stringify(r.get(id))
          )
          .map((id) => ({ id, before: l.get(id), after: r.get(id) })),
      };
    }
  );
  tool(
    "suggest_profile_rules",
    "Generate a reviewable US Core Observation decision table using installed package definitions. No automatic application.",
    { hash: name.optional() },
    async ({ hash }) => {
      const packages = (await catalog()).filter((p) =>
        hash ? p.hash === hash : p.name === "hl7.fhir.us.core"
      );
      return {
        packages: packages.map(info),
        rules: suggestRules(packages),
        derived: [],
        mode: "unique",
        strict: false,
      };
    }
  );
  const schema = { file, policy: manifest };
  const run = async ({ file, policy }) =>
    checkProfiles((await load(file)).input, await resolvePolicy(policy));
  tool(
    "simulate_decisions",
    "Count hits, assignments, conflicts and unclassified resources without showing record values.",
    schema,
    async (args) => {
      const { routes, unmatched, conflicts, assignments, checked } = await run(
        args
      );
      return {
        routes: routes.map(({ id, assigned, matched, failed }) => ({
          id,
          assigned,
          matched,
          failed,
        })),
        unmatched,
        conflicts,
        assignments,
        checked,
      };
    }
  );
  tool(
    "validate_contract",
    "Run base R4 and the selected profile rules. Return aggregate findings only.",
    schema,
    async (args) => {
      const { routes, issues, ...summary } = await run(args);
      return {
        ...summary,
        issues: issues.slice(0, 200),
        moreIssues: Math.max(0, issues.length - 200),
        routes: routes.map(({ expression, ...r }) => r),
      };
    }
  );
  tool(
    "propose_profile_override",
    "Preview a stricter child profile. Returns a new candidate manifest to review and import. Never changes an installed profile.",
    { ...schema, child, condition: z.string().max(2048) },
    async ({ file, policy, child, condition }) => {
      const candidate = {
        ...policy,
        derived: [...policy.derived, child],
        rules: [
          ...policy.rules,
          {
            id: "derived-" + child.name,
            type: child.type,
            label: child.name,
            profile: child.url,
            group: "common",
            expression: condition,
            enabled: true,
          },
        ],
      };
      const result = await run({ file, policy: candidate });
      return {
        candidate,
        valid: result.valid,
        issues: result.issues.slice(0, 100),
      };
    }
  );
}
