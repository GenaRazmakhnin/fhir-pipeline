import { Link } from "react-router";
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
};
const secrets: Record<string, string[]> = {
  aidbox: ["CLIENT_ID", "CLIENT_SECRET"],
  bearer: ["TOKEN"],
  basic: ["USERNAME", "PASSWORD"],
  none: [],
};
function Manage({
  list,
  update,
}: {
  list: Connection[];
  update: (list: Connection[]) => void;
}) {
  const [remove, select] = useState(""),
    [auth, mode] = useState("aidbox"),
    [prefix, rename] = useState("AIDBOX"),
    [busy, wait] = useState(false),
    [message, show] = useState("");
  const custom = list.filter((c) => c.id.startsWith("fhir-"));
  if (!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname))
    return (
      <p>
        Manage connections on the API host at{" "}
        <code>http://127.0.0.1:5173/?settings</code>.
      </p>
    );
  return (
    <section className="connections">
      <details>
        <summary>Manage FHIR servers</summary>
        <form
          autoComplete="off"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const fields = new FormData(form);
            const change = remove
              ? { action: "remove", id: remove }
              : {
                  action: "add",
                  name: fields.get("name"),
                  url: fields.get("url"),
                  auth,
                  credential: auth === "none" ? "" : prefix,
                  writable: fields.has("writable"),
                };
            if (
              remove &&
              !confirm(
                "Remove this connection? Saved pipelines referencing it will no longer be able to send data.",
              )
            )
              return;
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
              form.reset();
              select("");
              mode("aidbox");
              rename("AIDBOX");
              show(
                remove
                  ? "Connection removed"
                  : "Connection saved. Test it below.",
              );
            } catch {
              show("Cannot reach the API. Reload to verify connections.");
            } finally {
              wait(false);
            }
          }}
        >
          {custom.length > 0 && (
            <label className="wide">
              Action
              <select
                value={remove}
                onChange={(e) => {
                  select(e.target.value);
                  show("");
                }}
              >
                <option value="">Add another server</option>
                {custom.map((c) => (
                  <option key={c.id} value={c.id}>
                    Remove {c.name} · {c.url}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!remove && (
            <>
              <label>
                Connection name
                <input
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
                  <option value="aidbox">Aidbox · Client credentials</option>
                  <option value="bearer">Bearer token</option>
                  <option value="basic">Basic authentication</option>
                  <option value="none">None</option>
                </select>
              </label>
              {auth !== "none" && (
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
                Use HTTPS for remote servers. HTTP is allowed on localhost.
                {auth === "aidbox" &&
                  " Aidbox uses /fhir and requests a token at /auth/token."}
                {auth !== "none" && (
                  <>
                    {" "}
                    Set these variables on the API host and restart the API if
                    they change. Use a unique prefix per server.
                    {secrets[auth].map((suffix) => (
                      <code key={suffix}>
                        FHIR_AUTH_{prefix}_{suffix}
                      </code>
                    ))}
                  </>
                )}
              </div>
              <label className="wide">
                <span>
                  <input type="checkbox" name="writable" /> Allow confirmed
                  resource creation from clients on this network
                </span>
              </label>
            </>
          )}
          <label className="wide">
            Operator key from .pipeline-studio/settings.key on the API host
            <input
              name="key"
              type="password"
              required
              autoComplete="new-password"
              pattern="[a-f0-9]{32}"
            />
          </label>
          <div className="wide ms-row">
            <button className="primary" disabled={busy}>
              {remove ? "Remove server" : "Add server"}
            </button>
            <span role="status">{message}</span>
          </div>
        </form>
      </details>
    </section>
  );
}

function Target({ target }: { target: Connection }) {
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
          : (target.auth ?? "Environment")}{" "}
        · {target.writable ? "Creation enabled" : "Validation only"}
      </p>
      <div className="ms-row">
        <button
          className="minor"
          disabled={status === "Checking…"}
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
                  " resource types",
              );
            } catch (e) {
              show(e instanceof Error ? e.message : "Unavailable");
            }
          }}
        >
          Test connection
        </button>
        <span role="status">{status}</span>
      </div>
    </section>
  );
}
export function Connections() {
  const [storage, showStorage] = useState<{
    projects: number;
    reports: number;
    versions: number;
    broadcasts: number;
    custom: boolean;
  }>();
  const [list, update] = useState<Connection[]>(),
    [error, warn] = useState("");
  useEffect(() => {
    request("storage")
      .then(showStorage)
      .catch(() => showStorage(undefined));
    request("destination")
      .then((r) => update(r.connections))
      .catch(() => warn("Cannot reach API"));
  }, []);
  return (
    <div className="ms">
      <StudioBar active="Settings" />
      <article>
        <small>SETTINGS</small>
        <h1>Connections</h1>
        <div className="ms-row">
          <Link className="minor" to="?settings">
            FHIR servers
          </Link>
          <Link to="?mcp">MCP setup</Link>
        </div>
        <p>
          Choose a connection in the FHIR Server block. Testing reads metadata
          without sending resources. Credentials stay on the API host.
        </p>
        {list && <Manage list={list} update={update} />}
        {error ||
          (!list
            ? "Checking…"
            : list.length === 0
              ? "No server configured."
              : list.map((t) => <Target key={t.id} target={t} />))}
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
