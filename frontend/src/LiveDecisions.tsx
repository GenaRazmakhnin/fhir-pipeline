import { useEditorQuery } from "./EditorRoute";
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { Radio, Unplug } from "lucide-react";
import { checkProfiles } from "./profiles";
import type { Policy, ProfileResult } from "./profileTypes";
import "./live.css";

type Props = {
  policy: Policy;
  input: unknown;
  disabled?: boolean;
  onChange: (policy: Policy) => void;
};
type Command = {
  id: string;
  op: "inspect" | "preview";
  args: { mode: Policy["mode"]; rev: number; reverse: boolean };
};
type Preview = {
  draft: Policy;
  input: unknown;
  policy: Policy;
  result: ProfileResult;
};
async function post<T>(route: string, body: object): Promise<T> {
  const r = await fetch("/api/live/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw Error("Live session unavailable");
  return r.status === 204 ? (undefined as T) : r.json();
}
function candidate(draft: Policy, reverse: boolean, mode: Policy["mode"]) {
  const order = draft.rules.filter((r) => r.group === "specific");
  if (reverse) order.reverse();
  let i = 0;
  return {
    ...draft,
    mode,
    rules: draft.rules.map((r) => (r.group === "specific" ? order[i++] : r)),
  };
}
function Compare({
  policy,
  input,
  disabled,
  select,
}: {
  policy: Policy;
  input: unknown;
  disabled?: boolean;
  select: (p: Preview) => void;
}) {
  const [running, start] = useState(
    useEditorQuery().has("compare")
  );
  const [rows, set] = useState<Preview[]>([]);
  const [error, fail] = useState(false);
  useEffect(() => {
    set([]);
    fail(false);
    if (!running || disabled || input == null) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        for (const [mode, reverse] of [
          ["unique", false],
          ["first", false],
          ["first", true],
          ["collect", false],
        ] as const) {
          if (cancelled) return;
          const next = candidate(policy, reverse, mode);
          const result = await checkProfiles(input, next);
          if (cancelled) return;
          set((prev) => [
            ...prev,
            { draft: policy, policy: next, input, result },
          ]);
        }
      } catch {
        if (!cancelled) fail(true);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [running, policy, input, disabled]);
  return (
    <>
      <div>
        <button
          className="minor"
          disabled={disabled || input == null}
          onClick={() => start(!running)}
        >
          {running ? "Hide comparison" : "Compare 4 policies"}
        </button>
        {running && (
          <span>
            {error
              ? "Check the conditions and IGs"
              : rows.length < 4
              ? "Validating locally… " + rows.length + "/4"
              : "Local comparison · select a policy to preview"}
          </span>
        )}
      </div>
      {running && (
        <div className="compare-grid">
          {rows.map((v, i) => (
            <button key={i} disabled={disabled} onClick={() => select(v)}>
              <b>
                {v.policy.mode === "first"
                  ? "First · " +
                    (v.policy.rules.find(
                      (r) => r.enabled && r.group === "specific"
                    )?.label || "—")
                  : v.policy.mode === "unique"
                  ? "Unique"
                  : "Collect"}
              </b>
              <span>
                {v.result.assignments} assigned · {v.result.profileFailed}{" "}
                failed IG
              </span>
              <span>
                Conflicts {v.result.conflicts} · Unmatched {v.result.unmatched}
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
export function LiveDecisions(props: Props) {
  const { policy, input, onChange, disabled } = props;
  const [code, setCode] = useState(""),
    [token, connect] = useState(""),
    [status, say] = useState(""),
    [waiting, wait] = useState(false);
  const [lines, log] = useState<string[]>([]),
    [view, show] = useState<Preview>();
  const rev = useRef(0),
    current = useRef(props),
    live = useRef("");
  const visible =
    view?.draft === policy && view.input === input ? view : undefined;
  useLayoutEffect(() => {
    if (current.current.policy !== policy || current.current.input !== input) {
      rev.current++;
      show(undefined);
    }
    current.current = props;
  });
  const record = (line: string) => log((old) => [line, ...old].slice(0, 5));
  function close() {
    const key = live.current;
    live.current = "";
    if (key) void post("disconnect", { token: key }).catch(() => {});
  }
  useEffect(() => {
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, []);
  async function pair() {
    wait(true);
    say("");
    try {
      const r = await post<{ token: string }>("pair", { code: code.trim() });
      live.current = r.token;
      connect(r.token);
      setCode("");
      show(undefined);
      log([]);
      rev.current++;
    } catch {
      say("Check code or start a new session.");
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    if (!token) return;
    let done = false,
      timer = 0;
    async function run({ op, id, args }: Command) {
      const reply = (value: object) => post("reply", { token, id, ...value });
      const { policy: draft, input, disabled } = current.current;
      const start = rev.current;
      if (disabled) return reply({ error: "busy" });
      if (!input) return reply({ error: "unavailable" });
      if (op === "preview" && start !== args.rev) {
        say("Draft changed · inspect again");
        return reply({ error: "stale_revision" });
      }
      const reverse = op === "preview" && args.reverse;
      const next =
        op === "inspect" ? draft : candidate(draft, reverse, args.mode);
      say("Running R4 + profile checks…");
      let result: ProfileResult;
      try {
        result = await checkProfiles(input, next);
      } catch {
        say("Validation failed · check conditions and packages");
        return reply({ error: "failed" });
      }
      if (done) return;
      if (start !== rev.current || current.current.disabled) {
        say("Draft changed · inspect again");
        return reply({ error: "stale_revision" });
      }
      if (op === "preview") rev.current++;
      const {
        assignments,
        profileFailed,
        conflicts,
        unmatched,
        baseFailed,
        routes,
      } = result;
      const specific = routes.reduce(
        (n, r) => n + (r.group === "specific" ? r.assigned : 0),
        0
      );
      show({ draft, input, policy: next, result });
      const priority =
        next.mode === "first"
          ? " / " +
            (next.rules.find((r) => r.group === "specific" && r.enabled)
              ?.label || "—") +
            " first"
          : "";
      record(
        (op === "inspect" ? "Draft" : "Preview") +
          " · " +
          next.mode +
          priority +
          " · " +
          specific +
          " specific · " +
          profileFailed +
          " failed IG · " +
          conflicts +
          " conflicts · " +
          unmatched +
          " unmatched"
      );
      say("");
      await reply({
        result: {
          rev: rev.current,
          mode: next.mode,
          reverse,
          assignments,
          profileFailed,
          conflicts,
          unmatched,
          baseFailed,
          specific,
          routes: routes.map(({ matched, assigned, failed }) => ({
            matched,
            assigned,
            failed,
          })),
        },
      });
    }
    async function poll() {
      try {
        const cmd = await post<Command | null>("poll", { token });
        if (!done && cmd) await run(cmd);
        if (!done) timer = window.setTimeout(poll, 750);
      } catch {
        if (!done) {
          say("Connection lost · pair again");
          close();
          connect("");
        }
      }
    }
    void poll();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [token]);
  return (
    <section className="live-decisions">
      <div>
        <Radio size={16} />
        <strong>Live MCP</strong>
        <a
          href="/settings/mcp"
          target="_blank"
          rel="noopener"
          style={{ textDecoration: "underline" }}
        >
          Setup
        </a>
        {token ? (
          <>
            <span>Connected · preview only</span>
            <button
              onClick={() => {
                close();
                connect("");
                say("");
              }}
            >
              <Unplug size={14} />
              Disconnect
            </button>
          </>
        ) : (
          <>
            <input
              aria-label="MCP pairing code"
              autoComplete="off"
              placeholder="Pairing code"
              maxLength={16}
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
              onKeyDown={(e) => {
                if (e.key === "Enter" && code && !waiting) void pair();
              }}
            />
            <button
              className="minor"
              onClick={pair}
              disabled={!code || waiting}
            >
              Connect
            </button>
            <span>
              Run open_live in your MCP client · aggregate counts only
            </span>
          </>
        )}
        {status && <span role="status">{status}</span>}
      </div>
      {!token && !lines.length && (
        <Compare
          policy={policy}
          input={input}
          disabled={disabled}
          select={show}
        />
      )}
      {!!lines.length && (
        <div className="live-trace" aria-live="polite">
          {lines.map((line, i) => (
            <span key={i}>{line}</span>
          ))}
        </div>
      )}
      {visible && (
        <div>
          <b>R4 failed {visible.result.baseFailed}</b>
          {visible.result.routes.map((r) => (
            <span key={r.id}>
              {r.label} · {r.matched} matched → {r.assigned} assigned ·{" "}
              {r.failed} failed
            </span>
          ))}
          {visible.policy !== policy && (
            <button
              className="minor"
              disabled={disabled}
              onClick={() => {
                onChange(visible.policy);
                record("Applied to draft · save to update contract");
              }}
            >
              Use preview
            </button>
          )}
        </div>
      )}
    </section>
  );
}
