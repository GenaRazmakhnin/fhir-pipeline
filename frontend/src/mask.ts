import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export type Action = "remove" | "token" | "synthetic" | "shift";
export type MaskConfig = {
  rules: Record<string, Action>;
  linkIds: boolean;
  shiftDays: number;
};
export type MaskReport = {
  changed: number;
  details: { field: string; action: Action; count: number }[];
  invalidDates: number;
};

export function preset(
  mode: "off" | "pseudonymize" | "minimize",
  fields: string[],
): MaskConfig {
  const rules: MaskConfig["rules"] = {};
  if (mode !== "off")
    for (const field of fields) {
      if (
        /(^|\.)(address|telecom|email|phone|photo|contact|note|display|signature|attachment|prefix|suffix)$/i.test(
          field,
        ) ||
        /^[^.]+\.text$/.test(field)
      )
        rules[field] = "remove";
      else if (
        /\.(name\.(family|given|text)|family|given|firstName|lastName|fullName|surname)$/i.test(
          field,
        ) ||
        (/\.name$/i.test(field) &&
          !fields.some((f) => f.startsWith(field + ".")))
      )
        rules[field] = mode === "minimize" ? "remove" : "synthetic";
      else if (
        /\.(birthDate|dob|deceasedDateTime|effectiveDateTime|issued|authoredOn|recordedDate|date|dateTime)$/i.test(
          field,
        )
      )
        rules[field] = mode === "minimize" ? "remove" : "shift";
      else if (/\.(uid|mrn|ssn|identifier\.value)$/i.test(field))
        rules[field] = mode === "minimize" ? "remove" : "token";
      if (mode === "minimize" && /\.(identifier|name)$/i.test(field))
        rules[field] = "remove";
    }
  return { rules, linkIds: mode !== "off", shiftDays: 28 };
}

// Keep the pseudonym key in memory only, never in serialized node settings.
const key = crypto.getRandomValues(new Uint8Array(32));
const encoder = new TextEncoder();
function token(value: string) {
  return bytesToHex(hmac(sha256, key, encoder.encode(value)).subarray(0, 16));
}

function linked(value: string) {
  if (value.startsWith("#")) return "#" + idToken(value.slice(1));
  if (/^urn:uuid:/i.test(value)) {
    return "urn:uuid:" + idToken(value.slice(9));
  }
  const match = value.match(/^(.*?\/)([^/?#]+)(\/_history\/[^/?#]+)?$/);
  return match
    ? match[1] + idToken(match[2]) + (match[3] ?? "")
    : idToken(value);
}
function idToken(value: string) {
  if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) {
    const hex = token(value.toLowerCase());
    return (
      hex.slice(0, 8) +
      "-" +
      hex.slice(8, 12) +
      "-4" +
      hex.slice(13, 16) +
      "-8" +
      hex.slice(17, 20) +
      "-" +
      hex.slice(20)
    );
  }
  return token(value);
}

function shift(value: string, days: number) {
  const parts = value.match(
    /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/,
  );
  if (!parts || !Number.isInteger(days) || Math.abs(days) > 3650 || !days)
    return;
  const date = new Date(parts[1] + "T00:00:00Z");
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== parts[1]
  )
    return;
  date.setUTCDate(date.getUTCDate() + days);
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return;
  return date.toISOString().slice(0, 10) + (parts[2] ?? "");
}

export function linkField(path: string) {
  return path === "id" || /(^|\.)(reference|fullUrl)$/.test(path);
}

export async function applyMask(input: unknown, config?: MaskConfig) {
  const report: MaskReport = { changed: 0, details: [], invalidDates: 0 };
  if (!config || (!config.linkIds && !Object.keys(config.rules).length))
    return { output: input, report };
  const policy = config;
  const details = new Map<string, MaskReport["details"][number]>();
  function note(field: string, action: Action) {
    report.changed++;
    const id = action + ":" + field;
    const item = details.get(id);
    if (item) item.count++;
    else if (details.size < 500) details.set(id, { field, action, count: 1 });
  }
  function visit(value: unknown, type: string, path: string): unknown {
    const field = type + "." + path;
    const link = policy.linkIds && linkField(path);
    const action = link ? "token" : policy.rules[field];
    if (action === "remove") {
      note(field, action);
      return undefined;
    }
    if (Array.isArray(value)) {
      const items = value
        .map((item) => visit(item, type, path))
        .filter((v) => v !== undefined);
      return items.length || !value.length ? items : undefined;
    }
    if (action && value != null) {
      if (action === "shift") {
        const shifted = shift(String(value), policy.shiftDays);
        if (!shifted) report.invalidDates++;
        note(field, shifted ? action : "remove");
        return shifted;
      }
      note(field, action);
      const source =
        typeof value === "object" ? JSON.stringify(value) : String(value);
      if (action === "synthetic") return "Demo-" + token(source).slice(0, 8);
      return link
        ? path === "id"
          ? idToken(source)
          : linked(source)
        : token(source);
    }
    if (!value || typeof value !== "object") return value;
    const resource = (value as Record<string, unknown>).resourceType;
    if (
      typeof resource === "string" &&
      /^[A-Z][a-zA-Z0-9]{0,63}$/.test(resource)
    ) {
      type = resource;
      path = "";
    }
    const entries = Object.entries(value);
    const kept = entries.flatMap(([name, child]) => {
      const item = visit(child, type, path ? path + "." + name : name);
      return item === undefined ? [] : [[name, item]];
    });
    return path && entries.length && !kept.length
      ? undefined
      : Object.fromEntries(kept);
  }
  const output = visit(input, "JSON", "");
  report.details = [...details.values()];
  return { output, report };
}
