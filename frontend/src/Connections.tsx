import { Link, useSearchParams } from "react-router";
import { StudioBar } from "./StudioBar";
import { useState, useEffect } from "react";
import { request } from "./inventory";
import { Server } from "lucide-react";
import "./mcpSetup.css";
import "./connections.css";
export type Connection = {
  id: string;
  name: string;
  url: string;
  auth?: string;
  writable: boolean;
  session?: boolean;
  locked?: boolean;
};
const secrets: Record<string, string[]> = {
  aidbox: ["CLIENT_ID", "CLIENT_SECRET"],
  bearer: ["TOKEN"],
  basic: ["USERNAME", "PASSWORD"],
  none: [],
};
const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
export const addServerURL = local
  ? "?settings&add"
  : "http://127.0.0.1:5173/?settings&add";
type Action =
  | { kind: "add" }
  | { kind: "remove" | "unlock"; target: Connection };
function Manage({
  action,
  update,
  close,
}: {
  action: Action;
  update: (list: Connection[]) => void;
  close: () => void;
}) {
  const [auth, mode] = useState("session"),
    [prefix, rename] = useState("AIDBOX"),
    [busy, wait] = useState(false),
    [message, show] = useState("");
  const inline =
    action.kind === "unlock" || (action.kind === "add" && auth === "session");
  const title =
    action.kind === "add"
      ? "Add FHIR server"
      : action.kind === "unlock"
      ? "Set credentials"
      : "Remove server";
  return (
    <section className="connections">
      <h2>
        {title}
        {action.kind !== "add" && " · " + action.target.name}
      </h2>
      {action.kind !== "add" && (
        <div className="fhir-endpoint">{action.target.url}</div>
      )}
      <form
        autoComplete="off"
        onSubmit={async (e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const basic = inline
            ? {
                username: fields.get("username"),
                password: fields.get("password"),
              }
            : undefined;
          const change =
            action.kind === "add"
              ? {
                  action: "add",
                  name: fields.get("name"),
                  url: fields.get("url"),
                  auth: inline ? "basic" : auth,
                  credential: inline || auth === "none" ? "" : prefix,
                  basic,
                  writable: fields.has("writable"),
                }
              : { action: action.kind, id: action.target.id, basic };
          wait(true);
          show("");
          try {
            const result = await fetch("/api/destination/configure", {
              method: "POST",
              redirect: "error",
              headers: {
                "Content-Type": "application/json",
                "X-Settings-Key": String(fields.get("key")).trim(),
              },
              body: JSON.stringify(change),
            });
            const data = await result.json();
            if (!result.ok) {
              show(data.error || "Cannot change connections");
              return;
            }
            update(data.connections);
          } catch {
            show("Cannot reach the API. Reload to verify connections.");
          } finally {
            wait(false);
          }
        }}
      >
        {action.kind === "remove" && (
          <p className="wide">
            Saved workflows using this connection will lose access to the
            server.
          </p>
        )}
        {action.kind === "add" && (
          <>
            <label>
              Connection name
              <input
                autoFocus
                name="name"
                required
                maxLength={80}
                placeholder="Aidbox staging"
              />
            </label>
            <label>
              FHIR base URL
              <input
                type="url"
                name="url"
                required
                maxLength={2048}
                placeholder="https://example.org/fhir"
              />
            </label>
            <label>
              Authentication
              <select value={auth} onChange={(e) => mode(e.target.value)}>
                <option value="session">Basic · username and password</option>
                <option value="basic">Basic · environment variables</option>
                <option value="aidbox">Aidbox · client credentials</option>
                <option value="bearer">Bearer token</option>
                <option value="none">None</option>
              </select>
            </label>
            {!inline && auth !== "none" && (
              <label>
                Credential prefix
                <input
                  required
                  value={prefix}
                  pattern="[A-Z0-9_]+"
                  maxLength={40}
                  onChange={(e) => rename(e.target.value.toUpperCase())}
                />
              </label>
            )}
            <div className="wide">
              Use HTTPS for remote servers. Localhost also accepts HTTP.
              {auth === "aidbox" &&
                " Aidbox uses /fhir and requests a token at /auth/token."}
              {!inline && auth !== "none" && (
                <>
                  {" "}
                  Set a unique prefix on the API host and restart the API after
                  changes.
                  {secrets[auth].map((suffix) => (
                    <code key={suffix}>
                      FHIR_AUTH_{prefix}_{suffix}
                    </code>
                  ))}
                </>
              )}
            </div>
          </>
        )}
        {inline && (
          <>
            <label>
              Username
              <input
                name="username"
                required
                pattern="[^:]+"
                autoComplete="off"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                name="password"
                required
                autoComplete="new-password"
              />
            </label>
            <div className="wide">
              Credentials stay in API memory. Re-enter them after each API
              restart.
            </div>
          </>
        )}
        {action.kind === "add" && (
          <label className="wide">
            <span>
              <input type="checkbox" name="writable" /> Allow confirmed resource
              creation from clients on this network
            </span>
          </label>
        )}
        <label className="wide">
          Operator key · .pipeline-studio/settings.key
          <input
            type="password"
            name="key"
            required
            autoComplete="new-password"
            pattern="[a-f0-9]{32}"
            placeholder="Paste the operator key"
          />
        </label>
        <div className="wide ms-row">
          <button className="primary" disabled={busy}>
            {title}
          </button>
          <button
            type="button"
            className="minor"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </button>
          <span role="alert">{message}</span>
        </div>
      </form>
    </section>
  );
}

function Target({
  target,
  manage,
}: {
  target: Connection;
  manage?: (action: Action) => void;
}) {
  const [status, show] = useState("");
  return (
    <section>
      <h2>
        <Server />
        {target.name}
      </h2>
      <div className="fhir-endpoint">{target.url}</div>
      <p>
        {target.auth === "aidbox"
          ? "Aidbox OAuth"
          : target.session
          ? target.locked
            ? "Basic · credentials needed"
            : "Basic · session"
          : target.auth ?? "Environment"}{" "}
        · {target.writable ? "Creation enabled" : "Validation only"}
      </p>
      <div className="ms-row">
        <button
          className="minor"
          disabled={target.locked || status === "Checking…"}
          onClick={async () => {
            show("Checking…");
            try {
              const response = await request("destination/check", {
                connection: target.id,
              });
              show(
                "FHIR " +
                  response.version +
                  " · " +
                  response.types +
                  " resource types"
              );
            } catch (e) {
              show(e instanceof Error ? e.message : "Unavailable");
            }
          }}
        >
          Test connection
        </button>
        {manage && target.session && (
          <button
            className="minor"
            onClick={() => manage({ kind: "unlock", target })}
          >
            {target.locked ? "Set credentials" : "Change credentials"}
          </button>
        )}
        {manage && target.id.startsWith("fhir-") && (
          <button
            className="minor"
            onClick={() => manage({ kind: "remove", target })}
          >
            Remove
          </button>
        )}
        <span role="status">{status}</span>
      </div>
    </section>
  );
}
export function Connections() {
  const [query, setQuery] = useSearchParams();
  const [editing, setEditing] = useState<Action>();
  const action: Action | undefined =
    local && query.has("add") ? { kind: "add" } : editing;
  function manage(next?: Action) {
    setEditing(next);
    if (query.has("add")) setQuery("settings", { replace: true });
  }
  const [storage, showStorage] = useState<{
    projects: number;
    reports: number;
    versions: number;
    broadcasts: number;
    custom: boolean;
  }>();
  const [list, update] = useState<Connection[]>(),
    [error, warn] = useState("");
  function save(next: Connection[]) {
    update(next);
    manage(undefined);
  }
  useEffect(() => {
    request("storage")
      .then(showStorage)
      .catch(() => showStorage(undefined));
    function refresh() {
      request("destination")
        .then((r) => {
          update(r.connections);
          warn("");
        })
        .catch(() => warn("Cannot reach API"));
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  return (
    <div className="ms">
      <StudioBar active="Settings" />
      <article>
        <div className="connection-heading">
          <h1>FHIR servers</h1>
          {!action &&
            (local ? (
              <Link className="primary" to={addServerURL}>
                + Add FHIR server
              </Link>
            ) : (
              <a
                className="primary"
                href={addServerURL}
                target="_blank"
                rel="noopener noreferrer"
              >
                + Add FHIR server ↗
              </a>
            ))}
        </div>
        <Link to="?mcp">MCP setup</Link>
        {action?.kind === "add" ? (
          <Manage
            action={action}
            update={save}
            close={() => manage(undefined)}
          />
        ) : (
          <p>
            Choose a saved connection in the FHIR Server block.{" "}
            {!local &&
              "Adding a server opens the local form on the computer running Pipeline Studio."}
          </p>
        )}
        {error ||
          (!list
            ? "Checking…"
            : list.length === 0
            ? "No server configured."
            : list.map((t) =>
                action && action.kind !== "add" && action.target.id === t.id ? (
                  <Manage
                    key={t.id}
                    action={action}
                    update={save}
                    close={() => manage(undefined)}
                  />
                ) : (
                  <Target
                    key={t.id}
                    target={t}
                    manage={local && !action ? manage : undefined}
                  />
                )
              ))}
        <details>
          <summary>Configure Aidbox through the environment</summary>
          <p>
            Set AIDBOX_FHIR_URL to the FHIR base ending in /fhir. Use
            AIDBOX_TOKEN or both AIDBOX_CLIENT_ID and AIDBOX_CLIENT_SECRET.
            Restart the API. This environment connection requires
            AIDBOX_ALLOW_WRITE=true for creation.
          </p>
        </details>
        <section>
          <h2>Server storage · SQLite</h2>
          <code>
            {storage?.custom ? "$PIPELINE_DATA_DIR/" : "Repository root / "}
            .pipeline-studio/studio.db
          </code>
          <p>
            {storage
              ? storage.projects +
                " projects · " +
                storage.reports +
                " assessments · " +
                storage.versions +
                " versions · " +
                storage.broadcasts +
                " MCP runs"
              : "Storage status unavailable"}
          </p>
          <p>
            Reports, workflow versions, packages and live traces stay on the API
            host. Source documents remain in the source folder. Keep names, FML
            and agent notes free of patient values.
          </p>
        </section>
      </article>
    </div>
  );
}
