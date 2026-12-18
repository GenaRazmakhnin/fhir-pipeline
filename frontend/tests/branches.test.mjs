import assert from "node:assert/strict";
import test from "node:test";
import {
  addBranches,
  branchNodes,
  branchTarget,
  sourceForFile,
  scopedReport,
  removeBranch,
} from "../src/branches.ts";
import { serializeFrozen, readFrozen } from "../src/frozen.ts";
const types = [
  "directory",
  "summary",
  "contract",
  "mask",
  "transform",
  "validate",
  "output",
];
const template = {
  nodes: types.map((kind, i) => ({
    id: kind,
    data: { kind },
    position: { x: i * 220, y: 0 },
  })),
  edges: types
    .slice(1)
    .map((target, i) => ({ id: "e" + i, source: types[i], target })),
};
test("new sources isolate outputs and match exact relative paths before fallback", () => {
  const graph = addBranches(template, template, [
    "a/test.json",
    "b/test.json",
    "a/test.json",
  ]);
  assert.equal(graph.nodes.length, 21);
  assert.equal(new Set(graph.nodes.map((n) => n.id)).size, 21);
  const a = sourceForFile(graph, "a/test.json"),
    b = sourceForFile(graph, "b/test.json");
  assert.notEqual(a.id, b.id);
  assert.equal(sourceForFile(graph, "other").id, "directory");
  const branch = branchNodes(graph, a.id);
  assert.equal(branch.length, 7);
  assert.equal(branchTarget(branch).data.kind, "output");
  assert.deepEqual(
    scopedReport(
      { files: [{ path: "a/test.json" }, { path: "b/test.json" }] },
      a.data.sourcePath
    ).files,
    [{ path: "a/test.json" }]
  );
  assert.equal(removeBranch(graph, a.id).nodes.length, 14);
  assert.throws(() =>
    removeBranch(
      {
        ...graph,
        edges: [...graph.edges, { source: b.id, target: branch[1].id }],
      },
      a.id
    )
  );
  assert.equal(
    sourceForFile({ ...graph, nodes: [...graph.nodes, a] }, "a/test.json"),
    undefined
  );
});
test("frozen graph binds each file path, without storing source records", async () => {
  const graph = addBranches(template, template, ["patient.json"]);
  const source = sourceForFile(graph, "patient.json");
  const saved = serializeFrozen(graph, {
    [source.id]: { input: "private example" },
  });
  assert.ok(!saved.includes("private example"));
  await readFrozen(graph, saved);
  source.data.sourcePath = "other.json";
  await assert.rejects(readFrozen(graph, saved));
});
