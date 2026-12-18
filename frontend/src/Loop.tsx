import { ProfileReport } from "./ProfileReport";
import { ScanTrace } from "./Folder";

import { Comparison } from "./Diagnostics";
import type { Exchange } from "./audit";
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
import { type Job } from "./iterations";
import type { Block } from "./blocks";

function RepairTrace({ rt }: { rt: Runtime }) {
  const s = rt.loop.session!;
  const { attempts, steps, job, running } = s;
  const latest = attempts.at(-1);
  const first = job.code.trim() || job.passthrough ? attempts[0] : undefined;
  const issue = first?.report?.issues.find((d) => d.severity === "error");
  const event = steps.at(-1);
  const calls = steps.filter((t) => t.agent).length;
  const hasDraft =
    attempts.length > (job.code.trim() || job.passthrough ? 1 : 0);
  const previous = attempts.at(-2)?.code ?? job.code;
  const lines = (text: string) =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  const before = lines(previous),
    after = lines(latest?.code ?? previous);
  // Prefer the edit for the failing field over unrelated formatting or cleanup.
  const field = issue?.path
    .split(".")
    .at(-1)
    ?.replace(/\[\d+\]/g, "");
  function change(a: string[], b: string[]) {
    const known = new Set(b);
    const changed = a.filter((line) => !known.has(line));
    return (
      (field && changed.find((line) => line.includes("." + field))) ||
      changed[0]
    );
  }
  const removed = change(before, after),
    added = change(after, before);
  const status = (a: typeof latest) =>
    a?.failure
      ? "FML failed"
      : a?.report
        ? a.report.valid
          ? "Passed"
          : a.report.issues.length +
            (a.report.issues.length === 1 ? " issue" : " issues")
        : "Checking…";
  const state = (a: typeof latest) =>
    a?.failure || a?.report?.valid === false
      ? "err"
      : a?.report?.valid
        ? "ok"
        : "";
  const waiting = running && event?.agent;
  const rules = s.calls.at(-1)?.decisions.filter((d) => d.action === "change");
  const needed = s.calls
    .at(-1)
    ?.decisions.find((d) => d.action === "needs_input" || d.needed);
  return (
    <div className="repair-trace" aria-live="polite">
      <div className="trace-head">
        <Sparkles size={18} /> Mapping loop{" "}
        <small>
          {running
            ? event?.title
            : needed
              ? "Needs input"
              : event?.failed
                ? event.title
                : "Review draft"}
        </small>
      </div>
      <div className="trace-chain">
        <div className={state(first)}>
          Original
          <strong>
            {job.code.trim() || job.passthrough ? status(first) : "No map"}
          </strong>
        </div>
        {calls > 0 && (
          <>
            <span>→</span>
            <div key={calls} className={waiting ? "thinking" : "agent"}>
              MCP · {calls}
              <strong>
                {waiting
                  ? "Loading…"
                  : needed
                    ? "No FML"
                    : event?.failed && !hasDraft
                      ? needed
                        ? "Needs input"
                        : "Stopped"
                      : hasDraft
                        ? "FML received"
                        : "No edit"}
              </strong>
            </div>
          </>
        )}
        {hasDraft && (
          <>
            <span>→</span>
            <div key={"v" + attempts.length} className={state(latest)}>
              Recheck<strong>{status(latest)}</strong>
            </div>
          </>
        )}
      </div>
      {needed ? (
        <div className="trace-note">
          {latest?.recheck && latest.profiles
            ? latest.profiles.profileFailed +
              " profile failures · " +
              latest.profiles.conflicts +
              " conflicts · " +
              latest.profiles.unmatched +
              " unmatched"
            : needed.target + " · " + needed.needed}
        </div>
      ) : job.freshFile && rules?.length ? (
        <div className="trace-note">
          {rules.length} proposed · {rules[0].source} → {rules[0].target}
        </div>
      ) : hasDraft && (removed || added) ? (
        <div className="trace-code">
          {removed && <code>− {removed}</code>}
          {added && <code>+ {added}</code>}
        </div>
      ) : (
        <div className="trace-note">
          {issue
            ? issue.path + " · " + issue.message
            : first?.failure
              ? "FML execution failed"
              : event?.detail}
        </div>
      )}
    </div>
  );
}

export function Cursor({ rt, nodes }: { rt: Runtime; nodes: Block[] }) {
  const s = rt.loop.session;
  const node = nodes.find((n) => n.id === s?.steps.at(-1)?.node);

  const room = !nodes.some(
    (n) =>
      n.position.x < 490 &&
      n.position.x + 184 > 0 &&
      n.position.y < 360 &&
      n.position.y + 120 > 145,
  );
  const checked = nodes.find(
    (n) => n.data.kind === "validate" && rt.records[n.id]?.profiles,
  );
  const result = checked && rt.records[checked.id].profiles;
  if (!s && room && checked && result && !rt.scan.state?.running)
    return (
      <ViewportPortal>
        <button
          className="repair-trace qa-trace nodrag nopan profile-trace"
          onClick={() => rt.edit(checked.id)}
        >
          <b>
            Profile validation{" "}
            <span>{result.valid ? "Passed" : "Needs review"}</span>
          </b>
          <div>
            {[
              ["R4 checked", result.checked],
              ["IG checks", result.assignments],
              ["Conflicts", result.conflicts],
            ].map(([k, v]) => (
              <div key={k}>
                {k}
                <strong>{v}</strong>
              </div>
            ))}
          </div>
          <small>
            {result.issues.find((i) => i.severity === "error")?.message ||
              result.packages.join(" · ")}
          </small>
        </button>
      </ViewportPortal>
    );
  if (!s || !s.steps.length)
    return room &&
      rt.scan.state &&
      nodes.some((n) => n.id === rt.scan.state?.id) ? (
      <ViewportPortal>
        <ScanTrace rt={rt} />
      </ViewportPortal>
    ) : null;
  return (
    <ViewportPortal>
      {room && nodes.some((n) => n.id === s.job.id && n.data.folded) && (
        <RepairTrace rt={rt} />
      )}
      {s.running && node && (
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
          <b>{s.steps.at(-1)?.agent ? "Codex" : "Local"}</b>
        </div>
      )}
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
    <pre
      className="diff"
      ref={(el) => {
        if (el) {
          const changed = el.querySelector<HTMLElement>(".removed,.added");
          if (changed) el.scrollTop = changed.offsetTop - 45;
        }
      }}
    >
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

function Decisions({ call }: { call: Exchange }) {
  return (
    <div className="audit-entry">
      <b>Agent · field decisions</b>
      {call.decisions.map((d, i) => (
        <div className={"decision " + d.action} key={i}>
          <b>
            {d.action === "needs_input"
              ? "Needs input"
              : d.action === "keep"
                ? "Keep"
                : "Proposed change"}
          </b>
          <code>
            {d.source || "Unknown source"} → {d.target}
          </code>
          <div>{d.reason}</div>
          {d.needed && <strong>Needed · {d.needed}</strong>}
        </div>
      ))}
      <details>
        <summary>MCP proposal</summary>
        <pre>{call.prompt}</pre>
        <pre>{call.response}</pre>
      </details>
    </div>
  );
}

export function History({ rt, id }: { rt: Runtime; id: string }) {
  const target = [id, ...rt.ancestors(id).map((n) => n.id)].find(
    (key) => rt.records[key]?.history?.length,
  );
  if (!target) return null;
  const record = rt.records[target];
  return (
    <div>
      <h3>Mapping history · this tab</h3>
      {record.history!.map((entry, k) => {
        const chosen = entry.versions[entry.selected];
        const needsInput = entry.calls.some((c) =>
          c.decisions.some((d) => d.action === "needs_input" || d.needed),
        );
        const active =
          record.history?.findIndex((h) => h.selected >= 0) === k &&
          chosen &&
          record.map === chosen.code &&
          !record.pass;
        return (
          <details
            key={entry.time}
            className="audit-entry"
            open={k === 0 || undefined}
          >
            <summary>
              {entry.name} · {new Date(entry.time).toLocaleTimeString()} ·{" "}
              {active
                ? "Applied"
                : chosen
                  ? "Previously applied"
                  : needsInput
                    ? "Needs input"
                    : "Not applied"}
            </summary>
            <small>
              {entry.goal || "No extra goal"} · {entry.calls.length} MCP{" "}
              {entry.calls.length === 1 ? "call" : "calls"}
            </small>
            {entry.calls.map((call, i) => {
              const v =
                call.version === undefined
                  ? undefined
                  : entry.versions[call.version];
              const previous = call.version
                ? entry.versions[call.version - 1]
                : undefined;
              return (
                <details
                  key={i}
                  open={
                    call.version === entry.selected || needsInput || undefined
                  }
                >
                  <summary>
                    Attempt {i + 1} ·{" "}
                    {call.version === entry.selected
                      ? "Accepted"
                      : "Not selected"}
                  </summary>
                  <Decisions call={call} />
                  {v && (
                    <>
                      <details>
                        <summary>Full FML diff</summary>
                        <Changes before={previous?.code ?? ""} after={v.code} />
                      </details>
                      {v.report && previous?.report && (
                        <Comparison
                          before={previous.report}
                          after={v.report}
                          label="Attempt comparison"
                        />
                      )}
                      <small>
                        {v.failure ??
                          (v.report?.valid
                            ? "Validation passed"
                            : "Validation failed")}
                        {v.kept != null
                          ? " · " + v.kept.toFixed(2) + "% retained"
                          : ""}
                      </small>
                    </>
                  )}
                </details>
              );
            })}
            {entry.selected > 1 && (
              <details>
                <summary>Original → accepted FML</summary>
                <Changes before={entry.versions[0].code} after={chosen.code} />
              </details>
            )}
          </details>
        );
      })}
    </div>
  );
}

export function Loop({ rt, job }: { rt: Runtime; job: Job }) {
  const { loop } = rt;
  const session = loop.session?.job.id === job.id ? loop.session : undefined;
  const [tab, view] = useState("Changes");
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [session?.steps.length]);
  if (!session) return null;
  const { selected, attempts, steps, running } = session;
  const a = attempts[selected];
  const current = attempts.at(-1);
  const baseline = !!session.job.code.trim() || session.job.passthrough;
  return (
    <div className="loop">
      <div className="line">
        <Sparkles size={17} /> Mapping iterations
        <button onClick={() => loop.cancel(true)}>
          {running ? "Stop" : "Close"}
        </button>
      </div>
      {session.job.freshFile && (
        <div className="fresh-info">
          <b>{session.job.freshFile}</b> · External proposal
        </div>
      )}
      {!!steps.length && (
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
          {a?.profiles && (
            <div className="route-audit">
              <b>Profile decisions · {a.profiles.mode.toUpperCase()}</b>
              <table>
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Hits</th>
                    <th>Applied</th>
                    <th>Failed</th>
                  </tr>
                </thead>
                <tbody>
                  {a.profiles.routes
                    .filter((r) => r.enabled)
                    .map((r) => (
                      <tr key={r.id}>
                        <td>{r.label}</td>
                        <td>{r.matched}</td>
                        <td>{r.assigned}</td>
                        <td>{r.failed}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              {current?.recheck && current.profiles && (
                <div className="recheck-note">
                  <b>Rechecked · no FML applied</b>
                  <br />
                  R4 failures {attempts[0].profiles?.baseFailed} →{" "}
                  {current.profiles.baseFailed} · Profile failures{" "}
                  {attempts[0].profiles?.profileFailed} →{" "}
                  {current.profiles.profileFailed}
                  <br />
                  Conflicts {attempts[0].profiles?.conflicts} →{" "}
                  {current.profiles.conflicts} · Unmatched{" "}
                  {attempts[0].profiles?.unmatched} →{" "}
                  {current.profiles.unmatched}
                </div>
              )}
            </div>
          )}
          {a?.profiles && (
            <ProfileReport result={a.profiles} before={session.job.before} />
          )}
          {session.calls.map((call, i) =>
            call.version === undefined || call.version === selected ? (
              <Decisions key={i} call={call} />
            ) : null,
          )}

          {a?.report && selected > 0 && attempts[selected - 1]?.report && (
            <Comparison
              before={attempts[selected - 1].report!}
              after={a.report}
              label={
                a.recheck
                  ? "WASM · original → recheck"
                  : "WASM · before → draft"
              }
            />
          )}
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
                      : v.recheck
                        ? "Unchanged"
                        : "v" + (i + (baseline ? 0 : 1))}{" "}
                    {v.report?.valid ? "✓" : v.failure || v.report ? "!" : ""}
                  </button>
                ))}
              </div>
              {a.recheck ? (
                <p>
                  No safe mapping was proposed. Source values were preserved.
                </p>
              ) : (
                <>
                  {" "}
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
                </>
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
              {!session.job.freshFile && rt.canAccept && (
                <button className="primary" onClick={rt.accept}>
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
