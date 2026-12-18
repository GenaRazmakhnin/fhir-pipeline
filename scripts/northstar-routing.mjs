// Standalone synthetic observations for the IG demo. Keep the original hospital export intact.
import { mkdirSync, writeFileSync } from "node:fs";
const root = new URL("../examples/sources/northstar-routing/", import.meta.url);
mkdirSync(root, { recursive: true });
const kinds = [
  ["718-7", "g/dL", 13, "laboratory"],
  ["8867-4", "/min", 70, "vital-signs"],
  ["8310-5", "Cel", 37, "vital-signs"],
  ["29463-7", "kg", 72, "vital-signs"],
];
const rows = Array.from({ length: 42 }, (_, i) => {
  const [code, unit, value, category] = kinds[i % kinds.length];
  return JSON.stringify({
    resourceType: "Observation",
    id: "synthetic-" + i,
    status: "final",
    category:
      i === 0
        ? undefined
        : [
            {
              coding: [
                {
                  system:
                    "http://terminology.hl7.org/CodeSystem/observation-category",
                  code: category,
                },
              ],
            },
          ],
    code:
      i >= 40 ? undefined : { coding: [{ system: "http://loinc.org", code }] },
    subject: { reference: "Patient/synthetic-" + Math.floor(i / 4) },
    effectiveDateTime: "2026-11-03T12:00:00Z",
    valueQuantity: {
      value,
      unit,
      system: "http://unitsofmeasure.org",
      code: unit,
    },
  });
});
writeFileSync(new URL("observations.ndjson", root), rows.join("\n") + "\n");
