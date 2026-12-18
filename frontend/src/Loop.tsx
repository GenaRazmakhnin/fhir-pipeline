import { CoverageButton } from "./Heatmap";
import { inventory } from "./inventory";
import { useEffect, useState, useRef } from "react";
import {
  Sparkles,
  Check,
  ArrowUpRight,
  CircleAlert,
  MousePointer2,
} from "lucide-react";
import { ViewportPortal } from "@xyflow/react";
import type { Runtime } from "./runtime";
import { payload, type Job } from "./iterations";
import type { Block } from "./blocks";

export function Cursor({ rt, nodes }: { rt: Runtime; nodes: Block[] }) {
  const s = rt.loop.session;
  const node = nodes.find((n) => n.id === s?.steps.at(-1)?.node);
  if (!s?.running || !node) return null;
  return (
    <ViewportPortal>
      <div
        className="agent-pointer"
        style={{
          transform:
            "translate(" +
            (node.position.x + 142) +
            "px," +
            (node.position.y + 90) +
            "px)",
        }}
      >
        <MousePointer2 fill="#6949d7" stroke="white" size={32} />
        <b>Codex</b>
      </div>
    </ViewportPortal>
  );
}

function Changes({ before, after }: { before: string; after: string }) {
  const a = before.split("\n"),
    b = after.split("\n");
  const out: string[] = [];
  // Limit diff costs for unusually large hand-written maps.
  if (a.length * b.length > 400000) return <pre>{after}</pre>;
  const matrix = Array.from(
    { length: a.length + 1 },
    () => new Uint32Array(b.length + 1),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      matrix[i][j] =
        a[i] === b[j]
          ? matrix[i + 1][j + 1] + 1
          : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && a[i] === b[j]) {
      out.push("  " + a[i++]);
      j++;
    } else if (
      i < a.length &&
      (j === b.length || matrix[i + 1][j] >= matrix[i][j + 1])
    )
      out.push("- " + a[i++]);
    else out.push("+ " + b[j++]);
  }
  return (
    <pre className="diff">
      {out.map((l, k) => (
        <span
          key={k}
          className={l[0] === "+" ? "added" : l[0] === "-" ? "removed" : ""}
        >
          {l + "\n"}
        </span>
      ))}
    </pre>
  );
}

export function Loop({ rt, job }: { rt: Runtime; job: Job }) {
  const { loop } = rt;
  const session = loop.session?.job.id === job.id ? loop.session : undefined;
  const [goal, setGoal] = useState("");
  const [tab, view] = useState("Changes");
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [session?.steps.length]);
  if (!session)
    return (
      <button
        className="primary improve"
        disabled={!!rt.busy}
        onClick={() => loop.prepare(job)}
      >
        <Sparkles />
        Improve FML with Codex
      </button>
    );
  const { selected, attempts, steps, running } = session;
  const a = attempts[selected];
  const baseline = !!session.job.code.trim();
  return (
    <div className="loop">
      <div className="line">
        <Sparkles size={17} /> Mapping iterations
        <button onClick={() => loop.cancel(true)}>
          {running ? "Stop" : "Close"}
        </button>
      </div>
      {!steps.length ? (
        <>
          <textarea
            className="goal"
            placeholder="Optional goal, e.g. map the local identifier to Patient.identifier"
            maxLength={1200}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
          <details>
            <summary>Review what goes to Codex</summary>
            <pre>
              {JSON.stringify(payload(job, goal, job.code, []), null, 2)}
            </pre>
          </details>
          <p>
            Sends the FML draft, field paths, mapping goal and diagnostic hints.
            Check code and keys for sensitive data. Up to 3 calls.
          </p>
          <button className="primary" onClick={() => loop.start(goal)}>
            <Sparkles />
            Start iterations
          </button>
        </>
      ) : (
        <>
          <div className="steps" ref={log} aria-live="polite">
            {steps.map((s, i) => (
              <button
                key={i}
                className={
                  s.failed
                    ? "problem"
                    : running && i === steps.length - 1
                      ? "live"
                      : ""
                }
                disabled={running || !attempts[s.index]}
                onClick={() => loop.select(s.index)}
              >
                {s.failed ? (
                  <CircleAlert />
                ) : running && i === steps.length - 1 ? (
                  <span className="pulse" />
                ) : (
                  <Check />
                )}
                <span>
                  {s.title}
                  <small>{s.detail}</small>
                </span>
              </button>
            ))}
          </div>
          {!!a && (
            <>
              <div className="line versions">
                {attempts.map((v, i) => (
                  <button
                    key={i}
                    disabled={running}
                    className={selected === i ? "picked" : ""}
                    onClick={() => loop.select(i)}
                  >
                    {i === 0 && baseline
                      ? "Original"
                      : "v" + (i + (baseline ? 0 : 1))}{" "}
                    {v.report?.valid ? "✓" : v.failure || v.report ? "!" : ""}
                  </button>
                ))}
              </div>
              <div className="tabs">
                {["Changes", "FML", "Output"].map((t) => (
                  <button
                    key={t}
                    className={tab === t ? "chosen" : ""}
                    onClick={() => view(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
              {tab === "Changes" ? (
                <Changes
                  before={attempts[selected - 1]?.code || session.job.code}
                  after={a.code}
                />
              ) : (
                <pre>
                  {tab === "FML"
                    ? a.code
                    : a.output === undefined
                      ? "No output"
                      : inventory(a.output).paths.join("\n")}
                </pre>
              )}
              {a.output !== undefined && (
                <CoverageButton
                  data={a.output}
                  before={attempts[selected - 1]?.output ?? job.input}
                  label="Compare completeness"
                />
              )}
              {a.kept != null && (
                <div className={a.kept < 100 ? "bad" : "good"}>
                  {a.kept.toFixed(2)}% of populated fields retained vs first
                  output
                </div>
              )}
              {a.failure && <div className="bad">{a.failure}</div>}
              {a.report && (
                <div className={a.report.valid ? "good" : "bad"}>
                  {a.report.checked} checked · {a.report.issues.length} issues
                  {a.report.issues.slice(0, 5).map((e, i) => (
                    <div key={i}>
                      {e.path} · {e.message}
                    </div>
                  ))}
                </div>
              )}
              {!running &&
                a.report?.valid &&
                (a.kept ?? 100) >= 100 &&
                a.code !== job.code && (
                  <button
                    className="primary"
                    onClick={() =>
                      rt.patch(job.id, { map: a.code, pass: false })
                    }
                  >
                    <ArrowUpRight />
                    Use this draft
                  </button>
                )}
            </>
          )}
        </>
      )}
    </div>
  );
}
