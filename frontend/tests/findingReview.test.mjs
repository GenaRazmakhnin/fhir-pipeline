import test from "node:test";
import assert from "node:assert/strict";
import { compareFinding, occurrences } from "../src/findingReview.ts";
const issue = {
  path: "Patient.birthDate",
  message: "Invalid FHIR date",
  severity: "error",
  count: 2,
};
const report = (findings, present = 4) => ({
  checked: 4,
  findings,
  groups: [{ type: "Patient", fields: [{ path: "birthDate", present }] }],
});
const input = report([issue]);
test("track matching finding occurrences independently of other messages and paths", () => {
  const output = report([
    { ...issue, count: 1 },
    { ...issue, severity: "warning" },
    { ...issue, path: "Patient.name" },
    { ...issue, message: "Different" },
  ]);
  assert.equal(occurrences(output, issue), 1);
  assert.equal(compareFinding(input, issue, output), "2 → 1 · Still present");
  assert.equal(
    compareFinding(input, issue, report([])),
    "2 → 0 · No longer reported"
  );
});
test("fewer populated fields or resources and failed checks are not successful repairs", () => {
  assert.match(compareFinding(input, issue, report([], 3)), /data loss/);
  assert.match(
    compareFinding(input, issue, { ...report([]), checked: 2 }),
    /data loss/
  );
  assert.equal(
    compareFinding(input, issue, { ...report([]), problem: "Unavailable" }),
    "Check unavailable"
  );
  assert.equal(
    compareFinding(input, issue, { ...report([]), checked: 0 }),
    "Check unavailable"
  );
});

test("coverage is separate from validity and uses the resource type denominator", async () => {
  const { fieldCoverage } = await import("../src/findingReview.ts");
  const sample = (present, total) => ({
    groups: [
      { type: "Patient", total, fields: [{ path: "birthDate", present }] },
    ],
  });
  assert.equal(
    fieldCoverage(sample(1, 1), issue, sample(1, 1)),
    "Filled 100% → 100%"
  );
  assert.equal(
    fieldCoverage(sample(1, 2), issue, sample(0, 2)),
    "Filled 50% → 0%"
  );
  assert.equal(fieldCoverage(sample(1, 2), issue, { groups: [] }), "");
});
