import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Policy } from "./profileTypes.ts";

// Guard file-specific explanations against a changed source or decision table.
export function reviewKey(
  input: unknown,
  policy?: Pick<
    Policy,
    "rules" | "mode" | "strict" | "derived" | "conditions"
  > & {
    packages: { hash: string }[];
  },
) {
  const json = JSON.stringify(
    [
      input,
      policy && {
        packages: policy.packages.map((p) => p.hash),
        mode: policy.mode,
        strict: policy.strict,
        conditions: policy.conditions?.length ? policy.conditions : undefined,
        rules: policy.rules.map((r) => [
          r.id,
          r.type,
          r.enabled,
          r.group,
          r.expression,
          r.profile,
          ...(r.condition ? [r.condition] : []),
        ]),
        derived: policy.derived.map((d) => [d.url, d.base, d.type, d.required]),
      },
    ],
    (_k, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
  );
  return bytesToHex(sha256(new TextEncoder().encode(json)));
}
