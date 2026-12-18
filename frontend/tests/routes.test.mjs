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
