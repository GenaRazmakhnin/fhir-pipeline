import type { FileReport } from "./assessment.ts";
import type { ProfileResult } from "./profileTypes.ts";
import type { Report } from "./runtime.ts";
import { metrics, breakdown } from "./conformance.ts";

export const categories = [
  "Missing",
  "Format",
  "Code",
  "Reference",
  "Invariant",
  "Other",
] as const;
export type Category = (typeof categories)[number];
export type Source = {
  files?: FileReport[];
  input?: unknown;
  report?: Report;
  profiles?: ProfileResult;
};

export function category(message: string, code = ""): Category {
  const key = message + " " + code;
  if (/FS1011|missing|required field|empty (table|records|input)/i.test(key))
    return "Missing";
  if (/no local match|reference/i.test(key)) return "Reference";
  if (/FS1003|format|date|inconsistent types|data type|not an array/i.test(key))
    return "Format";
  if (/gender|binding|\bcode\b|terminology|value set/i.test(key)) return "Code";
  if (/constraint|invariant/i.test(key)) return "Invariant";
  return "Other";
}

type Entry = {
  type: string;
  path: string;
  message: string;
  hint: string;
  count: number;
  severity: string;
  code?: string;
};
export type FindingGroup = Entry & {
  category: Category;
  sources: number[];
};
export function aggregateMatrix({ files, report, profiles, input }: Source) {
  const groups = new Map<string, FindingGroup>();
  const types = new Set<string>();
  let checked = 0,
    affected: number | undefined,
    skipped = 0;
  function add(item: Entry, source?: number) {
    const path = item.path.replace(/\[\d+\]/g, "[]");
    const key = JSON.stringify([
      item.type,
      path,
      item.message,
      item.severity,
      item.code,
      item.hint,
    ]);
    const previous = groups.get(key);
    if (previous) {
      previous.count += item.count;
      if (source !== undefined && previous.sources.at(-1) !== source)
        previous.sources.push(source);
    } else {
      groups.set(key, {
        ...item,
        path,
        sources: source === undefined ? [] : [source],
        category: category(item.message, item.code),
      });
    }
    types.add(item.type);
  }
  if (files) {
    affected = 0;
    for (const [index, file] of files.entries()) {
      if (file.problem) skipped++;
      checked += file.checked;
      affected += file.affected;
      for (const g of file.groups) types.add(g.type);
      for (const finding of file.findings) {
        const table = file.groups.find(
          (g) =>
            g.type.startsWith("JSON · ") &&
            (finding.path === g.type.slice(7) ||
              finding.path.startsWith(g.type.slice(7) + "."))
        );
        const head = finding.path.split(".")[0];
        const type =
          table?.type ??
          (file.groups.some((g) => g.type === head)
            ? head
            : file.groups.some((g) => g.type === "JSON")
            ? "JSON"
            : "Input");
        add({ ...finding, type }, index);
      }
    }
  } else {
    checked = profiles?.checked ?? report?.checked ?? 0;
    const info = metrics(input);
    for (const type of info.groups.keys()) types.add(type);
    // validateOutput merges profile issues into the base report for the gate.
    // The structured profile result already includes R4 and preserves counts.
    if (profiles) {
      for (const {
        type,
        path,
        message,
        hint,
        count,
        severity,
        code,
      } of profiles.issues) {
        add({ type, path, message, hint, count, severity, code });
      }
    }
    for (const item of breakdown(info, profiles ? [] : report?.issues ?? [])) {
      add({
        ...item,
        path: item.path === "$" ? item.type : item.type + "." + item.path,
      });
    }
  }
  const issues = [...groups.values()].sort(
    (a, b) => a.severity.localeCompare(b.severity) || b.count - a.count
  );
  const total = (severity: string) =>
    issues.reduce((n, i) => n + (i.severity === severity ? i.count : 0), 0);
  return {
    issues,
    types: [...types],
    checked,
    affected,
    skipped,
    errors: total("error"),
    warnings: total("warning"),
  };
}
export type Matrix = ReturnType<typeof aggregateMatrix>;
export function filterMatrix(matrix: Matrix, severity: string, search: string) {
  const query = search.trim().toLowerCase();
  const issues = matrix.issues.filter(
    (i) =>
      (severity === "all" || i.severity === severity) &&
      [i.type, i.path, i.message, i.category, i.code].some((value) =>
        value?.toLowerCase().includes(query)
      )
  );
  const rows = new Map<
    string,
    { type: string; total: number; counts: Map<Category, number> }
  >();
  for (const type of matrix.types) {
    if (!query || type.toLowerCase().includes(query))
      rows.set(type, { type, total: 0, counts: new Map() });
  }
  let max = 0;
  for (const i of issues) {
    const row = rows.get(i.type) ?? {
      type: i.type,
      total: 0,
      counts: new Map<Category, number>(),
    };
    row.total += i.count;
    const count = (row.counts.get(i.category) ?? 0) + i.count;
    row.counts.set(i.category, count);
    max = Math.max(max, count);
    rows.set(i.type, row);
  }
  return {
    issues,
    rows: [...rows.values()].sort(
      (a, b) => b.total - a.total || a.type.localeCompare(b.type)
    ),
    max,
  };
}

export type MatrixOutput = Pick<
  FileReport,
  "checked" | "affected" | "errors" | "warnings" | "findings"
> & {
  types: string[];
  step: number;
};

// A preview replaces the contribution of one verified file, never the snapshot.
export function previewRows(
  files: FileReport[],
  path: string,
  output: MatrixOutput
) {
  return files.map((f) =>
    f.path !== path
      ? f
      : {
          ...f,
          checked: output.checked,
          affected: output.affected,
          errors: output.errors,
          warnings: output.warnings,
          findings: output.findings,
          groups: output.types.map((type) => ({
            type,
            fields: [],
            total: 0,
            bucketSize: 0,
          })),
        }
  );
}
