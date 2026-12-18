export type ProfileInfo = {
  url: string;
  name: string;
  type: string;
  version?: string;
  base?: string;
  required: string[];
};
export type PackageInfo = {
  name: string;
  version: string;
  hash: string;
  profiles: ProfileInfo[];
  dependencies: Record<string, string>;
  bytes: Uint8Array;
};
export type NamedCondition = { name: string; expression: string };
export type Decision = {
  condition?: string;
  id: string;
  type: string;
  expression: string;
  profile: string;
  group: "common" | "specific" | "fallback";
  enabled: boolean;
  label: string;
};
export type Derived = {
  url: string;
  name: string;
  type: string;
  base: string;
  required: string[];
};
export type Policy = {
  conditions?: NamedCondition[];
  packages: PackageInfo[];
  rules: Decision[];
  derived: Derived[];
  mode: "unique" | "first" | "collect";
  strict: boolean;
};
export type RouteStat = Decision & {
  matched: number;
  assigned: number;
  failed: number;
};
export type ProfileIssue = {
  severity: "error" | "warning";
  type: string;
  path: string;
  code: string;
  message: string;
  hint: string;
  count: number;
  profiles: string[];
  rules: string[];
};
export type RoutingCount = {
  type: string;
  total: number;
  matched: number;
  overlap: number;
  unmatched: number;
  overlapRules: string[];
};
export type ValidationBlock = {
  title: string;
  kind: "base" | "guide" | "routing";
  resources: { type: string; checked: number; failed: number }[];
  checked: number;
  failed: number;
  issues: ProfileIssue[];
};
export type ProfileResult = {
  blocks?: ValidationBlock[];
  routing?: RoutingCount[];
  valid: boolean;
  checked: number;
  baseFailed: number;
  profileFailed: number;
  assignments: number;
  conflicts: number;
  unmatched: number;
  routes: RouteStat[];
  issues: ProfileIssue[];
  warnings: string[];
  packages: string[];
  mode: Policy["mode"];
  strict: boolean;
};
