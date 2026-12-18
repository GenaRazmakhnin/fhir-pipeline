export type Finding = {
  path: string;
  count: number;
  message: string;
  severity: string;
  profile?: string;
  hint?: string;
};
export type ValidationSnapshot = {
  node: string;
  output?: boolean;
  base: {
    checked: number;
    affected: number;
    errors: number;
    warnings: number;
    findings?: Finding[];
  };
  resources: {
    checked: number;
    failed: number;
    unmatched: number;
    conflicts: number;
  };
  errors: number;
  warnings: number;
  routes: { profile: string; assigned: number; failed: number }[];
  findings: Finding[];
};

export function validationBadge({
  base,
  resources: r,
  errors,
  warnings,
  output,
  routes,
}: ValidationSnapshot) {
  const total = base.errors + errors;
  const problem = total || r.failed || r.conflicts;
  const skipped = routes.length && !r.checked;
  return {
    detail:
      (output ? "Output" : "Input") +
      " · " +
      base.errors +
      " R4 · " +
      errors +
      " IG/routing",
    status: total
      ? total + (total === 1 ? " error" : " errors") + " · Details"
      : skipped
      ? "IG not checked"
      : r.unmatched
      ? r.unmatched + " unmatched"
      : warnings || base.warnings
      ? "Review warnings"
      : base.checked
      ? "Passed"
      : "Not checked",
    tone: problem
      ? "rejected"
      : warnings || base.warnings || !base.checked || skipped || r.unmatched
      ? "attention"
      : "finished",
  };
}

// Compare-completeness and other follow-up steps must not overwrite the validation outcome.
export function validationTone(
  after?: { errors: number },
  snapshot?: ValidationSnapshot
) {
  if (after?.errors) return "rejected";
  if (snapshot) return validationBadge(snapshot).tone;
  return after ? "finished" : "idle";
}
