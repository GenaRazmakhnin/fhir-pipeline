import type { Policy, ProfileIssue, ValidationBlock } from "./profileTypes.ts";

// Resource keys live only during validation. Report counts stay independent
// even if two guides reject the same field or a rule assigns several profiles.
export function validationBlocks(policy: Policy) {
  const owners = new Map(
    policy.packages.flatMap((pkg) =>
      pkg.profiles.map((p) => [p.url, pkg] as const)
    )
  );
  const blocks = new Map<string, ReturnType<typeof create>>();
  function create(title: string, kind: ValidationBlock["kind"]) {
    const types = new Map<
      string,
      { checked: Set<string>; failed: Set<string> }
    >();
    const issues = new Map<
      string,
      { finding: ProfileIssue; seen: Set<string> }
    >();
    return {
      check(type: string, key: string) {
        const bucket = types.get(type) ?? {
          checked: new Set<string>(),
          failed: new Set<string>(),
        };
        bucket.checked.add(key);
        types.set(type, bucket);
      },
      record(key: string, item: ProfileIssue) {
        if (item.severity === "error") types.get(item.type)?.failed.add(key);
        const id = JSON.stringify([item.path, item.code, item.severity]);
        let slot = issues.get(id);
        if (!slot) {
          slot = {
            finding: {
              ...item,
              profiles: [...item.profiles],
              rules: [...item.rules],
            },
            seen: new Set(),
          };
          issues.set(id, slot);
        }
        slot.seen.add(key);
        for (const p of item.profiles)
          if (!slot.finding.profiles.includes(p)) slot.finding.profiles.push(p);
        for (const r of item.rules)
          if (!slot.finding.rules.includes(r)) slot.finding.rules.push(r);
      },
      finish(): ValidationBlock {
        const resources = Array.from(types, ([type, t]) => ({
          type,
          checked: t.checked.size,
          failed: t.failed.size,
        }));
        return {
          title,
          kind,
          resources,
          checked: resources.reduce((a, t) => a + t.checked, 0),
          failed: resources.reduce((a, t) => a + t.failed, 0),
          issues: Array.from(issues.values(), ({ finding, seen }) => ({
            ...finding,
            count: seen.size,
          })),
        };
      },
    };
  }
  function block(name: string, kind: ValidationBlock["kind"]) {
    const key = kind + ":" + name;
    if (!blocks.has(key)) blocks.set(key, create(name, kind));
    return blocks.get(key)!;
  }
  const base = block("FHIR R4", "base");
  function guide(url: string) {
    const pkg = owners.get(url);
    return block(
      pkg ? pkg.name + " " + pkg.version : "Local profiles",
      "guide"
    );
  }
  for (const r of policy.rules) if (r.enabled) guide(r.profile);
  const routing = block("Profile selection", "routing");
  return {
    base,
    guide,
    routing,
    finish: () =>
      Array.from(blocks.values(), (b) => b.finish()).filter(
        (b) => b.kind !== "routing" || b.checked || b.issues.length
      ),
  };
}
