// A field match is a navigation hint, never proof of rule execution.
// Ignore quoted strings and comments when locating statement boundaries,
// then take literal slices from the unmodified FML.
export function fmlExcerpt(map: string, targets: string[]) {
  const fields = new Set(
    targets.map((t) =>
      t
        .split(".")
        .at(-1)
        ?.replace(/\[\d*\]$/, "")
    )
  );
  const masked = map.replace(
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (s) => " ".repeat(s.length)
  );
  const matches: string[] = [];
  let start = 0;
  for (const boundary of masked.matchAll(/[{};]/g)) {
    const end = boundary.index;
    const body = masked.slice(start, end);
    const arrow = body.indexOf("->");
    if (arrow >= 0 && boundary[0] === ";") {
      const destinations = body
        .slice(arrow + 2)
        .matchAll(/(?:^|,)\s*\w+\.([\w.]+)/g);
      if ([...destinations].some((m) => fields.has(m[1].split(".").at(-1))))
        matches.push(map.slice(start + body.search(/\S/), end + 1));
    }
    start = end + 1;
  }
  return matches.length ? matches.join("\n") : map;
}
