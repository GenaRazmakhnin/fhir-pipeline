import assert from "node:assert/strict";
import test from "node:test";
import { completeness, compare } from "../src/completeness.ts";

test("FHIR groups include nested resources but not Bundle entry paths or raw values", () => {
  const patient = {
    resourceType: "Patient",
    active: false,
    multipleBirthInteger: 0,
    name: [{ given: ["Secret", "Secret"] }, { given: ["Another"] }],
    address: [{}],
    telecom: [],
    contained: [{ resourceType: "Observation", valueBoolean: false }],
  };
  const groups = completeness({
    resourceType: "Bundle",
    entry: [
      { resource: patient },
      {
        resource: { resourceType: "Patient", name: [{ given: [null, "  "] }] },
      },
    ],
  });
  assert.deepEqual(
    groups.map((g) => [g.type, g.total]),
    [
      ["Bundle", 1],
      ["Observation", 1],
      ["Patient", 2],
    ],
  );
  assert.ok(!JSON.stringify(groups).includes("Secret"));
  assert.deepEqual(groups[0].fields, []);
  const fields = new Map(groups[2].fields.map((f) => [f.path, f.present]));
  for (const path of [
    "name",
    "name.given",
    "active",
    "multipleBirthInteger",
    "contained",
    "contained.valueBoolean",
  ])
    assert.equal(fields.get(path), 1);
  for (const path of ["address", "birthDate", "telecom"])
    assert.equal(fields.get(path), 0);
  assert.equal(fields.has("resourceType"), false);
});

test("500-record buckets are per type, dense and keep final partial counts", () => {
  const entries = Array.from({ length: 1001 }, (_, i) => [
    { resourceType: "Patient", birthDate: i >= 500 ? "2000" : null },
    { resourceType: "Observation" },
  ]);
  const patient = completeness(entries).find((g) => g.type === "Patient");
  const birth = compare(patient).find((f) => f.path === "birthDate");
  assert.equal(patient.bucketSize, 500);
  assert.deepEqual(birth.buckets, [0, 500, 1]);
  assert.equal(birth.missing, 500);
  assert.equal(birth.delta, null);
  assert.deepEqual(
    patient.fields.find((f) => f.path === "name").buckets,
    [0, 0, 0],
  );
});

test("plain JSON comparisons include new and vanished fields with percentage point deltas", () => {
  const [current] = completeness([{ value: false, new: [0] }, { value: " " }]);
  const [baseline] = completeness([{ value: 0, old: true }]);
  assert.equal(current.type, "JSON");
  assert.deepEqual(compare(current, baseline), [
    {
      path: "new",
      present: 1,
      missing: 1,
      percent: 50,
      delta: 50,
      buckets: [1],
    },
    {
      path: "old",
      present: 0,
      missing: 2,
      percent: 0,
      delta: -100,
      buckets: [0],
    },
    {
      path: "value",
      present: 1,
      missing: 1,
      percent: 50,
      delta: -50,
      buckets: [1],
    },
  ]);
});
