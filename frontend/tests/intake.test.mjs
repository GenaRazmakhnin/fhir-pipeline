import assert from "node:assert/strict";
import test from "node:test";
import { intake, folderOf, isOther } from "../src/intake.ts";

const file = (path, more = {}) => ({
  path,
  size: 10,
  kind: "JSON",
  checked: 0,
  affected: 0,
  warnings: 0,
  errors: 0,
  findings: [],
  groups: [],
  ...more,
});
test("group under project root, including files without a subdirectory", () => {
  assert.equal(folderOf("demo/run/lab/deep/week.json", "demo/run"), "lab");
  assert.equal(folderOf("demo/run/export.json", "demo/run"), "");
  assert.equal(folderOf("demo/runs/file.csv", "demo/run"), "demo");
  assert.equal(folderOf("lab/result.json", ""), "lab");
});
test("count mixed files once and keep generic rows distinct from checked FHIR resources", () => {
  const mixed = file("test/lab/retry.jsonl", {
    kind: "Mixed",
    checked: 2,
    affected: 1,
    errors: 4,
    warnings: 9,
    groups: [
      { type: "Patient", total: 2 },
      { type: "JSON", total: 8 },
    ],
    findings: [
      { severity: "warning", count: 9, message: "Mixed" },
      {
        severity: "error",
        count: 4,
        path: "Patient.birthDate",
        message: "Invalid FHIR date",
      },
    ],
  });
  const data = intake(
    [
      mixed,
      file("test/lab/in.csv", { groups: [{ type: "JSON", total: 4 }] }),
      file("test/lab/lost.json", { problem: "Unreadable" }),
    ],
    "test"
  );
  assert.equal(data.checked, 2);
  assert.equal(data.affected, 1);
  assert.equal(data.other, 12);
  assert.deepEqual(data.types, [["Patient", 2]]);
  assert.equal(data.folders[0].review, 2);
  assert.equal(data.tasks[0].label, "Unchecked");
  assert.equal(data.tasks[1].message, "Patient.birthDate · Invalid FHIR date");
  assert.equal(isOther(mixed), true);
});
test("duplicate files, blank inputs and warnings enter the queue without inventing R4 errors", () => {
  const data = intake(
    [
      file("x/paid-copy.tsv", { hash: "a" }),
      file("x/paid.tsv", { hash: "a" }),
      file("x/empty.csv", { size: 0 }),
      file("x/check.json", { warnings: 1 }),
    ],
    "x"
  );
  assert.deepEqual(
    data.tasks.map((t) => t.label),
    ["Empty", "Copy", "Warning"]
  );
  assert.equal(data.duplicates[0].original, "x/paid.tsv");
  assert.equal(data.affected, 0);
  assert.equal(data.folders[0].count, 4);
  assert.equal(data.folders[0].review, 3);
});
