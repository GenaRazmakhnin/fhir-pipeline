import { z } from "zod";

async function relay(route, body) {
  const res = await fetch("http://127.0.0.1:3000/api/live/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(24000),
    redirect: "error",
  });
  if (res.status === 401) return { error: "disconnected" };
  if (!res.ok) throw Error("Relay unavailable");
  return res.json();
}

// Keep the agent capability private to this stdio connection.
export function liveTools(tool) {
  let agent;
  const request = (preview) =>
    agent ? relay("command", { agent, preview }) : { error: "open_live_first" };
  tool(
    "open_live",
    "Create a one-use code (5 minutes) for the trusted Pipeline browser tab. Pair in the UI, then use inspect_live on this same MCP connection.",
    {},
    async () => {
      const session = await relay("open", {});
      agent = session.agent;
      return { code: session.code };
    },
    false,
  );
  tool(
    "inspect_live",
    "Read the paired browser tab's current decision preview revision and aggregate validation counts only.",
    {},
    () => request(),
  );
  tool(
    "preview_live",
    "Preview profile selection in the paired browser at the revision returned by inspect_live. No contract writes or delivery. For the Observation demo reverse=true places blood pressure first.",
    {
      rev: z.number().int().nonnegative(),
      mode: z.enum(["unique", "first", "collect"]),
      reverse: z.boolean(),
    },
    (args) => request(args),
    false,
  );
}
