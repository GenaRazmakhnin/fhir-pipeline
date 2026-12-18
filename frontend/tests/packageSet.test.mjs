import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { resolveDependencies } from "../src/packageSet.ts";

// Minimal single-manifest USTAR fixture, no external files or tar executable.
function archive(
  name,
  version,
  dependencies = {},
  filename = "package.tgz",
  fhirVersion = "4.0.1",
) {
  const body = Buffer.from(
    JSON.stringify({
      name,
      version,
      dependencies,
      fhirVersions: [fhirVersion],
      type: "fhir.ig",
    }),
  );
  const tar = Buffer.alloc(2048);
  tar.write("package/package.json");
  tar.write("0000644\0", 100);
  tar.write("0000000\0", 108);
  tar.write("0000000\0", 116);
  tar.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
  tar.write("00000000000\0", 136);
  tar.write("        0", 148);
  tar.write("ustar\0" + "00", 257);
  tar.write(
    tar
      .subarray(0, 512)
      .reduce((s, b) => s + b, 0)
      .toString(8)
      .padStart(6, "0") + "\0 ",
    148,
  );
  body.copy(tar, 512);
  return new File([gzipSync(tar)], filename);
}
const root = {
  name: "root",
  version: "1.0.0",
  profiles: [],
  dependencies: { a: "1.0.0", "hl7.fhir.r4.core": "4.0.1" },
};
test("manifest pins resolve transitively through cycles, regardless of names and ordering", async () => {
  const a = archive("a", "1.0.0", { b: "2.0.0" }, "nested/mystery.TGZ");
  const b = archive("b", "2.0.0", { a: "1.0.0", other: "3.0.0" });
  const result = await resolveDependencies(
    [root],
    [b, a, a, archive("unrelated", "1.0.0"), archive("other", "2.0.0")],
  );
  assert.deepEqual(
    result.packages.map((p) => p.name),
    ["root", "a", "b"],
  );
  assert.deepEqual(result.missing, ["other@3.0.0"]);
  assert.equal(result.packages[0], root);
});
test("skip hidden, invalid, R5 and unrelated archives; refuse ambiguous bytes", async () => {
  const files = [
    archive("a", "1.0.0", {}, ".private/a.tgz"),
    archive("a", "1.0.0", {}, "r5.tgz", "5.0.0"),
    new File(["invalid"], "broken.tgz"),
    archive("a", "0.9.0"),
  ];
  const missing = { packages: [root], missing: ["a@1.0.0"] };
  assert.deepEqual(await resolveDependencies([root], files), missing);
  assert.deepEqual(
    await resolveDependencies(
      [root],
      [archive("a", "1.0.0"), archive("a", "1.0.0", { b: "1.0.0" })],
    ),
    missing,
  );
});
test("never replace already attached packages and cap folder scans", async () => {
  const installed = { ...root, name: "a", version: "2.0.0", dependencies: {} };
  const current = [root, installed];
  const file = archive("a", "1.0.0");
  assert.deepEqual(await resolveDependencies(current, [file]), {
    packages: current,
    missing: ["a@1.0.0"],
  });
  await assert.rejects(
    resolveDependencies([root], Array(129).fill(file)),
    /128/,
  );
});
