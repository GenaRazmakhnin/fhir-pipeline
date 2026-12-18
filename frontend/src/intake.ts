import type { FileReport } from "./assessment.ts";
type File = FileReport & { hash?: string };
export function isOther(f: File) {
  return !f.problem && (f.kind === "Mixed" || f.kind === "JSON");
}
export function folderOf(path: string, root: string) {
  const relative =
    root && path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
  return relative.includes("/") ? relative.split("/")[0] : "";
}
export function intake(files: File[], root: string) {
  const seen = new Map<string, string>();
  const duplicates: { path: string; original: string }[] = [];
  const folders = new Map<
    string,
    { name: string; formats: Set<string>; count: number; review: number }
  >();
  const types = new Map<string, number>();
  const kinds = new Map<string, number>();
  const tasks: {
    path: string;
    name: string;
    label: string;
    rank: number;
    count: number;
    message: string;
  }[] = [];
  let checked = 0,
    affected = 0,
    other = 0;
  for (const f of [...files].sort(
    (a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path)
  )) {
    const name = folderOf(f.path, root);
    const folder = folders.get(name) ?? {
      name,
      formats: new Set<string>(),
      count: 0,
      review: 0,
    };
    folders.set(name, folder);
    folder.count++;
    const ext = f.path.split(".").at(-1)?.toUpperCase() ?? "";
    const kind = f.problem
      ? "Unchecked"
      : f.kind === "Mixed"
      ? "Mixed"
      : f.kind === "Bundle" || f.kind === "FHIR"
      ? "FHIR"
      : ext === "CSV" || ext === "TSV"
      ? "Tables"
      : "JSON";
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    folder.formats.add(
      kind === "FHIR" ? "FHIR " + (f.kind === "Bundle" ? "Bundle" : ext) : ext
    );
    checked += f.checked;
    affected += f.affected;
    if (!f.problem) {
      for (const g of f.groups) {
        if (g.type === "JSON" || g.type.startsWith("JSON · ")) other += g.total;
        else types.set(g.type, (types.get(g.type) ?? 0) + g.total);
      }
    }
    const copy = f.hash && !f.problem ? seen.get(f.hash) : undefined;
    if (copy) duplicates.push({ path: f.path, original: copy });
    if (!f.problem && f.hash && !copy) seen.set(f.hash, f.path);
    if (!f.problem && !f.errors && !f.warnings && !copy && f.size !== 0)
      continue;
    folder.review++;
    const issue = [...f.findings].sort(
      (a, b) => a.severity.localeCompare(b.severity) || b.count - a.count
    )[0];
    const rank = f.problem ? 0 : f.errors ? 1 : f.size === 0 ? 2 : copy ? 3 : 4;
    const label = ["Unchecked", "Error", "Empty", "Copy", "Warning"][rank];
    const message =
      f.size === 0
        ? "Empty file"
        : f.problem ||
          (copy && !f.errors
            ? "Same contents as " + copy.split("/").at(-1)
            : issue
            ? [issue.path === "JSON" ? "" : issue.path, issue.message]
                .filter(Boolean)
                .join(" · ")
            : label);
    tasks.push({
      path: f.path,
      name: f.path.split("/").at(-1)!,
      rank,
      label,
      count: f.errors || f.warnings,
      message,
    });
  }
  return {
    folders: [...folders.values()].sort(
      (a, b) => b.review - a.review || a.name.localeCompare(b.name)
    ),
    kinds: [...kinds].sort((a, b) => b[1] - a[1]),
    types: [...types].sort((a, b) => b[1] - a[1]),
    tasks: tasks.sort(
      (a, b) =>
        a.rank - b.rank || b.count - a.count || a.path.localeCompare(b.path)
    ),
    duplicates,
    checked,
    affected,
    other,
  };
}
