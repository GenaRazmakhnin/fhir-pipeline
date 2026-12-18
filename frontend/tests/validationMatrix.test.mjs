import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateMatrix,
  filterMatrix,
  category,
} from "../src/validationMatrix.ts";
test("source matrix merges repeated findings without inflating affected counts", () => {
  const file = {
    groups: [{ type: "Patient" }, { type: "Observation" }],
    checked: 4,
    affected: 1,
    findings: [
      {
        severity: "error",
        path: "Patient.birthDate",
        message: "Invalid calendar date",
        hint: "Review dates",
        count: 2,
      },
      {
        severity: "warning",
        path: "Observation.subject.reference",
        message: "No local match",
        hint: "Check links",
        count: 1,
      },
    ],
  };
  const matrix = aggregateMatrix({ files: [file, file] });
  assert.equal(matrix.affected, 2);
  assert.equal(matrix.errors, 4);
  assert.equal(matrix.warnings, 2);
  assert.equal(matrix.issues.length, 2);
  assert.equal(
    filterMatrix(matrix, "error", "birth").rows[0].counts.get("Format"),
    4
  );
  assert.equal(
    filterMatrix(matrix, "all", "").rows[1].counts.get("Reference"),
    2
  );
  assert.equal(filterMatrix(matrix, "warning", "patient").issues.length, 0);
});
test("structured IG counts supersede the merged validator summary and exclude source values", () => {
  const input = {
    resourceType: "Patient",
    id: "private-id",
    name: [{ given: ["private-given"] }],
  };
  const issue = {
    type: "Patient",
    path: "Patient.active",
    code: "FS1011",
    message: "Required field is missing",
    severity: "error",
    count: 3,
    hint: "Review",
  };
  const m = aggregateMatrix({
    input,
    profiles: { issues: [issue], checked: 1 },
    report: { issues: [issue] },
  });
  assert.equal(m.errors, 3);
  assert.equal(m.affected, undefined);
  assert.equal(m.issues[0].category, "Missing");
  assert.ok(!JSON.stringify(m).includes("private"));
});
test("Bundle entries map to their resource type without leaking indexes", () => {
  const m = aggregateMatrix({
    input: {
      resourceType: "Bundle",
      entry: [{ resource: { resourceType: "Observation" } }],
    },
    report: {
      checked: 2,
      issues: [
        {
          path: "$.entry[0].resource.code",
          message: "FHIR constraint failed",
          severity: "error",
          hint: "Review",
        },
      ],
    },
  });
  assert.equal(m.issues[0].path, "Observation.code");
  assert.equal(m.issues[0].category, "Invariant");
  assert.equal(category("Invalid administrative gender"), "Code");
  assert.equal(category("CONFLICT"), "Other");
});
