import test from "node:test";
import assert from "node:assert/strict";
import { mergeGroups } from "../src/completeness.ts";
test("snapshot completeness weights by record count and keeps file buckets separate", () => {
  const make = (total, present) => ({
    type: "Patient",
    total,
    fields: [{ path: "name", present, buckets: [present] }],
    bucketSize: 500,
  });
  const groups = mergeGroups([
    make(1, 1),
    make(99, 0),
    { type: "Observation", total: 2, fields: [], bucketSize: 500 },
  ]);
  assert.equal(groups[0].total, 100);
  assert.equal(groups[0].fields[0].present, 1);
  assert.deepEqual(groups[0].fields[0].buckets, []);
  assert.equal(groups[1].total, 2);
});
