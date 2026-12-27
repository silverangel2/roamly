// Yishui 2026-12-24: an engine job (generation_version=zero-engine-v1)
// waiting on a pack was claimed by a wake whose runtime lacked
// ROAMLY_ZERO_ENGINE_ENABLED, fell to the incumbent AI driver, and died
// permanently on OPENAI_API_KEY_MISSING (no key in prod; Yichun
// 2026-11-18 same). The flag must gate job CREATION only — a job born
// as an engine job is driven by the engine on every wake, in every
// runtime. Rollback = stop creating engine jobs; in-flight engine
// jobs finish on the engine, never on a driver that cannot run.
import { readFileSync } from "node:fs";

const workerPath = process.env.ROAMLY_WORKER_PATH || "lib/roamly/generationWorker.ts";
const src = readFileSync(workerPath, "utf8");
let failures = 0;
function check(name, ok) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) failures += 1;
}

check(
  "§A engine routing is version-only (no flag re-check per wake)",
  /const engineJob =\s*params\.job\.generation_version === ZERO_ENGINE_GENERATION_VERSION;/.test(src)
);
check(
  "§B worker does not call zeroEngineEnabledForJob for routing",
  !/zeroEngineEnabledForJob\(\{\s*generationVersion:/.test(src)
);
check(
  "§C ZERO_ENGINE_GENERATION_VERSION imported from engine/generate",
  /ZERO_ENGINE_GENERATION_VERSION[\s\S]{0,200}from "@\/lib\/roamly\/engine\/generate"/.test(src)
);
check(
  "§D incumbent driver still serves non-engine jobs",
  /advanceStagedItineraryGeneration\(\{/.test(src)
);
check(
  "§E engine-unavailable still fails without incumbent fallback",
  /engineJob && !engineDeps[\s\S]{0,200}ZERO_ENGINE_UNAVAILABLE/.test(src)
);

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("all engine-job routing checks passed");
