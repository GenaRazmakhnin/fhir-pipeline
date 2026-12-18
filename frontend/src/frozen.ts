import { resolveConditions } from "./conditions.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";
import { readIG } from "./profiles.ts";
import { inspectIG } from "./engine.ts";
import type { Pipeline } from "./blocks";
import type { RecordState } from "./runtime";
const text = z.string().max(8192);
const fields = z.array(text);
const checksum = z.string().regex(/^[a-f0-9]{64}$/);
const config = z.object({
  map: z.string().max(1048576).optional(),
  pass: z.boolean().optional(),
  profile: text.optional(),
  declare: z.boolean().optional(),
  connection: z
    .string()
    .regex(/^(default|aidbox|fhir-[a-f0-9]{32})$/)
    .optional(),
  archive: checksum.optional(),
  contract: z
    .object({
      rules: z.array(
        z.object({
          type: text,
          enabled: z.boolean(),
          known: fields,
          pass: fields,
          required: fields,
        }),
      ),
    })
    .optional(),
  mask: z
    .object({
      rules: z.record(text, z.enum(["remove", "token", "synthetic", "shift"])),
      linkIds: z.boolean(),
      shiftDays: z.number().int(),
    })
    .optional(),
  policy: z
    .object({
      packages: z.array(checksum),
      conditions: z
        .array(z.object({ name: text, expression: text }))
        .optional(),
      mode: z.enum(["first", "unique", "collect"]),
      strict: z.boolean(),
      rules: z.array(
        z.object({
          id: text,
          type: text,
          expression: text,
          condition: text.optional(),
          profile: text,
          group: z.enum(["common", "specific", "fallback"]),
          enabled: z.boolean(),
          label: text,
        }),
      ),
      derived: z.array(
        z.object({
          url: text,
          name: text,
          type: text,
          base: text,
          required: fields,
        }),
      ),
    })
    .optional(),
});
const schema = z.object({
  format: z.literal("fhir-pipeline/frozen-1"),
  topology: z.string().max(1048576),
  archives: z.record(checksum, z.string()),
  settings: z.record(text, config),
});
function topology(graph: Pipeline) {
  return JSON.stringify([
    graph.nodes
      .map((n) =>
        n.data.sourcePath
          ? [n.id, n.data.kind, n.data.sourcePath]
          : [n.id, n.data.kind],
      )
      .sort(),
    graph.edges.map((e) => [e.source, e.target, e.targetHandle ?? ""]).sort(),
  ]);
}
const digest = (data: Uint8Array) => bytesToHex(sha256(data));
export function serializeFrozen(
  graph: Pipeline,
  records: Record<string, RecordState>,
) {
  const archives: Record<string, string> = {};
  function pin(bytes: Uint8Array) {
    const key = digest(bytes);
    if (!archives[key]) {
      let raw = "";
      for (let i = 0; i < bytes.length; i += 16384)
        raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
      archives[key] = btoa(raw);
    }
    return key;
  }
  const settings = Object.fromEntries(
    graph.nodes.map(({ id }) => {
      const { map, pass, bytes, contract, mask, profile, policy, declare } =
        records[id] ?? {};
      return [
        id,
        {
          map,
          pass,
          contract,
          mask,
          profile,
          declare,
          connection: records[id]?.connection,
          archive: bytes && pin(bytes),
          policy: policy && {
            ...resolveConditions(policy),
            packages: policy.packages.map((p) => pin(p.bytes)),
          },
        },
      ];
    }),
  );
  const body = JSON.stringify(
    schema.parse({
      format: "fhir-pipeline/frozen-1",
      topology: topology(graph),
      archives,
      settings,
    }),
  );
  return JSON.stringify({
    sha256: digest(new TextEncoder().encode(body)),
    body,
  });
}
export async function readFrozen(graph: Pipeline, json: string) {
  const { body, sha256: expected } = JSON.parse(json);
  if (
    typeof body !== "string" ||
    digest(new TextEncoder().encode(body)) !== expected
  )
    throw Error("Invalid workflow checksum.");
  const snapshot = schema.parse(JSON.parse(body));
  if (snapshot.topology !== topology(graph))
    throw Error("Open the matching graph layout before loading this snapshot.");
  const packages = new Map<string, Awaited<ReturnType<typeof readIG>>>();
  for (const [hash, value] of Object.entries(snapshot.archives)) {
    const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    if (digest(bytes) !== hash) throw Error("Package checksum mismatch.");
    packages.set(hash, await readIG(bytes));
  }
  const settings: Record<string, RecordState> = {};
  for (const node of graph.nodes) {
    const { policy, archive, ...rest } = snapshot.settings[node.id];
    const bytes = archive ? packages.get(archive)?.bytes : undefined;
    if (archive && !bytes) throw Error("Missing IG archive.");
    settings[node.id] = {
      ...rest,
      bytes,
      ig: bytes ? await inspectIG(bytes) : undefined,
      policy:
        policy &&
        resolveConditions({
          ...policy,
          packages: policy.packages.map((hash) => {
            const pkg = packages.get(hash);
            if (!pkg) throw Error("Missing policy archive.");
            return pkg;
          }),
        }),
    };
  }
  return settings;
}
