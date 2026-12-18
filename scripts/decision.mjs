import { z } from "zod";
export const decision = z.object({
  source: z.string().max(512),
  target: z.string().min(1).max(512),
  action: z.enum(["change", "keep", "needs_input"]),
  reason: z.string().min(1).max(1200),
  needed: z.string().max(1200).default(""),
});
