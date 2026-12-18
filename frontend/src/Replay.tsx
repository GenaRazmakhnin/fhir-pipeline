import { useEffect, useState } from "react";
import { request } from "./inventory";
import type { Assessment } from "./assessment";
type Result = {
  valid: boolean;
  failed?: boolean;
  steps?: string[];
  checked?: number;
  errors?: number;
  violations?: number;
};
type Entry = {
  id: number;
  revision: number;
  snapshot: number;
  path: string;
  result: Result;
};
export function Replay({
  project,
  versions,
  snapshot,
  report,
}: {
  project: string;
  versions: { revision: number; frozen: boolean }[];
  snapshot?: number;
  report?: Assessment;
}) {
  const [file, pick] = useState(""),
    [revision, select] = useState(""),
    [busy, wait] = useState(false),
    [error, warn] = useState(""),
    [entries, update] = useState<Entry[]>([]);
  const route = "projects/" + project + "/executions";
  const frozen = versions.filter((v) => v.frozen);
  async function refresh() {
    update(await request(route));
  }
  useEffect(() => {
    refresh().catch(() => warn("Cannot load execution history."));
  }, [route]);
  useEffect(() => pick(""), [snapshot]);
  async function run() {
    wait(true);
    warn("");
    try {
      await request(route, {
        revision: Number(revision),
        snapshot,
        file: Number(file),
      });
      await refresh();
    } catch (e) {
      warn(e instanceof Error ? e.message : "Replay failed");
    } finally {
      wait(false);
    }
  }
  return (
    <section className="ps-box ps-replay">
      <h2>Server replay</h2>
      {frozen.length > 0 && report ? (
        <div className="ps-row">
          <select
            aria-label="Frozen version"
            value={revision}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Select version</option>
            {frozen.map((v) => (
              <option key={v.revision} value={v.revision}>
                Frozen v{v.revision}
              </option>
            ))}
          </select>
          <select
            aria-label="Snapshot file"
            value={file}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">File from snapshot #{snapshot}</option>
            {report.files.map(
              (f, i) =>
                !f.problem && (
                  <option key={i} value={i}>
                    {f.path}
                  </option>
                )
            )}
          </select>
          <button
            className="ps-action"
            disabled={busy || !revision || !file}
            onClick={run}
          >
            {busy ? "Running…" : "Run on server"}
          </button>
        </div>
      ) : (
        <p>Freeze a validated pipeline and save a version to replay it here.</p>
      )}
      <p>
        Rechecks the file hash, runs the saved mapping and validates the result.
        Only aggregate results are stored. No delivery.
      </p>
      {error && <p role="alert">{error}</p>}
      {entries.map((e) => (
        <div key={e.id} className="ps-item">
          <div>
            <b>
              v{e.revision} · Snapshot #{e.snapshot} · {e.path}
            </b>
            <small>{e.result.steps?.join(" → ")}</small>
          </div>
          <span>
            {e.result.failed
              ? "Execution failed"
              : e.result.valid
              ? "Passed · " + e.result.checked + " checked"
              : e.result.violations
              ? e.result.violations + " contract violations"
              : e.result.errors + " errors"}
          </span>
        </div>
      ))}
    </section>
  );
}
