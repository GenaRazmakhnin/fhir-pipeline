import type { Derived } from "./profileTypes.ts";

/** R4 differential only. The parent and its constraints remain in the IG. */
export function derivedDefinition(d: Derived) {
  const paths = new Set(
    d.required.map((path) =>
      path.startsWith(d.type + ".") ? path : d.type + "." + path,
    ),
  );
  return {
    resourceType: "StructureDefinition",
    url: d.url,
    name: /^[A-Z][A-Za-z0-9_]{0,254}$/.test(d.name)
      ? d.name
      : "Derived" + d.type,
    title: d.name,
    status: "draft",
    abstract: false,
    kind: "resource",
    type: d.type,
    derivation: "constraint",
    baseDefinition: d.base,
    differential: {
      element: [
        { id: d.type, path: d.type },
        ...Array.from(paths, (path) => ({ id: path, path, min: 1 })),
      ],
    },
  };
}
