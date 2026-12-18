import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Play, Snowflake } from "lucide-react";
import type { Frame } from "./Broadcast";
import { request } from "./inventory";

type Execution = {
  valid: boolean;
  checked?: number;
  errors?: number;
  warnings?: number;
  violations?: number;
  steps?: string[];
};
type Status = {
  head: number;
  revision: number | null;
  snapshot: number;
  file: number;
  last: Execution | null;
};

export function FrozenRepair({ frame }: { frame: Frame }) {
  const [status, setStatus] = useState<Status>();
  const [busy, wait] = useState("");
  const [error, warn] = useState("");
  const [retry, refresh] = useState(0);
  const root = "projects/" + frame.project;
  const endpoint = root + "/broadcasts/" + frame.id + "/freeze";
  useEffect(() => {
    let active = true;
    request(endpoint)
      .then((data) => {
        if (active) setStatus(data);
      })
      .catch(() => {
        if (active) warn("Cannot load freeze status.");
      });
    return () => {
      active = false;
    };
  }, [endpoint, retry]);
  async function perform() {
    if (!status || busy) return;
    const revision = status.revision;
    wait(revision ? "Running on server…" : "Validating all branches…");
    warn("");
    const input = { snapshot: status.snapshot, file: status.file };
    try {
      if (revision) {
        const last = await request(root + "/executions", {
          ...input,
          revision,
        });
        setStatus({ ...status, last });
      } else {
        const saved = await request(endpoint, {
          ...input,
          revision: frame.revision,
        });
        setStatus({
          ...status,
          revision: saved.revision,
          head: saved.revision,
          last: null,
        });
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : "Operation failed.");
      refresh((n) => n + 1);
    } finally {
      wait("");
    }
  }
  const revision = status?.revision;
  const stale = status && !revision && status.head !== frame.revision;
  const last = status?.last;
  return (
    <section className="repair-freeze">
      <strong>{revision ? "Frozen v" + revision : "Accept this FML"}</strong>
      <p>
        {frame.path} · Snapshot #{frame.snapshot}
      </p>
      {!revision && (
        <>
          <details>
            <summary>Review full mapping</summary>
            <pre>{frame.draft?.map}</pre>
          </details>
          <p>
            Update the matching branch in v{frame.revision} and save the whole
            pipeline as a new frozen version. Other files on this branch will
            use the same FML.
          </p>
        </>
      )}
      {stale ? (
        <p role="alert">
          A newer version exists. Preview v{status.head} before freezing.
        </p>
      ) : (
        <button
          className="primary"
          disabled={!status || !!busy}
          onClick={perform}
        >
          {revision ? <Play size={15} /> : <Snowflake size={15} />}
          {busy || (revision ? "Run without agent" : "Accept FML & freeze")}
        </button>
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          {!status && (
            <button
              onClick={() => {
                warn("");
                refresh((n) => n + 1);
              }}
            >
              Retry
            </button>
          )}
        </p>
      )}
      {revision && (
        <Link
          to={
            "?project=" +
            frame.project +
            "&run=" +
            frame.snapshot +
            "&editor&version=" +
            revision +
            "&file=" +
            status.file
          }
        >
          Open frozen graph →
        </Link>
      )}
      {!busy && !error && last && (
        <aside role="status">
          <b>{last.valid ? "Passed" : "Stopped"} · Agent off</b>
          <p>
            {last.checked != null
              ? last.checked +
                " checked · " +
                last.errors +
                " errors · " +
                last.warnings +
                " warnings"
              : last.violations
              ? last.violations + " contract violations"
              : "Review source and workflow."}
          </p>
          {last.steps && <small>{last.steps.join(" → ")}</small>}
        </aside>
      )}
      <small>No delivery. Source files stay unchanged.</small>
    </section>
  );
}
