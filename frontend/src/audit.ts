import type { Report } from "./runtime";
export type Decision = {
  source: string;
  target: string;
  action: "change" | "keep" | "needs_input";
  reason: string;
  needed: string;
};
export type Exchange = {
  prompt: string;
  response: string;
  decisions: Decision[];
  version?: number;
};
export type Audit = {
  goal: string;
  calls: Exchange[];
  time: string;
  name?: string;
  selected: number;
  versions: {
    code: string;
    report?: Report;
    failure?: string;
    kept?: number | null;
  }[];
};
export function proposal(raw: string) {
  const obj = JSON.parse(raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, ""));
  if (
    typeof obj?.map !== "string" ||
    !Array.isArray(obj.decisions) ||
    !obj.decisions.length ||
    !obj.decisions.every(
      (d: Decision) =>
        d &&
        ["source", "target", "reason", "needed"].every(
          (k) => typeof d[k as keyof Decision] === "string",
        ) &&
        d.reason.trim() &&
        d.target.trim() &&
        ["change", "keep", "needs_input"].includes(d.action) &&
        (d.action !== "needs_input" || d.needed.trim()),
    )
  )
    throw Error("Incomplete field explanations");
  const decisions: Decision[] = obj.decisions;
  const blocked = decisions.some(
    (d) => d.action === "needs_input" || d.needed.trim(),
  );
  const code: string = obj.map.trim();
  if (
    !blocked &&
    code &&
    (!/^(map |\/\/\/)/.test(code) ||
      !decisions.some((d) => d.action === "change"))
  )
    throw Error("Unexplained mapping");
  return { decisions, blocked, code };
}
export function grouped(report: Report) {
  const rows = new Map<
    string,
    {
      path: string;
      message: string;
      severity: string;
      hint: string;
      count: number;
    }
  >();
  for (const issue of report.issues) {
    const path = issue.path.replace(/\[\d+\]/g, "[]");
    const key = JSON.stringify([issue.severity, path, issue.message]);
    const row = rows.get(key) ?? { ...issue, path, count: 0 };
    row.count++;
    rows.set(key, row);
  }
  return [...rows.values()].sort(
    (a, b) => a.severity.localeCompare(b.severity) || b.count - a.count,
  );
}
export function delta(before: Report, after: Report) {
  const key = (r: { path: string; message: string; severity: string }) =>
    JSON.stringify([r.path, r.message, r.severity]);
  const original = new Map(grouped(before).map((r) => [key(r), r]));
  const result = new Map(grouped(after).map((r) => [key(r), r]));
  return [...new Set([...original.keys(), ...result.keys()])].map((k) => ({
    ...(result.get(k) ?? original.get(k))!,
    before: original.get(k)?.count ?? 0,
    after: result.get(k)?.count ?? 0,
  }));
}
