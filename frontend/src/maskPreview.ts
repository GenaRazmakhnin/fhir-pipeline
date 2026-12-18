import { applyMask, type MaskConfig } from "./mask.ts";
import type { Group } from "./completeness.ts";

// The policy engine uses dotted paths without array offsets. Only aggregate
// JSON profiles distinguish the path of an array from that of its members.
export function maskGroups(groups: Group[]): Group[] {
  return groups
    .filter((g) => !g.type.startsWith("JSON · "))
    .map((group) => {
      const fields = new Map<string, Group["fields"][number]>();
      for (const field of group.fields) {
        if (
          !field.present ||
          field.path.includes("\\") ||
          field.path.startsWith("$") ||
          !field.path
        )
          continue;
        const path =
          group.type === "JSON" ? field.path.replaceAll("[]", "") : field.path;
        if (!path || path === "resourceType" || path.split(".").some((k) => !k))
          continue;
        if (!fields.has(path) || field.path === path)
          fields.set(path, { ...field, path });
      }
      return {
        ...group,
        fields: [...fields.values()].sort((a, b) =>
          a.path.localeCompare(b.path)
        ),
      };
    });
}

// Never clone a record, even as a fallback for unfamiliar field types.
function sample(path: string, observed?: string[]) {
  const key = path.split(".").at(-1)!.toLowerCase();
  if (observed?.includes("boolean")) return true;
  if (observed?.includes("number")) return 42;
  if (/datetime$|^issued$|^authoredon$/.test(key))
    return "2024-01-15T10:30:00Z";
  if (/date$|^dob$/.test(key)) return "2000-01-15";
  if (key === "id") return "demo-01";
  if (key === "reference") return "Patient/demo-01";
  if (key === "fullurl") return "https://example.org/Patient/demo-01";
  if (key === "email") return "alex@example.org";
  if (key === "given" || key === "firstname") return "Alex";
  if (key === "family" || key === "lastname") return "Example";
  if (key === "name") return "Alex Example";
  if (key === "status") return "final";
  if (key === "system") return "https://example.org/system";
  if (key === "code") return "DEMO";
  if (key === "city") return "Example City";
  return "Sample";
}

type Tree = Record<string, unknown>;
function read(tree: unknown, path: string) {
  for (const part of path.split(".")) {
    if (Array.isArray(tree)) tree = tree[0];
    if (!tree || typeof tree !== "object" || !Object.hasOwn(tree, part))
      return undefined;
    tree = (tree as Tree)[part];
  }
  if (Array.isArray(tree)) tree = tree[0];
  return tree && typeof tree === "object"
    ? "{ … }"
    : tree === undefined
    ? undefined
    : String(tree);
}

export async function previewMask(group: Group, config: MaskConfig) {
  const source: Tree = Object.create(null);
  if (group.type !== "JSON") source.resourceType = group.type;
  const fields = new Map(group.fields.map((f) => [f.path, f]));
  const parents = new Set<string>();
  for (const field of group.fields) {
    let path = field.path;
    while (path.includes(".")) {
      path = path.slice(0, path.lastIndexOf("."));
      parents.add(path);
    }
  }
  for (const field of group.fields) {
    let node = source;
    const parts = field.path.split(".");
    for (let i = 0; i < parts.length; i++) {
      const key = parts[i];
      const path = parts.slice(0, i + 1).join(".");
      const observed = fields.get(path)?.quality?.observed;
      if (!Object.hasOwn(node, key)) {
        const value = parents.has(path)
          ? Object.create(null)
          : sample(path, observed);
        node[key] = observed?.includes("array") ? [value] : value;
      }
      const child = node[key];
      node = (Array.isArray(child) ? child[0] : child) as Tree;
    }
  }
  const { output } = await applyMask(source, config);
  return new Map(
    group.fields.map(({ path }) => [
      path,
      { before: read(source, path), after: read(output, path) },
    ])
  );
}
