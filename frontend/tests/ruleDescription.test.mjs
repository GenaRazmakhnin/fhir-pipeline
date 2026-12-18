import test from "node:test";
import assert from "node:assert/strict";
import { ruleDescription } from "../src/contractBoardModel.ts";
test("shared rules take precedence over template matches and never infer the author", () => {
  const expr =
    "code.coding.where(system = 'http://loinc.org' and code = '718-7').exists()";
  assert.deepEqual(ruleDescription("Hemoglobin", expr, expr), {
    source: "Library · Hemoglobin",
    when: "When code contains LOINC 718-7",
  });
  assert.equal(
    ruleDescription(undefined, expr, expr).source,
    "Matches Studio preset"
  );
  assert.equal(ruleDescription(undefined, "true").when, "Always");
  assert.equal(
    ruleDescription(undefined, "subject.exists()").source,
    "Inline · this rule only"
  );
});
