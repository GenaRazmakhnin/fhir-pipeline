import { Link } from "react-router";
import { StudioBar } from "./StudioBar";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  Copy,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Monitor,
} from "lucide-react";
import "./mcpSetup.css";
function Snippet({ text }: { text: string }) {
  const [label, set] = useState("Copy");
  async function copy() {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement("textarea");
        area.value = text;
        document.body.append(area);
        area.select();
        try {
          if (!document.execCommand("copy")) throw Error();
        } finally {
          area.remove();
        }
      }
      set("Copied");
    } catch {
      set("Select text to copy");
    }
  }
  return (
    <div className="ms-snippet">
      <pre>{text}</pre>
      <button onClick={copy}>
        <Copy />
        {label}
      </button>
    </div>
  );
}
export function McpSetup() {
  const [state, set] = useState("Checking"),
    [demo, choose] = useState(false);
  const url = location.origin + "/?profiles&live";
  const config =
    '[mcp_servers.fhir_pipeline]\ncommand = "npm"\nargs = ["run", "--silent", "mcp"]';
  async function check() {
    set("Checking");
    try {
      const r = await fetch("/api/health", {
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      });
      set(r.ok && (await r.text()).trim() === "ok" ? "Online" : "Unavailable");
    } catch {
      set("Unavailable");
    }
  }
  useEffect(() => {
    void check();
  }, []);
  return (
    <div className="ms">
      <StudioBar active="Settings" />
      <article>
        <div className="ms-row">
          <div>
            <small>SETTINGS / INTEGRATIONS</small>
            <h1>Live MCP</h1>
            <Link to="?settings">FHIR connections</Link>
          </div>
          <button className="minor" onClick={check}>
            <RefreshCw /> Pipeline API · {state}
          </button>
        </div>
        <section>
          <h2>Built-in MCP · Projects &amp; Live</h2>
          <p>
            Start the API on the host. The same binary connects a local client
            to the running server on macOS and Linux. Run from the repository
            root or set an absolute path.
          </p>
          <Snippet
            text={
              '[mcp_servers.fhir_studio]\ncommand = "./backend/target/debug/fhir-pipeline-api"\nargs = ["mcp"]'
            }
          />
          <p>
            Preview a file with <b>run_live_mapping</b>. Open Live on the
            viewing computer to follow the steps, FML and field explanations. No
            pairing needed. Analysis and validation use the local Node 24 and
            WASM runtime.
          </p>
          <details>
            <summary>Optional HTTP transport</summary>
            <p>
              Set PIPELINE_MCP_TOKEN on the host before starting the API. Use a
              random secret of at least 32 printable ASCII characters without
              spaces. Connect a local client to http://127.0.0.1:3000/mcp with a
              Bearer token. HTTP MCP is disabled by default.
            </p>
          </details>
        </section>
        <section>
          <h2>Analyze a folder without pairing</h2>
          <p>
            Start the MCP client on the API host. Ask it to create a project for
            a folder under FHIR_SOURCE_DIR, run an assessment and report the
            main findings. Open Projects on any connected screen to follow
            progress.
          </p>
          <code>create_project → run_assessment → get_findings</code>
          <p>
            Use compare_snapshots to review changes, or list_versions and
            run_frozen for a saved pipeline.
          </p>
        </section>
        <details>
          <summary>Optional extension · Pair a decision table</summary>
          <p>
            Connect an external client to one open decision table. The API check
            only tests the backend. Pairing status appears in the selected tab.
          </p>
          <section>
            <h2>
              <Terminal /> 1. Choose a client on the laptop
            </h2>
            <div className="ms-row">
              {["Codex", "Guided demo"].map((name, i) => (
                <button
                  key={name}
                  aria-pressed={demo === !!i}
                  onClick={() => choose(!!i)}
                >
                  {name}
                </button>
              ))}
            </div>
            <p>
              {demo
                ? "Run this from the project root with Node 24. Keep the terminal open. The script prints a one-time code and compares four policies after pairing."
                : "Open the repository as a trusted Codex project. The repository includes this extension for the decision editor. Run open_live in that MCP session to get a one-time code."}
            </p>
            <Snippet
              key={String(demo)}
              text={demo ? "node scripts/live-demo.mjs" : config}
            />
          </section>
          <section>
            <h2>
              <Monitor /> 2. Pair the presenting browser
            </h2>
            <p>
              Open this link on the screen you want to present. Paste the code
              in Live MCP and click Connect within five minutes. The code works
              once.
            </p>
            <Snippet text={url} />
            {["localhost", "127.0.0.1", "[::1]"].includes(
              location.hostname
            ) && (
              <p>
                For another computer, replace localhost with the laptop’s
                reachable LAN address.
              </p>
            )}
            <a
              className="primary"
              href="?profiles&live"
              target="_blank"
              rel="noopener"
            >
              Open Observation demo <ArrowRight size={16} />
            </a>
          </section>
          <section>
            <h2>
              <ShieldCheck /> 3. Review access
            </h2>
            <p>
              <b>inspect_live</b> returns the draft revision and aggregate
              validation counts. <b>preview_live</b> tests Unique, First or
              Collect against the current draft. Choose Use preview to accept a
              change locally.
            </p>
            <p>
              Closing the editor or choosing Disconnect revokes access. Pairing
              lasts up to one hour. Other server tools can access the configured
              source directory independently. Use synthetic data on a trusted
              LAN over HTTP.
            </p>
          </section>
        </details>
      </article>
    </div>
  );
}
