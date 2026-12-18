import type {
  Policy,
  PackageInfo,
  ProfileResult,
  Decision,
} from "./profileTypes.ts";
import { checkProfiles, readIG } from "./profiles.ts";
import { validate, type Issue } from "./engine.ts";

export function suggestRules(packages: PackageInfo[]): Decision[] {
  const profiles = packages.flatMap((p) => p.profiles);
  const rules: Decision[] = [];
  for (const [key, label, code] of [
    ["vital-signs", "Vital Signs", ""],
    ["heart-rate", "Heart Rate", "8867-4"],
    ["blood-pressure", "Blood Pressure", "85354-9"],
    ["respiratory-rate", "Respiratory Rate", "9279-1"],
    ["body-temperature", "Body Temperature", "8310-5"],
    ["observation-lab", "Laboratory", "laboratory"],
  ]) {
    const profile =
      "http://hl7.org/fhir/us/core/StructureDefinition/us-core-" + key;
    if (!profiles.some((p) => p.url === profile && p.type === "Observation"))
      continue;
    const coding = code && code !== "laboratory";
    const expression = coding
      ? "code.coding.where(system='http://loinc.org' and code='" +
        code +
        "').exists()"
      : "category.coding.where(system='http://terminology.hl7.org/CodeSystem/observation-category' and code='" +
        (code || "vital-signs") +
        "').exists()";
    rules.push({
      id: key,
      label,
      profile,
      type: "Observation",
      enabled: true,
      expression,
      group: code ? "specific" : "common",
    });
  }
  return rules;
}
export function demoPolicy(pkg: PackageInfo): Policy {
  const rules = suggestRules([pkg])
    .slice(0, 3)
    .map((rule) => ({
      ...rule,
      condition:
        "Is" +
        rule.label.replaceAll(" ", "").replace(/^VitalSigns$/, "VitalSign"),
    }));
  return {
    packages: [pkg],
    rules,
    conditions: rules.map(({ condition: name, expression }) => ({
      name,
      expression,
    })),
    derived: [],
    mode: "unique",
    strict: false,
  };
}
export function activePolicy(policy?: Policy) {
  return policy?.rules.some((r) => r.enabled) ? policy : undefined;
}
export function preserveRoutes(
  before: ProfileResult | undefined,
  after: ProfileResult,
) {
  if (!before) return after;
  for (const rule of before.routes) {
    const lost =
      rule.assigned -
      (after.routes.find((r) => r.id === rule.id)?.assigned ?? 0);
    if (lost > 0) {
      after.valid = false;
      after.issues.push({
        severity: "error",
        type: rule.type,
        path: rule.type,
        code: "route-loss",
        message: "Fewer resources assigned to this profile after processing",
        hint: "Check the field contract, masking and FML for removed routing keys.",
        count: lost,
        profiles: [rule.profile],
        rules: [rule.id],
      });
    }
  }
  return after;
}
type Resource = { meta?: { profile?: string[] } };
export async function validateOutput(
  data: unknown,
  options: {
    policy?: Policy;
    before?: ProfileResult;
    declare?: boolean;
    ig?: Uint8Array;
    profile?: string;
  } = {},
): Promise<{
  report: Awaited<ReturnType<typeof validate>>;
  output: unknown;
  profiles: ProfileResult | undefined;
}> {
  const { before, declare, ig, profile } = options;
  let policy = options.policy;
  // Include the optional Validate-block profile in the same report and gate.
  if (profile) {
    if (!ig) throw Error("The additional profile requires an IG package.");
    const pkg = await readIG(ig);
    const selected = pkg.profiles.find((p) => p.url === profile);
    if (!selected) throw Error("Selected profile is not available in this IG.");
    const packages = policy?.packages ?? [];
    policy = {
      mode: "unique",
      strict: false,
      derived: [],
      ...policy,
      packages: packages.some((p) => p.hash === pkg.hash)
        ? packages
        : [...packages, pkg],
      rules: [
        ...(policy?.rules ?? []),
        {
          id: "validate-block",
          type: selected.type,
          label: selected.name,
          profile,
          enabled: true,
          expression: "true",
          group: policy?.rules.some(
            (r) => r.enabled && r.type === selected.type,
          )
            ? "common"
            : "specific",
        },
      ],
    };
  }
  const report = await validate(data);
  if (!policy) return { report, output: data, profiles: undefined };
  const bound = new Map<Resource, Set<string>>();
  const candidate = declare ? structuredClone(data) : data;
  const profiles = preserveRoutes(
    before,
    await checkProfiles(
      candidate,
      policy,
      declare
        ? (r: Resource, url: string) => {
            if (!bound.has(r)) bound.set(r, new Set());
            bound.get(r)!.add(url);
          }
        : undefined,
      report,
    ),
  );
  if (
    profile &&
    !profiles.routes.find((r) => r.id === "validate-block")?.assigned
  ) {
    profiles.valid = false;
    profiles.issues.push({
      type: "Resource",
      code: "NO_TARGET",
      path: "$",
      message: "No resources match this profile",
      severity: "error",
      hint: "Select a profile matching a type in the output.",
      count: 1,
      profiles: [profile],
      rules: ["validate-block"],
    });
  }
  function merge(result: ProfileResult) {
    for (const i of result.issues) {
      if (i.profiles.length === 1 && i.profiles[0] === "R4" && !report.valid)
        continue;
      const issue: Issue = {
        severity: i.severity,
        path: i.path,
        message: i.message + " × " + i.count,
        hint: i.hint,
      };
      report.issues.push(issue);
    }
    if (!result.valid && report.issues.every((i) => i.severity !== "error"))
      report.issues.push({
        severity: "error",
        path: "$",
        message: "Profile checks failed",
        hint: "Open the contract report.",
      });
    report.valid = report.valid && result.valid;
  }
  if (!declare || !profiles.valid || !report.valid) {
    merge(profiles);
    return { report, profiles, output: data };
  }
  for (const [r, urls] of bound) {
    r.meta ??= {};
    r.meta.profile = Array.from(new Set([...(r.meta.profile ?? []), ...urls]));
  }
  // Validate the actual payload. Profile assertions can affect FHIRPath decisions.
  return validateOutput(candidate, {
    ...options,
    before: profiles,
    declare: false,
  });
}
