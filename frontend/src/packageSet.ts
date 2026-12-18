import type { PackageInfo } from "./profileTypes.ts";
import { readIG } from "./profiles.ts";

const MiB = 1024 * 1024;
const core = "hl7.fhir.r4.core";
const coreVersion = "4.0.1";

function candidate(file: File) {
  const parts = (file.webkitRelativePath || file.name).split("/");
  return (
    /\.tgz$/i.test(file.name) &&
    parts.every((p) => p && !p.startsWith(".") && !/[\\\x00-\x1f]/.test(p)) &&
    file.size > 0 &&
    file.size <= 16 * MiB
  );
}

// Bound the decompression before passing an archive to the eager WASM reader.
// No files are unpacked to disk and paths never become URLs.
async function inspect(file: File, budget: { left: number }) {
  const reader = file
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  let expanded = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      expanded += value.byteLength;
      budget.left -= value.byteLength;
      if (expanded > 128 * MiB || budget.left < 0) {
        await reader.cancel();
        return;
      }
    }
    return await readIG(new Uint8Array(await file.arrayBuffer()));
  } catch {
    // A malformed, inaccessible, or non-R4 archive cannot satisfy a pin.
    return;
  } finally {
    reader.releaseLock();
  }
}

/** Resolve only the transitive dependency closure of the explicitly attached roots. */
export async function resolveDependencies(
  current: PackageInfo[],
  files: File[],
): Promise<{ packages: PackageInfo[]; missing: string[] }> {
  const packages = [...current];
  const installed = new Map(current.map((p) => [p.name, p.version]));
  installed.set(core, coreVersion);
  if (
    !current.some((p) =>
      Object.entries(p.dependencies).some(
        ([name, version]) => !installed.has(name),
      ),
    )
  ) {
    return { packages, missing: unresolved(packages, installed) };
  }
  if (files.length > 10000)
    throw Error("Choose a smaller folder with at most 10,000 files.");
  const archives = files.filter(candidate);
  if (
    archives.length > 128 ||
    archives.reduce((n, f) => n + f.size, 0) > 128 * MiB
  )
    throw Error("Select at most 128 IG archives totaling up to 128 MiB.");
  if (archives.length && typeof DecompressionStream === "undefined")
    throw Error("This browser cannot inspect compressed packages safely.");
  const budget = { left: 512 * MiB };
  // A name/version collision with different bytes needs explicit selection.
  const available = new Map<string, PackageInfo | null>();
  for (const file of archives) {
    const pkg = await inspect(file, budget);
    if (budget.left < 0)
      throw Error(
        "Choose a smaller folder. Expanded package data exceeded 512 MiB.",
      );
    if (
      !pkg ||
      typeof pkg.name !== "string" ||
      typeof pkg.version !== "string" ||
      !pkg.dependencies ||
      typeof pkg.dependencies !== "object" ||
      Array.isArray(pkg.dependencies) ||
      Object.values(pkg.dependencies).some((v) => typeof v !== "string")
    )
      continue;
    const key = JSON.stringify([pkg.name, pkg.version]);
    if (!available.has(key)) available.set(key, pkg);
    else if (available.get(key)?.hash !== pkg.hash) available.set(key, null);
  }
  // Append in dependency order, independent of the browser's directory order.
  // Existing pins win. Later incompatible requests remain explicitly missing.
  const canonicals = new Set(
    current.flatMap((p) => p.profiles.map((s) => s.url)),
  );
  for (const parent of packages) {
    for (const [name, version] of Object.entries(parent.dependencies)) {
      if (installed.has(name)) continue;
      const next = available.get(JSON.stringify([name, version]));
      if (!next || next.profiles.some((s) => canonicals.has(s.url))) continue;
      packages.push(next);
      installed.set(name, version);
      for (const s of next.profiles) canonicals.add(s.url);
    }
  }
  return { packages, missing: unresolved(packages, installed) };
}
function unresolved(packages: PackageInfo[], installed: Map<string, string>) {
  const missing = new Set<string>();
  for (const pkg of packages) {
    for (const [name, version] of Object.entries(pkg.dependencies)) {
      if (installed.get(name) !== version) missing.add(name + "@" + version);
    }
  }
  return [...missing].sort();
}
