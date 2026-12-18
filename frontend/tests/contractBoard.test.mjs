import test from "node:test";
import assert from "node:assert/strict";
import { contractResources } from "../src/contractBoardModel.ts";

const groups = [{ type: "Bundle" }, { type: "Observation" }];
const rule = {
  type: "Observation",
  enabled: true,
  expression: "status.exists()",
};
const result = { routing: [{ type: "Observation", overlap: 1, unmatched: 2 }] };

test("show resource types before Bundle and keep rules for types outside the current file", () => {
  const rows = contractResources(groups, {
    rules: [{ ...rule, type: "Patient" }],
  });
  assert.deepEqual(
    rows.map((r) => [r.type, r.state]),
    [
      ["Observation", "base"],
      ["Patient", "defined"],
      ["Bundle", "base"],
    ]
  );
});
test("an empty condition needs attention until skipped", () => {
  const blank = { ...rule, expression: " " };
  assert.equal(contractResources(groups, { rules: [blank] })[0].state, "needs");
  assert.equal(
    contractResources(groups, { rules: [{ ...blank, enabled: false }] })[0]
      .state,
    "base"
  );
});
test("review overlaps and unmatched records only when their policy requires it", () => {
  const row = (mode, strict = false) =>
    contractResources(groups, { rules: [rule, rule], mode, strict }, result)[0];
  assert.equal(row("unique").label, "1 overlap");
  assert.equal(row("first").state, "defined");
  assert.equal(row("collect").state, "defined");
  assert.equal(row("collect", true).label, "2 unmatched");
});
