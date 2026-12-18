import assert from "node:assert/strict";
import test from "node:test";
import {
  completeness,
  compare,
  mergeGroups,
  parentCoverage,
} from "../src/completeness.ts";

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

test("field quality counts each gap once per record and handles mixed occurrences", () => {
  const [group] = completeness([
    {
      resourceType: "Patient",
      name: [{ given: [null, null, " ", "secret"] }, { given: [] }],
    },
    { resourceType: "Patient", name: [{ given: null, family: "secret" }] },
    { resourceType: "Patient" },
  ]);
  const fields = new Map(group.fields.map((f) => [f.path, f]));
  const child = fields.get("name.given");
  assert.deepEqual(child.quality, {
    observed: ["array", "null"],
    nulls: 2,
    blank: 1,
    emptyArrays: 1,
  });
  assert.equal(child.present, 1);
  assert.deepEqual(parentCoverage("name.given", fields), {
    parent: "name",
    total: 2,
    present: 1,
    percent: 50,
  });
  assert.equal(parentCoverage("name", fields), null);
  assert.ok(!JSON.stringify(group).includes("secret"));
  const twice = mergeGroups([group, group])[0].fields.find(
    (f) => f.path === "name.given",
  );
  assert.deepEqual(twice.quality, {
    observed: ["array", "null"],
    nulls: 4,
    blank: 2,
    emptyArrays: 2,
  });
  const old = { ...group, fields: [{ ...child, quality: undefined }] };
  for (const mixed of [
    [old, group],
    [group, old],
  ]) {
    assert.equal(
      mergeGroups(mixed)[0].fields.find((f) => f.path === "name.given").quality,
      undefined,
    );
  }
});

test("parent coverage respects escaped JSON keys and repeated array items", () => {
  const fields = new Map([
    ["v", { present: 5 }],
    ["v[]", { present: 4 }],
    ["v[].a\\.b", { present: 3 }],
    ["v[].a\\.b.c", { present: 0 }],
    ["v[].a\\.b.c.d", { present: 0 }],
  ]);
  assert.equal(parentCoverage("v[].a\\.b", fields).percent, 75);
  assert.equal(parentCoverage("v[]", fields).percent, 80);
  assert.equal(parentCoverage("v[].a\\.b.c.d", fields).percent, null);
});
