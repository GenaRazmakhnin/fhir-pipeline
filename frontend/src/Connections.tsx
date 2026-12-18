import { useState, useEffect } from "react";
import { request } from "./inventory";
import { Layers, Server } from "lucide-react";
import "./mcpSetup.css";
export type Connection = { id: string; name: string; url: string };
function Target({ target }: { target: Connection }) {
  const [status, show] = useState("");
  return (
    <section>
      <h2>
        <Server />
        {target.name}
      </h2>
      <p>{target.url}</p>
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
                  " resource types"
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
  const [list, update] = useState<Connection[]>(),
    [error, warn] = useState("");
  useEffect(() => {
    request("destination")
      .then((r) => update(r.connections))
      .catch(() => warn("Cannot reach API"));
  }, []);
  return (
    <div className="ms">
      <header>
        <a className="brand" href="/">
          <span>
            <Layers size={21} />
          </span>
          Pipeline Studio
        </a>
        <a href="/">Projects</a>
      </header>
      <article>
        <small>SETTINGS</small>
        <h1>Connections</h1>
        <div className="ms-row">
          <a className="minor" href="?settings">
            FHIR servers
          </a>
          <a href="?mcp">MCP setup</a>
        </div>
        <p>
          Choose a connection in the FHIR Server block. Testing reads metadata
          without sending resources. Credentials stay on the API host.
        </p>
        {error ||
          (!list
            ? "Checking…"
            : list.length === 0
            ? "No server configured."
            : list.map((t) => <Target key={t.id} target={t} />))}
        <section>
          <h2>
            Aidbox ·{" "}
            {list?.some((t) => t.id === "aidbox")
              ? "configured"
              : "not configured"}
          </h2>
          <p>
            On the API host, set AIDBOX_FHIR_URL to the FHIR base ending in
            /fhir. Set AIDBOX_TOKEN or both AIDBOX_CLIENT_ID and
            AIDBOX_CLIENT_SECRET. Restart the API.
          </p>
          <p>
            Validation sends a resource to the selected server after
            confirmation. Aidbox writes are disabled unless the operator
            explicitly sets AIDBOX_ALLOW_WRITE=true.
          </p>
        </section>
      </article>
    </div>
  );
}
