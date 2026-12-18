import assert from "node:assert/strict";
import test from "node:test";
import { editorRoute, projectLink, reportTab } from "../src/routes.ts";

test("MCP and project links preserve snapshot and resume the same finding", () => {
  const url = "?project=p&editor&run=2&file=1&finding=0";
  const q = new URLSearchParams(url);
  for (const tab of ["Overview", "Files", "Versions", "Runs"]) {
    const target = projectLink("p", tab, q);
    assert.equal(editorRoute(target), null);
    const report = new URLSearchParams(target);
    assert.equal(reportTab(report), tab);
    assert.equal(report.get("run"), "2");
    assert.equal(
      editorRoute(projectLink("p", "Pipeline", report, q)),
      editorRoute(url)
    );
  }
});
test("different snapshots, projects and revisions do not inherit a file", () => {
  const saved = new URLSearchParams("?project=p&editor&run=2&file=1&version=4");
  for (const [project, run] of [
    ["p", 3],
    ["q", 2],
  ]) {
    const next = new URLSearchParams(
      projectLink(project, "Pipeline", new URLSearchParams("run=" + run), saved)
    );
    assert.equal(next.get("project"), project);
    assert.equal(next.has("file"), false);
    assert.equal(next.has("version"), false);
  }
  assert.notEqual(
    editorRoute("?project=p&editor&version=1"),
    editorRoute("?project=p&editor&version=2")
  );
});
test("bookmarks and legacy demo entry points keep their route", () => {
  assert.equal(
    editorRoute("?editor&project=p"),
    editorRoute("?project=p&editor=")
  );
  for (const view of [
    "?profiles&live&compare",
    "?sources",
    "?coverage=x",
    "?analyze",
    "?demo",
    "?editor",
  ])
    assert.ok(editorRoute(view));
  for (const view of ["", "?mcp", "?settings", "?project=p&tab=runs"])
    assert.equal(editorRoute(view), null);
});

test("contract links preserve exact snapshot, type and optional first file", async () => {
  const { contractLink } = await import("../src/routes.ts");
  for (const file of [undefined, 0, 6]) {
    const q = new URLSearchParams(
      editorRoute(contractLink("p", 27, "Observation", file))
    );
    assert.equal(q.get("project"), "p");
    assert.equal(q.get("run"), "27");
    assert.equal(q.get("contractType"), "Observation");
    assert.equal(q.get("file"), file === undefined ? null : String(file));
  }
});

test("agent activity runs inside Pipeline and returns to the exact draft", async () => {
  const { projectTabs, activityLink } = await import("../src/routes.ts");
  assert.deepEqual(projectTabs, [
    "Overview",
    "Pipeline",
    "Files",
    "Runs",
    "Versions",
  ]);
  const draft = new URLSearchParams("project=p&editor&run=8&file=3&version=2");
  const watch = activityLink("p", draft);
  assert.equal(editorRoute(watch), null);
  assert.equal(new URLSearchParams(watch).has("watch"), true);
  assert.equal(
    projectLink(
      "p",
      "Pipeline",
      new URLSearchParams(watch + "&trace=abc"),
      draft
    ),
    "?" + draft
  );
  assert.equal(
    editorRoute(
      projectLink("p", "Pipeline", new URLSearchParams("project=p&watch"))
    ),
    editorRoute("?project=p&editor")
  );
});

test("path navigation preserves old MCP contract, history and file links", async () => {
  const { studioURL, studioSearch } = await import("../src/routes.ts");
  for (const [link, path] of [
    ["?project=p&editor&file=0&run=8&contractType=&version=7", "/projects/p/pipeline"],
    ["?project=p&watch&trace=abc", "/projects/p/pipeline/activity"],
    ["?project=p&tab=files&folder=a%2Fb", "/projects/p/files"],
    ["?mcp", "/settings/mcp"],
    ["?settings&add", "/settings"],
  ]) {
    const url = new URL(studioURL(link), "http://localhost");
    assert.equal(url.pathname, path);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(studioSearch(url))),Object.fromEntries(new URLSearchParams(link)));
  }
});

test("Validate cannot become green after a successful completeness step", async () => {
  const {validationTone} = await import("../src/validationStatus.ts");
  assert.equal(validationTone(undefined), "idle");
  assert.equal(validationTone({errors:210}), "rejected");
  const snapshot = {base:{errors:0,checked:42},resources:{checked:40,failed:1},routes:[{}],errors:1};
  assert.equal(validationTone({errors:0},snapshot),"rejected");
  assert.equal(validationTone({errors:0}),"finished");
});
