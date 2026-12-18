import type { FileReport } from "./assessment.ts";
export type Finding = FileReport["findings"][number];

export function occurrences(file: FileReport, issue: Finding) {
  return file.findings
    .filter(
      (f) =>
        f.path === issue.path &&
        f.message === issue.message &&
        f.severity === issue.severity
    )
    .reduce((n, f) => n + f.count, 0);
}

export function compareFinding(
  before: FileReport,
  issue: Finding,
  after: FileReport
) {
  if (after.problem || (before.checked && !after.checked))
    return "Check unavailable";
  const count = occurrences(after, issue);
  const change = issue.count + " → " + count;
  const [type, ...parts] = issue.path.split(".");
  const coverage = (file: FileReport) =>
    file.groups
      .find((g) => g.type === type)
      ?.fields.find((f) => f.path === parts.join(".").replaceAll("[]", ""))
      ?.present ?? 0;
  if (after.checked < before.checked || coverage(after) < coverage(before))
    return change + " · Review data loss";
  return change + (count ? " · Still present" : " · No longer reported");
}
