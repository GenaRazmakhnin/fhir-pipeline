import { jsPDF } from "jspdf";
import { autoTable, type UserOptions } from "jspdf-autotable";
import { fileFormat, type Assessment, type FileReport } from "./assessment.ts";

const num = (n: number) => n.toLocaleString("en-US");
const navy = "#192743",
  muted = "#52647D",
  accent = "#5B48C7",
  red = "#B43645",
  green = "#147568";
const clip = (s: string, n: number) =>
  s.length > n ? s.slice(0, n - 1) + "…" : s;
const priority = (f: FileReport) =>
  f.problem ? 0 : f.errors ? 1 : f.warnings ? 2 : !f.checked ? 3 : 4;
const states = ["Check file", "Errors", "Warnings", "Profiled", "Passed"];
const colors = [red, red, "#9F5700", muted, green];

/** Shared by the browser download and the offline renderer. No source records are required. */
export async function reportPdf(
  report: Assessment,
  font: Uint8Array,
): Promise<Uint8Array> {
  const doc = new jsPDF({
    unit: "pt",
    format: "a4",
    compress: true,
    putOnlyUsedFonts: true,
  });
  let data = "";
  for (let i = 0; i < font.length; i += 8192)
    data += String.fromCharCode(...font.subarray(i, i + 8192));
  doc.addFileToVFS("report.ttf", btoa(data));
  doc.addFont("report.ttf", "Report", "normal");
  doc.setFont("Report", "normal");
  doc.setProperties({
    title: "Source quality • " + report.directory,
    author: "FHIR Pipeline",
  });
  const date = new Date(report.time);
  if (!isNaN(date.getTime())) doc.setCreationDate(date);
  const stamp = isNaN(date.getTime())
    ? report.time
    : date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const x = 38,
    w = doc.internal.pageSize.getWidth() - 2 * x,
    right = x + w;
  const text = (
    s: string,
    xx: number,
    y: number,
    size = 10,
    color = navy,
    align: "left" | "right" = "left",
  ) => {
    doc
      .setFont("Report", "normal")
      .setFontSize(size)
      .setTextColor(color)
      .text(s, xx, y, { align });
  };
  let y = 87;
  const table = (
    head: string[],
    body: string[][],
    options: UserOptions = {},
  ) => {
    autoTable(doc, {
      theme: "plain",
      margin: { left: x, right: x, top: 62, bottom: 60 },
      startY: y,
      rowPageBreak: "avoid",
      styles: {
        font: "Report",
        fontStyle: "normal",
        fontSize: 8.5,
        textColor: navy,
        cellPadding: 6,
        valign: "middle",
        overflow: "linebreak",
      },
      headStyles: {
        fillColor: navy,
        textColor: "#FFFFFF",
        fontStyle: "normal",
      },
      alternateRowStyles: { fillColor: "#F2F5FA" },
      head: [head],
      body,
      ...options,
    });
    y =
      (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable
        .finalY + 30;
  };
  function section(s: string, caption: string) {
    if (y > 680) {
      doc.addPage();
      y = 78;
    }
    text(s, x, y, 15);
    const lines: string[] = doc.splitTextToSize(caption, w, { fontSize: 9 });
    lines.forEach((line, i) => text(line, x, y + 17 + i * 13, 9, muted));
    y += 17 + lines.length * 13;
  }
  const files = [...report.files].sort(
    (a, b) =>
      priority(a) - priority(b) ||
      b.affected - a.affected ||
      b.errors - a.errors,
  );
  const sum = (
    field: "errors" | "warnings" | "checked" | "affected" | "records",
  ) => files.reduce((n, f) => n + f[field], 0);
  text("Source quality", x, y, 28);
  text(clip(report.directory, 35), right, y, 12, accent, "right");
  y += 22;
  text(
    "File inventory   /   Structure and completeness   /   No transformations applied",
    x,
    y,
    10,
    muted,
  );
  y += 17;
  const stats: [string, number, string][] = [
    ["Files", files.length, accent],
    ["Input records", sum("records"), navy],
    report.validated === false ? ["Unreadable", files.filter(f=>f.problem).length, navy] : ["Errors", sum("errors"), sum("errors") ? red : green],
    ["Warnings", sum("warnings"), navy],
  ];
  stats.forEach(([title, n, c], i) => {
    const start = x + (i * (w + 8)) / 4;
    doc
      .setFillColor("#F1F2FC")
      .roundedRect(start, y, (w - 24) / 4, 61, 6, 6, "F");
    text(title, start + 10, y + 18, 9, muted);
    text(num(n), start + 10, y + 46, 19, c);
  });
  y += 93;
  section(
    "File inventory",
    files.length
      ? "Files flagged for review • " +
          num(files.filter((f) => f.problem || f.errors || f.warnings).length) +
          (report.validated === false ? "     /     Structure only. FHIR validation has not run." : "     /     FHIR " + (report.fhirVersion || "R4") + " checks • " +
          num(sum("checked")) +
          "     /     FHIR resources with errors • " +
          num(sum("affected")) +
          ". Records count source rows or top-level items. FHIR counts include Bundle containers.")
      : "No source files were available for analysis.",
  );
  if (files.length)
    table(
      ["File", "Format", "Records", report.validated === false ? "Checks" : report.fhirVersion || "R4", "Errors", "Warnings", "Status"],
      files.map((f) => [
        f.path,
        fileFormat(f),
        num(f.records),
        f.checked ? num(f.checked) : "—",
        f.checked ? num(f.errors) : "—",
        num(f.warnings),
        states[priority(f)],
      ]),
      {
        columnStyles: {
          0: { cellWidth: 139 },
          1: { cellWidth: 72 },
          2: { halign: "right" },
          3: { halign: "right" },
          4: { halign: "right" },
          5: { halign: "right" },
          6: { cellWidth: 70 },
        },
        didParseCell: ({ section, column, cell, row }) => {
          if (section === "body" && column.index === 6)
            cell.styles.textColor = colors[priority(files[row.index])];
        },
      },
    );
  const rows = files.flatMap((f) => [
    ...(f.problem ? [[f.path, "File", f.problem, "—"]] : []),
    ...f.findings
      .slice(0, 50)
      .map((r) => [
        f.path + "\n" + r.path,
        r.severity,
        [r.message, r.hint].filter(Boolean).join("\n"),
        num(r.count),
      ]),
  ]);
  section(
    "What to investigate",
    rows.length
      ? "Grouped by file and field. Showing up to 50 groups per file. Resolve source errors before choosing a mapping."
      : "No findings were reported. A source-specific schema may reveal additional constraints.",
  );
  if (rows.length)
    table(
      ["File / field", "Level", "Finding and suggested action", "Count"],
      rows,
      {
        columnStyles: {
          0: { cellWidth: 158 },
          1: { cellWidth: 65 },
          3: { cellWidth: 50, halign: "right" },
        },
      },
    );
  const groups = files.flatMap((f) =>
    f.groups.map((g) => ({ file: f.path, ...g })),
  );

  const ranges = new Map<string, { file: string; pct: number }[]>();
  for (const g of groups) {
    if (g.total < 2) continue;
    for (const field of g.fields) {
      const label = g.type + "." + field.path;
      if (!ranges.has(label)) ranges.set(label, []);
      ranges
        .get(label)!
        .push({ file: g.file, pct: (field.present / g.total) * 100 });
    }
  }
  const differences = [...ranges]
    .flatMap(([name, list]) => {
      list.sort((a, b) => a.pct - b.pct);
      const low = list[0],
        high = list[list.length - 1],
        spread = high.pct - low.pct;
      return spread >= 0.1 ? [{ name, low, high, spread }] : [];
    })
    .sort((a, b) => b.spread - a.spread);
  if (differences.length) {
    section(
      "Largest coverage differences",
      "Five largest gaps in percentage points between files reporting the same type and path. Groups with fewer than two records are excluded.",
    );
    table(
      ["Type and field", "Lower coverage", "Higher coverage", "Gap"],
      differences
        .slice(0, 5)
        .map(({ name, low, high, spread }) => [
          name,
          low.file + " • " + Number(low.pct.toFixed(1)) + "%",
          high.file + " • " + Number(high.pct.toFixed(1)) + "%",
          Number(spread.toFixed(1)) + " pp",
        ]),
      {
        columnStyles: {
          0: { cellWidth: 137 },
          3: { cellWidth: 52, halign: "right" },
        },
      },
    );
  }
  if (files.some((f) => f.shapes?.length)) {
    section(
      "Observed field types",
      "Up to 20 paths per file, with mixed types first. Check whether the observed types match the expected schema.",
    );
    const fields = files.flatMap((f) =>
      [...(f.shapes ?? [])]
        .sort((a, b) => b.types.length - a.types.length)
        .slice(0, 20)
        .map((field) => [
          f.path,
          field.path,
          field.types.join(" / ") || "—",
          num(field.present) + " / " + num(field.total),
        ]),
    );
    table(["File", "Path", "Observed types", "Present"], fields, {
      columnStyles: {
        0: { cellWidth: 140 },
        1: { cellWidth: 152 },
        3: { cellWidth: 92 },
      },
      didParseCell: ({ section, column, cell }) => {
        if (
          section === "body" &&
          column.index === 2 &&
          cell.text.join("").includes("/")
        )
          cell.styles.textColor = red;
      },
    });
  }
  if (groups.some((g) => g.total && g.fields.some((f) => f.present > 0))) {
    if (y > 570) {
      doc.addPage();
      y = 84;
    }
    section(
      "Field coverage",
      "Up to 15 populated fields per group, prioritizing top-level fields and larger gaps. Each record counts once per field. Optional gaps alone are not errors.",
    );
    const rows: string[][] = [];
    for (const [index, g] of groups.entries()) {
      const fields = g.fields.filter((f) => f.present > 0);
      if (!fields.length || !g.total) continue;
      const selected = fields
        .sort(
          (a, b) =>
            Number(a.path.includes(".")) - Number(b.path.includes(".")) ||
            a.present - b.present,
        )
        .slice(0, 15);
      for (const [i, f] of selected.entries()) {
        rows.push([
          "#" +
            (index + 1) +
            (i === 0
              ? "  " + g.file + "\n" + g.type + " · " + num(g.total)
              : ""),
          f.path,
          num(f.present),
          num(g.total - f.present),
          Number(((f.present / g.total) * 100).toFixed(1)) + "%",
        ]);
      }
    }
    if (rows.length)
      table(
        ["File / type / total", "Field", "Filled", "Missing", "Coverage"],
        rows,
        {
          columnStyles: {
            0: { cellWidth: 152 },
            1: { cellWidth: 135 },
            2: { halign: "right" },
            3: { halign: "right" },
            4: { cellWidth: 91, halign: "right" },
          },
          didDrawCell: ({ cell, row, column, section }) => {
            if (section !== "body" || column.index !== 4) return;
            const ratio = parseFloat(rows[row.index][4]) / 100;
            doc
              .setFillColor("#E0E5EF")
              .roundedRect(
                cell.x + 4,
                cell.y + cell.height / 2 - 2,
                36,
                4,
                2,
                2,
                "F",
              );
            if (ratio > 0)
              doc
                .setFillColor(accent)
                .rect(
                  cell.x + 4,
                  cell.y + cell.height / 2 - 2,
                  36 * ratio,
                  4,
                  "F",
                );
          },
        },
      );
  }
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setFillColor(accent).rect(x, 27, 10, 10, "F");
    text("FHIR PIPELINE    /    SOURCE ANALYSIS", x + 18, 36, 9, accent);
    text(stamp, right, 36, 9, muted, "right");
    doc.setDrawColor("#DFE4F0").line(x, 796, right, 796);
    text(
      "Aggregate data only     /     Source files unchanged",
      x,
      815,
      8,
      muted,
    );
    text(page + "   /   " + pages, right, 815, 8, muted, "right");
  }
  return new Uint8Array(doc.output("arraybuffer"));
}
