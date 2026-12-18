import assert from "node:assert/strict";
import test from "node:test";
import { fmlExcerpt } from "../src/fmlExcerpt.ts";

test("the Live excerpt keeps both guarded assignments and skips unrelated rules", () => {
  const rule =
    "src.d as d where (d.matches('^[0-9]{4};$')) -> tgt.birthDate = d;";
  const fallback = "src.d as d where (d.empty()) ->\n  tgt.birthDate = d;";
  const map = `group Main(source src, target tgt) {
    src.id as i -> tgt.id = i;
    // -> tgt.birthDate = skip;
    ${rule}
    ${fallback}
    src.n -> tgt.name = 'tgt.birthDate';
  }`;
  assert.equal(fmlExcerpt(map, ["Patient.birthDate"]), rule + "\n" + fallback);
  assert.equal(fmlExcerpt(map, ["Patient.unknown"]), map);
});
