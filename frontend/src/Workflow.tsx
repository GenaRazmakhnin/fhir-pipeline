import { useEffect, useState, useRef } from "react";
import {
  WandSparkles,
  Activity,
  ChevronDown,
  X,
  ArrowRight,
} from "lucide-react";
import type { Runtime, RecordState } from "./runtime";
import { request } from "./inventory";
import { inspectIG } from "./engine";

export function Builder({
  get = request,
  build,
  ig,
  selected,
}: {
  get?: (route:string) => Promise<any>;
  build: (input: RecordState, ig?: RecordState, profile?: string) => void;
  ig?: RecordState;
  selected?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [paths, list] = useState<string[]>([]);
  const [name, choose] = useState("");
  const [error, warn] = useState("");
  const [pending, wait] = useState(false);
  const [pkg, load] = useState<RecordState>();
  const [profile, pick] = useState("");
  async function open() {
    warn("");
    load(ig);
    pick("");
    list([]);
    choose("");
    ref.current?.showModal();
    try {
      const result = await get("sources");
      const files: string[] = result.files.map((f: { path: string }) => f.path);
      list(files);
      choose(
        [selected, "person.json"].find((f) => f && files.includes(f)) ??
          files[0] ??
          "",
      );
      if (!files.length) warn("No available files. Run a source assessment first.");
    } catch {
      warn("Cannot read the source directory.");
    }
  }
  return (
    <>
      <button onClick={open} title="Auto-build">
        <WandSparkles />
        Auto-build
      </button>
      <dialog
        className="builder"
        ref={ref}
        onCancel={(e) => {
          if (pending) e.preventDefault();
        }}
      >
        <button
          aria-label="Close"
          disabled={pending}
          style={{ float: "right" }}
          onClick={() => ref.current?.close()}
        >
          <X />
        </button>
        <h2>Build from a directory</h2>
        <p>
          Replace this draft and run locally through validation. Keeps observed
          fields, leaves masking off and skips agent calls and delivery.
        </p>
        <label>
          Source file
          <select
            disabled={pending}
            value={name}
            onChange={(e) => choose(e.target.value)}
          >
            {paths.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
        <label>
          Optional R4 implementation guide
          <input
            type="file"
            accept=".tgz,.gz"
            disabled={pending}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              wait(true);
              warn("");
              pick("");
              load(undefined);
              try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const ig = await inspectIG(bytes);
                load({ ig, bytes, status: ig.name });
              } catch {
                warn("Could not load this package. Choose an R4 .tgz.");
              } finally {
                wait(false);
              }
            }}
          />
        </label>
        {pkg?.ig && (
          <>
            <button
              disabled={pending}
              onClick={() => {
                load(undefined);
                pick("");
              }}
            >
              {pkg.ig.name} · Remove
              <X />
            </button>
            <label>
              Validation profile
              <select
                disabled={pending}
                value={profile}
                onChange={(e) => pick(e.target.value)}
              >
                <option value="">Base R4</option>
                {pkg.ig.profiles.map((p) => (
                  <option key={p.url} value={p.url}>
                    {p.name} ({p.type})
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {error && <p className="bad">{error}</p>}
        <button
          className="primary"
          disabled={!name || pending}
          onClick={async () => {
            wait(true);
            warn("");
            try {
              const input = await get(
                "sources/file?path=" + encodeURIComponent(name),
              );
              build({ name, input, status: name }, pkg, profile);
              ref.current?.close();
            } catch {
              warn("Could not open this source. Check the latest assessment.");
            } finally {
              wait(false);
            }
          }}
        >
          <WandSparkles />
          Replace &amp; run
        </button>
      </dialog>
    </>
  );
}

export function Execution({
  rt,
  go,
}: {
  rt: Runtime;
  go: (id: string) => void;
}) {
  const session = rt.loop.session;
  const [open, toggle] = useState(false);
  const steps = session?.steps ?? [];
  const last = steps.at(-1);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    toggle(!!session);
  }, [!!session]);
  useEffect(() => {
    if (body.current) body.current.scrollLeft = body.current.scrollWidth;
  }, [steps.length, rt.events.length, open]);
  if (!session && !rt.events.length) return null;
  return (
    <div className="execution">
      <button onClick={() => toggle(!open)} aria-expanded={open}>
        <Activity />
        {session ? "Agent loop" : "Last run"} ·{" "}
        {session ? (last?.title ?? "Ready") : rt.events.length + " steps"}
        <ChevronDown />
      </button>
      {open && (
        <div ref={body} className="timeline">
          {session
            ? steps.length
              ? steps.map((s, i) => (
                  <div key={i}>
                    <button
                      className={
                        s.failed
                          ? "fault"
                          : session.running && s === last
                            ? "now"
                            : ""
                      }
                      disabled={session.running || !session.attempts[s.index]}
                      onClick={() => {
                        rt.loop.select(s.index);
                        go(session.job.id);
                      }}
                    >
                      <small>
                        {String(i + 1).padStart(2, "0")} ·{" "}
                        {s.agent ? "AGENT" : "LOCAL"}
                      </small>
                      {s.title}
                    </button>
                    {s !== last && <ArrowRight />}
                  </div>
                ))
              : "Open an MCP proposal in Analyze source to review each step."
            : rt.events.map((e, i) => (
                <div key={i}>
                  <button
                    className={e.failed ? "fault" : ""}
                    onClick={() => go(e.id)}
                  >
                    <small>
                      {e.label} · {e.ms} ms
                    </small>
                    {e.result}
                  </button>
                  {i < rt.events.length - 1 && <ArrowRight />}
                </div>
              ))}
        </div>
      )}
    </div>
  );
}
