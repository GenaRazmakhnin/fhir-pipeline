import type { Policy, Decision } from "./profileTypes.ts";

type Library = Pick<Policy, "conditions">;
const namePattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
function indexConditions(policy?: Library) {
  const index = new Map<string, string>();
  for (const { name, expression } of policy?.conditions ?? []) {
    if (!namePattern.test(name))
      throw Error("Invalid FHIRPath condition name.");
    if (index.has(name)) throw Error("Duplicate FHIRPath condition: " + name);
    if (!expression.trim()) throw Error("Empty FHIRPath condition: " + name);
    index.set(name, expression.trim());
  }
  return (name: string) => {
    const expression = index.get(name);
    if (!expression) throw Error("Unknown FHIRPath condition: " + name);
    return expression;
  };
}

export function conditionExpression(rule: Decision, policy: Library) {
  return rule.condition === undefined
    ? rule.expression
    : indexConditions(policy)(rule.condition);
}

// Always use the library as the source of truth. Keep the materialized
// expression for reports and older consumers that only support inline rules.
export function resolveConditions(policy: Policy): Policy {
  const lookup = indexConditions(policy);
  return {
    ...policy,
    rules: policy.rules.map((r) =>
      r.condition === undefined ? r : { ...r, expression: lookup(r.condition) }
    ),
  };
}

// Macros only exist in the draft. Never substitute inside a quoted literal,
// delimited identifier or comment. Parentheses preserve boolean precedence.
const tokens =
  /'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|@condition\b(?:\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\))?/g;

// A stored predicate must not introduce another FML statement when inlined.
// The engine still performs type and syntax checks on the expanded map.
function guard(name: string, expression: string) {
  const code = expression.replace(tokens, (part) =>
    part.startsWith("'") || part.startsWith("`") ? " " : part
  );
  const invalid = () => Error("Expected one FHIRPath expression in " + name);
  if (/[;'"\`]|->|\/\/|\/\*|@condition\b/.test(code)) throw invalid();
  let depth = 0;
  for (const c of code) {
    if (c === "(") depth++;
    if (c === ")" && --depth < 0) throw invalid();
  }
  if (depth !== 0) throw invalid();
  return "(" + expression + ")";
}

export type Substitution = { start: number; end: number; length: number };
export function sourcePosition(
  changes: Substitution[],
  pos: number,
  right = false
) {
  let diff = 0;
  for (const c of changes) {
    if (pos < c.start + diff) break;
    if (pos < c.start + diff + c.length) return right ? c.end : c.start;
    diff += c.length - (c.end - c.start);
  }
  return pos - diff;
}
export function expandFml(
  fml: string,
  policy?: Library,
  changes?: Substitution[]
): string {
  if (!fml.includes("@condition")) return fml;
  const lookup = indexConditions(policy);
  return fml.replace(
    tokens,
    (token, name: string | undefined, offset: number) => {
      if (!token.startsWith("@condition")) return token;
      if (!name) throw Error("Use @condition(Name) in FML.");
      const text = guard(name, lookup(name));
      changes?.push({
        start: offset,
        end: offset + token.length,
        length: text.length,
      });
      return text;
    }
  );
}
