import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import type { ProfileResult, ProfileIssue } from "./profileTypes.ts";

const num = (n: number) => n.toLocaleString("en-US");
const navy = "#202741",
  accent = "#604cc7",
  muted = "#535e7c";
const issueKey = (i: ProfileIssue) =>
  JSON.stringify([i.type, i.path, i.severity, i.code, i.message]);
const clip = (s: string, max = 400) =>
  s.length > max ? s.slice(0, max - 1) + "…" : s;

export async function profilePdf(
  result: ProfileResult,
  font: Uint8Array,
  before?: ProfileResult,
): Promise<Uint8Array> {
  const doc = new jsPDF({
    format: "a4",
    unit: "pt",
    compress: true,
    putOnlyUsedFonts: true,
  });
  let data = "";
  for (let i = 0; i < font.length; i += 8192)
    data += String.fromCharCode(...font.subarray(i, i + 8192));
  doc.addFileToVFS("report.ttf", btoa(data));
  doc.addFont("report.ttf", "Report", "normal");
  doc.setProperties({ title: "Profile validation", author: "FHIR Pipeline" });
  const left = 36,
    right = doc.internal.pageSize.width - left,
    width = right - left;
  let y = 82;
  const label = (
    text: string,
    x: number,
    top: number,
    size = 10,
    color = navy,
    align: "left" | "right" = "left",
  ) =>
    doc
      .setFont("Report", "normal")
      .setFontSize(size)
      .setTextColor(color)
      .text(text, x, top, { align });
  const room = (h: number) => {
    if (y + h > 777) {
      doc.addPage();
      y = 68;
    }
  };
  function section(title: string) {
    room(110);
    label(title, left, y, 14);
    y += 12;
  }
  function note(body: string) {
    doc.setFont("Report", "normal").setFontSize(9);
    for (const line of doc.splitTextToSize(body, width)) {
      room(16);
      label(line, left, y, 9, muted);
      y += 13;
    }
    y += 8;
  }
  function table(head: string[], body: string[][], sizes: number[]) {
    autoTable(doc, {
      theme: "plain",
      margin: { left, right: left, top: 56, bottom: 60 },
      startY: y,
      head: [head],
      body,
      rowPageBreak: "avoid",
      styles: {
        font: "Report",
        fontStyle: "normal",
        fontSize: 8.5,
        textColor: navy,
        cellPadding: 5,
        overflow: "linebreak",
      },
      headStyles: {
        fontStyle: "normal",
        fillColor: navy,
        textColor: "#ffffff",
      },
      alternateRowStyles: { fillColor: "#f1f4fa" },
      columnStyles: Object.fromEntries(
        sizes.map((n, i) => [i, { cellWidth: n * width }]),
      ),
    });
    y =
      (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable
        .finalY + 26;
  }
  label("Profile validation", left, y, 23);
  label(
    result.valid ? "PASSED" : "REVIEW REQUIRED",
    right,
    y,
    11,
    result.valid ? "#147568" : "#b72b48",
    "right",
  );
  y += 24;
  note(
    "FHIR R4   /   " +
      result.mode.toUpperCase() +
      "   /   " +
      (result.strict ? "Strict" : "Permissive") +
      "   /   " +
      (result.packages.join(", ") || "No IG packages"),
  );
  const stats = (r: ProfileResult) =>
    [
      r.checked,
      r.baseFailed,
      r.profileFailed,
      r.assignments,
      r.conflicts,
      r.unmatched,
    ].map(num);
  table(
    [
      "Run",
      "Resources",
      "R4 failed",
      "IG failed",
      "Assigned",
      "Conflicts",
      "Unmatched",
    ],
    [
      ...(before ? [["Before", ...stats(before)]] : []),
      ["Current", ...stats(result)],
    ],
    [0.13, 0.15, 0.13, 0.13, 0.14, 0.14, 0.18],
  );
  note(
    "R4 and profile failures count resources and may overlap. Assignments count profile checks. Local validation excludes terminology bindings. Resource values and rule expressions are omitted.",
  );
  if (before)
    note(
      "Changes in counts may reflect lost data or changed assignments. Verify field coverage before accepting a fix.",
    );
  const deps: string[] = [];
  for (const warning of result.warnings) {
    const dep = warning.match(
      /^Dependency not pinned locally: (.+)\. Review package coverage\.$/,
    );
    if (dep) deps.push(dep[1]);
    else if (warning !== "Terminology bindings are not checked locally.")
      note("Review • " + clip(warning));
  }
  if (deps.length) note("Unpinned dependencies • " + deps.join(", "));
  const previous = new Map(before?.issues.map((i) => [issueKey(i), i]));
  const current = new Set(result.issues.map(issueKey));
  const rows = [
    ...result.issues,
    ...(before?.issues.filter((i) => !current.has(issueKey(i))) ?? []),
  ];
  const maximum = 250;
  section(
    "Findings" +
      (rows.length > maximum ? "   /   first 250 of " + num(rows.length) : ""),
  );
  if (rows.length)
    table(
      [
        "Path and finding",
        before ? "Before → now" : "Count",
        "Validation sources",
        "Next step",
      ],
      rows
        .slice(0, maximum)
        .map((i) => [
          clip(
            (i.path.startsWith(i.type) ? i.path : i.type + " · " + i.path) +
              "\n" +
              i.severity +
              " · " +
              i.code +
              "\n" +
              i.message,
          ),
          (before ? num(previous.get(issueKey(i))?.count ?? 0) + " → " : "") +
            num(current.has(issueKey(i)) ? i.count : 0),
          clip(i.profiles.join("\n") || "R4 or contract policy"),
          clip(
            current.has(issueKey(i))
              ? i.hint
              : "No longer detected. Verify coverage.",
          ),
        ]),
      [0.3, 0.15, 0.27, 0.28],
    );
  else note("No findings reported.");
  if (result.routes.length) {
    section(
      "Assignment rules" +
        (result.routes.length > maximum
          ? "   /   first 250 of " + num(result.routes.length)
          : ""),
    );
    table(
      ["Resource and rule", "Profile", "Matched", "Assigned", "Failed"],
      result.routes
        .slice(0, maximum)
        .map((r) => [
          clip(
            r.type +
              " · " +
              r.group +
              "\n" +
              r.label +
              (r.enabled ? "" : " (off)"),
          ),
          clip(r.profile),
          num(r.matched),
          num(r.assigned),
          num(r.failed),
        ]),
      [0.27, 0.34, 0.13, 0.13, 0.13],
    );
  }
  const stamp =
    new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
  for (let p = 1; p <= doc.getNumberOfPages(); p++) {
    doc.setPage(p);
    label("FHIR PIPELINE    /    DATA CONTRACT", left, 33, 9, accent);
    label(stamp, right, 33, 9, muted, "right");
    doc
      .setDrawColor("#dfe4ed")
      .line(left, 44, right, 44)
      .line(left, 792, right, 792);
    label("Profile validation   /   Aggregate results", left, 810, 9, muted);
    label(p + " / " + doc.getNumberOfPages(), right, 810, 9, muted, "right");
  }
  return new Uint8Array(doc.output("arraybuffer"));
}
