import Papa from "papaparse";

const MiB = 1024 * 1024;
const maxRows = 250_000;
const supported = /\.(json|jsonl|ndjson|csv|tsv)$/i;
const invalid = /[\\:\p{Cc}\p{Cf}]/u;
type Entry = { path: string; size: number; error?: string };

function columns(row: string[]) {
  const names = new Set<string>();
  return row.map((value, index) => {
    const base = value.trim() || `column_${index + 1}`;
    let name = base,
      suffix = 2;
    while (names.has(name)) name = `${base}_${suffix++}`;
    names.add(name);
    return name;
  });
}

function table(text: string, delimiter: string) {
  let header: string[] | undefined;
  const rows: Record<string, string>[] = [];
  Papa.parse<string[]>(text, {
    delimiter,
    header: false,
    skipEmptyLines: true,
    step({ data, errors }) {
      if (errors.length || rows.length >= maxRows || data.length > 4096)
        throw Error("Invalid table");
      if (!header) {
        header = columns(data);
        return;
      }
      if (data.length !== header.length) throw Error("Wrong column count");
      rows.push(Object.fromEntries(header.map((key, i) => [key, data[i]])));
    },
  });
  return rows;
}

export async function parse(file: File, path: string) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
    const format = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    if (format === "csv" || format === "tsv")
      return table(text, format === "csv" ? "," : "\t");
    if (format === "json") return JSON.parse(text);
    const rows: unknown[] = [];
    for (const [line] of text.matchAll(/[^\r\n]+/g)) {
      if (!line.trim()) continue;
      if (rows.length >= maxRows) throw Error("Too many rows");
      rows.push(JSON.parse(line));
    }
    return rows;
  } catch {
    // JSON and CSV parser messages can contain snippets of patient data.
    throw Error("Cannot read file. Check encoding, format and row limits.");
  }
}

// Resolve only File objects granted by the picker. No URLs, disk traversal or uploads.
export function localReader(files: File[]): (path: string) => Promise<any> {
  const entries: Entry[] = [];
  const byPath = new Map<string, File>();
  const duplicates = new Set<string>();
  const roots = new Set<string>();
  const candidates: { file: File; parts: string[] }[] = [];
  if (files.length <= 10_000)
    for (const file of files) {
      const parts = (file.webkitRelativePath || file.name).split("/");
      if (parts.some((p) => !p || p.startsWith(".") || invalid.test(p)))
        continue;
      roots.add(parts.length > 1 ? parts[0] : "");
      candidates.push({ file, parts });
    }
  const root = roots.size === 1 ? [...roots][0] : "";
  for (const { file, parts } of candidates) {
    const path = parts.slice(root ? 1 : 0).join("/");
    if (byPath.has(path)) {
      duplicates.add(path);
      continue;
    }
    entries.push({ path, size: file.size });
    byPath.set(path, file);
  }
  let count = 0,
    bytes = 0;
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const entry of entries) {
    const { path, size } = entry;
    if (duplicates.has(path)) entry.error = "Skipped: duplicate path";
    else if (!supported.test(path)) entry.error = "Skipped: unsupported format";
    else if (size > 16 * MiB) entry.error = "Skipped: file exceeds 16 MiB";
    else if (count >= 256 || bytes + size > 64 * MiB)
      entry.error = "Skipped: scan limits";
    if (entry.error) byPath.delete(path);
    else {
      count++;
      bytes += size;
    }
  }
  const directory = root || "Local files";
  return async (route) => {
    if (files.length > 10_000)
      throw Error("Choose a folder with at most 10,000 files.");
    if (route === "sources/summary")
      return { directory, files: entries, skipped: entries.length - count };
    if (route === "sources")
      return {
        configured: true,
        directory,
        files: entries.filter((e) => !e.error),
      };
    if (route.startsWith("sources/file?")) {
      const path = new URLSearchParams(route.slice(route.indexOf("?") + 1)).get(
        "path",
      );
      const file = path && byPath.get(path);
      if (path && file) return parse(file, path);
    }
    throw Error("Local source unavailable.");
  };
}
