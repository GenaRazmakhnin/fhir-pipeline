import { useEffect, useState } from "react";
import { Link } from "./navigation";
import { ExternalLink, Play, Snowflake, Upload } from "lucide-react";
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
  execution: number | null;
  single: boolean;
  sandbox: boolean;
  sentExecution: number | null;
  resourcePath: string | null;
};

export function FrozenRepair({ frame }: { frame: Frame }) {
  const [status, setStatus] = useState<Status>();
  const [confirming, confirmSend] = useState(false);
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
    confirmSend(false);
    const revision = status.revision;
    wait(revision ? "Running on server…" : "Validating all branches…");
    warn("");
    const input = { snapshot: status.snapshot, file: status.file };
    try {
      if (revision) {
        await request(root + "/executions", {
          ...input,
          revision,
        });
        setStatus(await request(endpoint));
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
  async function send() {
    if (!status?.execution || busy || !confirming || status.sentExecution)
      return;
    wait("Sending to OctoFHIR…");
    warn("");
    confirmSend(false);
    try {
      const receipt = await request(
        root + "/broadcasts/" + frame.id + "/octofhir",
        { execution: status.execution, confirm: true }
      );
      setStatus({ ...status, ...receipt });
    } catch (e) {
      warn(e instanceof Error ? e.message : "Check delivery in OctoFHIR.");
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
      {!busy && last && (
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
      {status?.sentExecution ? (
        status.resourcePath ? (
          <a
            className="octo-link"
            target="_blank"
            rel="noopener noreferrer"
            href={
              "http://" +
              window.location.hostname +
              ":18888" +
              status.resourcePath
            }
          >
            Open in OctoFHIR <ExternalLink size={13} />
            <small>Created from run #{status.sentExecution}</small>
          </a>
        ) : (
          <p role="status">
            Delivery pending or unconfirmed. Check OctoFHIR before sending
            again.
          </p>
        )
      ) : !busy && last?.valid && status?.execution ? (
        !status.sandbox ? (
          <small>OctoFHIR sandbox is not configured.</small>
        ) : !status.single ? (
          <small>Requires a new run with one standalone resource.</small>
        ) : confirming ? (
          <>
            <p>
              Create one corrected resource in the OctoFHIR sandbox from run #
              {status.execution}? Existing records stay unchanged.
            </p>
            <button className="primary octo-send" onClick={send}>
              Confirm create
            </button>
            <button onClick={() => confirmSend(false)}>Cancel</button>
          </>
        ) : (
          <button
            className="primary octo-send"
            onClick={() => confirmSend(true)}
          >
            <Upload size={15} />
            Send to OctoFHIR
          </button>
        )
      ) : null}
      <small>
        Runs never send data automatically. Source files stay unchanged.
      </small>
    </section>
  );
}
