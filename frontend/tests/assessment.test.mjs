import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import init from "@octofhir/wasm-r4";
import { assess, assessFile } from "../src/assessment.ts";

await init({
  module_or_path: readFileSync(
    new URL(import.meta.resolve("@octofhir/wasm-r4/octofhir_wasm_bg.wasm")),
  ),
});

test("distinct affected resources, issue groups and coverage have separate denominators", async () => {
  const row = {
    resourceType: "Patient",
    gender: "secret",
    birthDate: "secret",
  };
  const file = await assessFile("test.json", 1, {
    resourceType: "Bundle",
    type: "collection",
    entry: [row, row, { resourceType: "Patient" }].map((resource) => ({
      resource,
    })),
  });
  assert.deepEqual([file.checked, file.affected, file.errors], [4, 2, 4]);
  assert.equal(file.findings.find((f) => f.path === "Patient.gender").count, 2);
  assert.equal(
    file.groups
      .find((g) => g.type === "Patient")
      .fields.find((f) => f.path === "birthDate").present,
    2,
  );
  assert.ok(!JSON.stringify(file).includes("secret"));
});
test("plain and mixed records retain coverage without spurious R4 errors", async () => {
  const raw = { person: { given: "secret", ok: false } };
  const file = await assessFile("a.json", 3, [
    raw,
    {
      resourceType: "Patient",
      managingOrganization: { reference: "Organization/secret" },
    },
  ]);
  assert.deepEqual(
    [file.kind, file.checked, file.affected, file.errors, file.warnings],
    ["Mixed", 1, 0, 0, 2],
  );
  assert.equal(
    file.groups
      .find((g) => g.type === "JSON")
      .fields.find((f) => f.path === "person.ok").present,
    1,
  );
  assert.ok(!JSON.stringify(file).includes("secret"));
  const plain = await assessFile("b.json", 2, [raw, {}]);
  assert.deepEqual(
    [plain.kind, plain.checked, plain.errors, plain.groups[0].total],
    ["JSON", 0, 0, 2],
  );
});
test("does not leak parse failures, preserves progress snapshots, skips blocked files and continues", async () => {
  const snapshots = [];
  const input = await assess(
    async (path) => {
      if (path === "sources/summary")
        return {
          directory: "files",
          files: [
            { path: "bad", error: "Invalid JSON" },
            { path: "large", error: "Skipped: oversized" },
            { path: "gone" },
            { path: "nested/a.json" },
          ],
        };
      if (path === "sources/file?path=gone") throw new Error("secret");
      assert.equal(path, "sources/file?path=nested%2Fa.json");
      return { ok: true };
    },
    (done, total, path, files) => snapshots.push(files),
  );
  assert.deepEqual(
    snapshots.map((files) => files.length),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(
    input.files.map((f) => f.kind),
    ["Unreadable", "Skipped", "Unreadable", "JSON"],
  );
  assert.ok(!JSON.stringify(input).includes("secret"));
});
test("cancelling an assessment stops subsequent reads", async () => {
  const controller = new AbortController();
  let requests = 0;
  await assert.rejects(
    assess(
      async () => {
        requests++;
        return { directory: "x", files: [{ path: "a" }] };
      },
      () => controller.abort(),
      controller.signal,
    ),
    { name: "AbortError" },
  );
  assert.equal(requests, 1);
});
test("malformed resource markers cannot inflate the checked denominator", async () => {
  const file = await assessFile("bad.json", 10, [
    { resourceType: "" },
    { resourceType: "Patient", birthDate: "bad" },
  ]);
  assert.equal(file.errors, 2);
  assert.deepEqual([file.checked, file.affected], [1, 1]);
});
test("wrapped tables are profiled separately, with repeated fields counted once per row", async () => {
  const file = await assessFile("orders.json", 101, {
    data: {
      orders: [
        { cost: 99, nested: [{ qty: 1 }, { qty: 2 }] },
        { cost: null },
        { cost: "private" },
      ],
      returns: [{ cost: false }],
    },
  });
  assert.equal(file.records, 4);
  assert.deepEqual(
    file.groups.map((g) => g.type),
    ["JSON · data.orders", "JSON · data.returns"],
  );
  assert.deepEqual(
    file.shapes.find((s) => s.path === "data.orders.cost"),
    {
      path: "data.orders.cost",
      present: 2,
      total: 3,
      types: ["null", "number", "string"],
    },
  );
  assert.equal(
    file.shapes.find((s) => s.path === "data.orders.nested[].qty").present,
    1,
  );
  assert.deepEqual(
    file.findings.map((f) => [f.message, f.count]),
    [
      ["Empty records", 1],
      ["Inconsistent types", 1],
    ],
  );
  assert.ok(!JSON.stringify(file).includes("private"));
});
test("exact duplicates preserve array order, distinguish primitive types and ignore object key order", async () => {
  const file = await assessFile("rows.json", 100, [
    { a: 0, b: [1, 2] },
    { b: [1, 2], a: 0 },
    { a: false, b: [1, 2] },
    { a: 0, b: [2, 1] },
    { a: null, b: [" "] },
  ]);
  const count = (msg) => file.findings.find((f) => f.message === msg).count;
  assert.equal(count("Duplicate records"), 1);
  assert.equal(count("Empty records"), 1);
  assert.equal(file.shapes.find((s) => s.path === "a").present, 4);
});
test("non-FHIR resourceType is generic data and not exposed as a type", async () => {
  const file = await assessFile("inventory.json", 1, [
    { resourceType: "SecretDeviceName", size: 0 },
  ]);
  assert.equal(file.kind, "JSON");
  assert.equal(file.checked, 0);
  assert.ok(file.shapes.some((s) => s.path === "resourceType"));
  assert.ok(!JSON.stringify(file).includes("SecretDeviceName"));
});
test("primitive vectors report nullability without treating null as an incompatible type", async () => {
  const file = await assessFile("vector.json", 4, [null, 0, 1]);
  assert.deepEqual(file.shapes, [
    { path: "$", types: ["null", "number"], present: 2, total: 3 },
  ]);
  assert.equal(file.findings.length, 1);
  assert.equal(file.findings[0].message, "Empty records");
});
