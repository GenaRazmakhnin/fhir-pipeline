import { readIG } from "./profiles";
import { demoPolicy } from "./profilePolicy";
import { inspectIG } from "./engine";
import demoURL from "./fixtures/hl7.fhir.us.core-6.1.0.tgz?url";
import { request } from "./inventory";
export async function profileDemo(valid: boolean) {
  const name = valid ? "observations-valid.json" : "observations.json";
  const [response, input] = await Promise.all([
    fetch(demoURL),
    request("sources/file?path=" + name),
  ]);
  if (!response.ok) throw Error("Package unavailable");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const pkg = await readIG(bytes);
  return {
    input: { input, name, status: name },
    contract: { policy: demoPolicy(pkg) },
    ig: {
      bytes,
      ig: await inspectIG(bytes),
      status: pkg.name + " " + pkg.version,
    },
    transform: { pass: true },
  };
}
