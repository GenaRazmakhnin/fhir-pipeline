import { Link } from "react-router";
import { useEditorQuery } from "./EditorRoute";
import { reviewKey } from "./reviewKey";
import { request } from "./inventory";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, TriangleAlert, Workflow } from "lucide-react";
import { assessFile, type FileReport } from "./assessment";
import {
  fieldCoverage,
  compareFinding,
  occurrences,
  type Finding,
} from "./findingReview";
import type { Runtime } from "./runtime";
import type { OpenProject } from "./projectEditor";
import "./findings.css";

export function Findings({
  files,
  previous,
  inspect,
  link,
}: {
  files: FileReport[];
  previous: Map<string, FileReport>;
  inspect: (path: string) => void;
  link?: string;
}) {
  const [selected, select] = useState(""),
    [limit, more] = useState(8);
  const rows = files
    .flatMap((file, index) => {
      const issues: Finding[] = [...file.findings];
      if (file.problem)
        issues.push({
          path: "File",
          message: file.problem,
          severity: "error",
          count: 1,
          hint: "Check file access, encoding, format and scan limits before mapping.",
        });
      return issues.map((issue, i) => ({
        file,
        index,
        issue,
        i,
        key: index + "-" + i,
      }));
    })
    .sort(
      (a, b) =>
        a.issue.severity.localeCompare(b.issue.severity) ||
        b.issue.count - a.issue.count
    );
  return (
    <section className="ps-box findings">
      <h2>
        <TriangleAlert />
        Findings
      </h2>
      {rows.slice(0, limit).map(({ file, index, issue, i, key }) => {
        const open = selected === key,
          old = previous.get(file.path);
        return (
          <div key={key}>
            <button
              className="ps-item"
              aria-expanded={open}
              onClick={() => select(open ? "" : key)}
            >
              <span className={"ps-dot " + issue.severity} />
              <div>
                <b>{issue.path}</b>
                <small>
                  {issue.message} · {file.path}
                </small>
              </div>
              <b>× {issue.count.toLocaleString()}</b>
              <ChevronRight />
            </button>
            {open && (
              <div className="finding-detail">
                <small>
                  {issue.severity} · {issue.count}{" "}
                  {issue.count === 1 ? "occurrence" : "occurrences"}
                  {old &&
                    !old.problem &&
                    !file.problem &&
                    " · Previously " + occurrences(old, issue)}
                  {!!file.checked &&
                    " · " +
                      file.affected +
                      " of " +
                      file.checked +
                      " checked resources with errors in this file"}
                </small>
                <p>{issue.hint}</p>
                <div>
                  <button onClick={() => inspect(file.path)}>
                    File report
                  </button>
                  {link && !file.problem && (
                    <Link to={link + "&file=" + index + "&finding=" + i}>
                      <Workflow />
                      Review in pipeline
                    </Link>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
      {!rows.length && (
        <p>
          {files.length
            ? "No findings in analyzed files."
            : "No supported files in this directory."}
        </p>
      )}
      {rows.length > limit && (
        <button onClick={() => more(limit + 25)}>
          Show more · {rows.length - limit} remaining
        </button>
      )}
    </section>
  );
}

export function Review({
  workspace,
  rt,
}: {
  workspace: OpenProject;
  rt: Runtime;
}) {
  const query = useEditorQuery();
  const file = workspace.report?.files[Number(query.get("file"))];
  const issue = file?.findings[Number(query.get("finding"))];
  const source = workspace.graph.nodes.find(
    (n) => n.id === workspace.selectedSource
  );
  const targets = rt.nodes.filter(
    (n) =>
      n.data.kind === "validate" && rt.ancestors(n.id).at(-1)?.id === source?.id
  );
  const validation = targets.length === 1 ? targets[0] : undefined;
  const record = validation && rt.records[validation.id];
  const session = rt.loop.session;
  const attempt =
    session?.job.freshFile === file?.path && session
      ? session.attempts[session.selected]
      : undefined;
  const output = attempt?.report
    ? attempt.output
    : record?.report
    ? record.output
    : undefined;
  const current = source && rt.records[source.id]?.input;
  const original = source && workspace.settings[source.id]?.input;
  const same = useMemo(
    () =>
      current !== undefined &&
      (current === original || reviewKey(current) === reviewKey(original)),
    [current, original]
  );
  const [available, show] = useState(false);
  useEffect(() => {
    if (!file || !same || rt.frozen) return;
    let stopped = false;
    async function check() {
      try {
        const draft = await request("agent");
        if (!stopped) show(draft?.file === file?.path);
      } catch {
        if (!stopped) show(false);
      }
    }
    void check();
    const timer = setInterval(check, 3500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [file, same, rt.frozen]);
  const [review, set] = useState<{ output: unknown; label: string }>();
  useEffect(() => {
    let stale = false;
    if (output === undefined || !file || !issue) {
      set(undefined);
      return;
    }
    assessFile("output.json", 0, output)
      .then((result) => {
        if (!stale)
          set({
            output,
            label: [
              compareFinding(file, issue, result),
              fieldCoverage(file, issue, result),
            ]
              .filter(Boolean)
              .join(" · "),
          });
      })
      .catch(() => {
        if (!stale) set({ output, label: "Check unavailable" });
      });
    return () => {
      stale = true;
    };
  }, [output, file, issue]);
  if (!file || !issue || !source || !same) return null;
  const transform =
    validation &&
    rt.ancestors(validation.id).find((n) => n.data.kind === "transform");
  return (
    <div className="review-line">
      <button popoverTarget="review-info" title={issue.path}>
        <TriangleAlert />
        {issue.path}
      </button>
      <span role="status">
        {output === undefined
          ? issue.message
          : review?.output === output
          ? review.label
          : "Checking…"}
      </span>
      <div popover="auto" id="review-info">
        <b>
          {file.path} · {issue.count} × {issue.message}
        </b>
        <p>{issue.hint}</p>
        <small>
          Counts compare this finding in the snapshot and the current output.
          Review coverage before accepting changes.
        </small>
      </div>
      {available && !rt.frozen && transform && !session && (
        <button
          disabled={!!rt.busy}
          onClick={() => rt.mapFile(source.id, file.path)}
        >
          Review MCP
        </button>
      )}
      {transform && <button onClick={() => rt.edit(transform.id)}>FML</button>}
      {validation && !session && (
        <button
          disabled={!!rt.busy}
          onClick={() => {
            rt.edit(validation.id);
            void rt.run(validation);
          }}
        >
          Recheck
        </button>
      )}
    </div>
  );
}
