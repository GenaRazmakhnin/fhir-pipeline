import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import init from "@octofhir/wasm-r4";
import { propose, transform, validate } from "../src/engine.ts";

await init({
  module_or_path: readFileSync(
    new URL(import.meta.resolve("@octofhir/wasm-r4/octofhir_wasm_bg.wasm")),
  ),
});

function load(name) {
  return JSON.parse(
    readFileSync(
      new URL("../../examples/sources/" + name + ".json", import.meta.url),
    ),
  );
}

test("the suggested mapping produces a conformant R4 Patient", async () => {
  const row = load("person");
  const result = await transform(row, propose(row));
  assert.equal(result.resourceType, "Patient");
  assert.equal(result.identifier[0].value, row.person.uid);
  assert.equal(result.name[0].given[0], row.person.given);
  assert.equal(result.name[0].family, row.person.family);
  assert.equal(result.gender, row.person.gender);
  assert.equal(result.birthDate, row.person.dob);
  assert.deepEqual(await validate(result), {
    valid: true,
    checked: 1,
    issues: [],
  });
});

test("arrays map row by row and flag invalid dates and gender", async () => {
  const rows = [
    {
      patient_id: 42,
      full_name: "Demo",
      birth_date: "2025-02-29",
      gender: "F",
    },
    {
      patient_id: 43,
      full_name: "Example",
      birth_date: "2000-02-29",
      gender: "female",
    },
  ];
  const result = await transform(rows, propose(rows));
  assert.equal(result[0].identifier[0].value, "42");
  const report = await validate(result);
  assert.equal(report.valid, false);
  assert.equal(report.checked, 2);
  assert.deepEqual(report.issues.map((i) => i.path).sort(), [
    "$[0].birthDate",
    "$[0].gender",
  ]);
});

test("Bundle diagnostics identify offending entries", async () => {
  const bundle = load("bundle");
  const report = await validate(bundle);
  assert.equal(report.valid, true);
  assert.equal(report.checked, bundle.entry.length + 1);
  delete bundle.entry[1].resource.status;
  const invalid = await validate(bundle);
  assert.equal(invalid.valid, false);
  assert.ok(
    invalid.issues.some(
      (i) => i.path === "$.entry[1].resource.status" && i.hint,
    ),
  );
});

test("bad FML and unrecognized input cannot silently produce empty resources", async () => {
  assert.equal(propose({ foo: 1 }), "");
  const row = load("person");
  await assert.rejects(
    transform(row, propose(row).replace("tgt.gender", "tgt.gendr")),
    /gendr/,
  );
  await assert.rejects(transform({}, propose(row)), /No fields/);
});

test("server replay applies frozen FML, validates and omits the delivery step", async () => {
  const { replay } = await import("../../scripts/replay.mjs");
  const { serializeFrozen } = await import("../src/frozen.ts");
  const { createContract } = await import("../src/contract.ts");
  const row = load("person");
  const kinds = [
    "directory",
    "summary",
    "contract",
    "mask",
    "transform",
    "validate",
    "output",
    "server",
  ];
  const graph = {
    nodes: kinds.map((kind) => ({ id: kind, data: { kind } })),
    edges: kinds.slice(1).map((target, i) => ({ source: kinds[i], target })),
  };
  const settings = serializeFrozen(graph, {
    contract: { contract: createContract(row) },
    transform: { map: propose(row), pass: false },
  });
  const result = await replay(graph, settings, row);
  assert.equal(result.valid, true);
  assert.equal(result.checked, 1);
  assert.deepEqual(result.steps, kinds.slice(0, -1));
  assert.equal(JSON.stringify(result).includes(row.person.family), false);
  const broken = structuredClone(row);
  broken.person.dob = "2025-02-29";
  assert.equal((await replay(graph, settings, broken)).valid, false);

  const { runBroadcast } = await import("../../scripts/broadcast.mjs");
  const workflow = {
    graph: {
      ...graph,
      nodes: graph.nodes.map((n, x) => ({ ...n, position: { x, y: 0 } })),
    },
    settings,
  };
  const args = {
    project: "a".repeat(32), snapshot: 1, revision: 1, file: 0,
    draft: {
      map: propose(row),
      decisions: [
        { source: "$.person", target: "Patient", action: "change", needed: "", reason: "Convert the person record to R4 Patient." },
      ],
    },
  };
  const frames = [];
  const broadcast = (loader) => runBroadcast(
    args, workflow, "person.json", loader,
    async (frame) => frames.push(structuredClone(frame)),
  );
  const preview = await broadcast(async () => row);
  assert.equal(preview.state, "passed", preview.problem);
  assert.equal(frames[0].state, "running");
  assert.equal(frames.at(-1).after.errors, 0);
  assert.equal(frames.at(-1).draft.map, args.draft.map);
  const draft = frames.at(-1).draft;
  assert.equal(draft.basis, "same");
  assert.equal(frames[draft.step - 1].draft, undefined);
  assert.equal(frames[draft.step].steps.at(-1).title, "MCP proposes FML");
  assert.equal(frames.at(-1).steps.some(s => s.node === "server"), false);
  assert.equal(JSON.stringify(frames).includes(row.person.family), false);
  const stopped = await broadcast(async () => { throw Error("stale source"); });
  assert.equal(stopped.state, "failed");
  assert.equal(frames.at(-1).after, undefined);
});
