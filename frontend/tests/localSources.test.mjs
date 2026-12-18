import assert from "node:assert/strict";
import test from "node:test";
import { localReader } from "../src/localSources.ts";
import { assess } from "../src/assessment.ts";

function local(path, text = "{}") {
  const file = new File([text], path.split("/").at(-1));
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
}
const read = (reader, path) =>
  reader("sources/file?path=" + encodeURIComponent(path));

test("only relative paths from the selected folder appear; hidden, traversal and control names stay out", async () => {
  const get = localReader([
    local("input/sub/a #+.JSON", '\uFEFF{"n":1}'),
    local("input/.env.json"),
    local("input/.git/config.json"),
    local("input/../file.json"),
    local("input/unsafe\nfile.json"),
    local("input/photo.jpg"),
  ]);
  const summary = await get("sources/summary");
  assert.equal(summary.directory, "input");
  assert.equal(summary.skipped, 1);
  assert.equal(summary.files[0].error, "Skipped: unsupported format");
  assert.deepEqual(
    (await get("sources")).files.map((f) => f.path),
    ["sub/a #+.JSON"],
  );
  assert.deepEqual(await read(get, "sub/a #+.JSON"), { n: 1 });
  for (const path of ["../file.json", "photo.jpg", "input/sub/a #+.JSON"])
    await assert.rejects(read(get, path));
  await assert.rejects(get("http://example.org"));
});
test("CSV and TSV preserve duplicate, blank and prototype keys, strings, escaped delimiters and multiline values", async () => {
  const get = localReader([
    local(
      "rows.csv",
      'id,id,,__proto__,name\r\n001,002,0,ok,"Smith, ""Alice""\r\nExample"\r\n',
    ),
    local("other.tsv", "one\ttwo\nfalse\t\n"),
  ]);
  assert.deepEqual(await read(get, "rows.csv"), [
    {
      id: "001",
      id_2: "002",
      column_3: "0",
      ["__proto__"]: "ok",
      name: 'Smith, "Alice"\r\nExample',
    },
  ]);
  assert.deepEqual(await read(get, "other.tsv"), [{ one: "false", two: "" }]);
});
test("line-delimited JSON parses independently; malformed records and CSV never expose snippets", async () => {
  const get = localReader([
    local("records.ndjson", '{"n":1}\r\n\n{"n":2}'),
    local("broken.jsonl", '{"n":1}\nsecret'),
    local("broken.csv", "id,name\nsecret"),
    local("data.jsonl", '{"n":0}'),
  ]);
  assert.deepEqual(await read(get, "records.ndjson"), [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(await read(get, "data.jsonl"), [{ n: 0 }]);
  await assert.rejects(
    read(get, "broken.jsonl"),
    (e) => !e.message.includes("secret"),
  );
  const report = await assess(get);
  assert.deepEqual(
    report.files.map((f) => f.kind),
    ["Unreadable", "Unreadable", "JSON", "JSON"],
  );
  assert.ok(!JSON.stringify(report).includes("secret"));
});
test("scan limits and duplicate names prevent reads before accessing contents", async () => {
  const entries = Array.from({ length: 257 }, (_, i) =>
    local(String(i).padStart(3, "0") + ".json"),
  );
  const reader = localReader(entries);
  assert.equal((await reader("sources")).files.length, 256);
  await assert.rejects(read(reader, "256.json"));
  const fake = (name, mib) => ({ name, size: mib * 1024 * 1024 });
  const get = localReader([
    fake("a.csv", 17),
    ...Array.from("bcdef", (n) => fake(n + ".csv", 16)),
    local("g.json"),
    local("g.json"),
  ]);
  assert.deepEqual(
    (await get("sources/summary")).files
      .filter((f) => f.error)
      .map((f) => f.error),
    [
      "Skipped: file exceeds 16 MiB",
      "Skipped: scan limits",
      "Skipped: duplicate path",
    ],
  );
  await assert.rejects(localReader(Array(10_001).fill(entries[0]))("sources"));
});
