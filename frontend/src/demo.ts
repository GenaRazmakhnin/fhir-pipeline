import { propose } from "./engine";
import type { Job } from "./iterations";

export const repairGoal =
  "Fix the validation error by changing only the incorrect source binding. Preserve every other line exactly, including identifier conversion and formatting.";

export function demoJob(scenario: string | null): Job | undefined {
  if (scenario !== "repair" && scenario !== "input") return;
  const passthrough = scenario === "input";
  const input = passthrough
    ? {
        resourceType: "Patient",
        id: "synthetic",
        birthDate: "2022-02-31",
        name: [{ family: "Example", given: ["Demo"] }],
      }
    : {
        person: {
          uid: "demo-1",
          family: "Example",
          given: "Demo",
          gender: "unknown",
          dob: "1984-06-15",
        },
      };
  return {
    demo: scenario,
    id: "transform",
    source: "input",
    validation: "validate",
    input,
    passthrough,
    code: passthrough
      ? ""
      : propose(input).replace(
          "p.dob as d -> tgt.birthDate",
          "p.family as d -> tgt.birthDate",
        ),
  };
}
