// Pack-gate checks (2026-12-20, pack-quality layer).
//
// The defect: a collection lane can return almost nothing and the
// build still publishes it "ready" — Wuwei 2026-12-20 published a
// 1-candidate pack (Overture fallback, 1 record) and generation
// built a 4-day near-empty trip on it. Same class already serving:
// Shaoguan 1, Xinxiang 1, Yongzhou 2, Yulin 10 (2 sights). The
// extract lane has a thin bar (THIN_PACK_SIGHTS); the live lane and
// runBuildJob's publish path have none, and a thin rebuild
// supersedes a good ready pack.
//
// The fix (one mechanism, builder.ts): a publish floor —
// PACK_GATE_MIN_SIGHTS sights and PACK_GATE_MIN_TOTAL candidates —
// checked in runBuildJob before publishVersion, so every lane is
// gated at the single publish seam. Below floor: the version fails
// with the reason recorded, nothing publishes, an existing ready
// pack keeps serving (I4 untouched). readServingPack treats a
// below-floor ready pack as stale (refresh enqueued) while still
// serving it. Sparse-but-real destinations (Fredericton 6 sights /
// 10 total, Lunenburg 7/16) stay above the floor and publish.
//
// PROOF STANDARD: FAIL on unfixed code, PASS on fixed.
// - §A 1-candidate build publishes ready on unfixed code.
// - §B thin rebuild supersedes the good pack on unfixed code.
// - §D below-floor ready pack enqueues no refresh on unfixed code.
// - §C/§E publish-above-floor guards pass either way.
//
// Fixture rows only; no network, no production data, no secrets.
// Run: node --experimental-strip-types --import ./scripts/roamly-phase5-test-register.mjs scripts/roamly-pack-gate-checks.mjs
import assert from "node:assert/strict";

import { InMemoryPackStore } from "@/lib/roamly/engine/packs/store.ts";
import { readServingPack, runBuildJob } from "@/lib/roamly/engine/packs/builder.ts";

let count = 0;
function ok(value, label) {
  count += 1;
  assert.ok(value, label);
}
function eq(actual, expected, label) {
  count += 1;
  assert.deepStrictEqual(actual, expected, `${label}\n  GOT:  ${JSON.stringify(actual)}\n  WANT: ${JSON.stringify(expected)}`);
}

let destSeq = 0;
function testDestination() {
  destSeq += 1;
  return {
    destinationId: `dst-pack-gate-${destSeq}`,
    displayName: `Packgate ${destSeq}`,
    country: "Testland",
    centre: { lat: 45.0, lon: -64.0 },
    bbox: null,
    timeZone: "UTC",
    geocodeProvenance: { source: "test", sourceRef: null, recordedAt: null, label: "pack-gate checks" }
  };
}

function cand(kind, n) {
  return {
    candidateKey: `osm:test/${kind}-${n}`,
    osmKey: `test/${kind}-${n}`,
    kind,
    name: `Packgate ${kind} ${n}`,
    nameEn: null,
    pos: { lat: 45.0 + n * 0.001, lon: -64.0 },
    hoursRaw: null,
    tags: {},
    url: null,
    enrichment: null
  };
}
const sights = (n) => Array.from({ length: n }, (_, i) => cand("museum", i + 1));
const stays = (n) => Array.from({ length: n }, (_, i) => cand("stay", i + 1));
const PROV = { source: "test", sourceRef: "pack-gate-checks", recordedAt: "2026-12-20T00:00:00.000Z", label: "pack-gate checks collector" };
const collectorOf = (candidates) => async () => ({ candidates, provenance: PROV });

async function queuedJob(store, dest) {
  await store.registerDestination(dest);
  const { job } = await store.enqueueBuild(dest.destinationId, "pack-gate-checks");
  return job;
}

/* §A — Wuwei shape: 1 candidate must not publish ready */
{
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job = await queuedJob(store, dest);
  const outcome = await runBuildJob(store, job.jobId, collectorOf([cand("historic", 1)]), {
    workerId: "pack-gate-checks"
  }).catch((err) => err);
  ok(outcome instanceof Error, "§A below-floor build fails instead of publishing");
  ok(String(outcome.message).includes("pack_gate"), "§A failure names the pack gate");
  eq(await store.getReadyVersion(dest.destinationId), null, "§A no ready pack after below-floor build");
  const after = await store.getBuildJob(job.jobId);
  eq(after.status, "failed", "§A build job recorded failed (next read re-enqueues)");
}

/* §B — thin rebuild must not supersede a good ready pack */
{
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job1 = await queuedJob(store, dest);
  const good = await runBuildJob(store, job1.jobId, collectorOf([...sights(12), ...stays(4)]), {
    workerId: "pack-gate-checks"
  });
  ok(good, "§B good pack publishes");
  const { job: job2 } = await store.enqueueBuild(dest.destinationId, "refresh");
  const outcome = await runBuildJob(store, job2.jobId, collectorOf([cand("attraction", 1)]), {
    workerId: "pack-gate-checks"
  }).catch((err) => err);
  ok(outcome instanceof Error, "§B thin rebuild fails at the gate");
  const ready = await store.getReadyVersion(dest.destinationId);
  eq(ready.dto.packVersionId, good.dto.packVersionId, "§B good pack still serving, not superseded");
}

/* §C — above-floor pack publishes (guard) */
{
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job = await queuedJob(store, dest);
  const published = await runBuildJob(store, job.jobId, collectorOf([...sights(12), ...stays(4)]), {
    workerId: "pack-gate-checks"
  });
  ok(published, "§C above-floor build publishes");
  eq((await store.getReadyVersion(dest.destinationId)).dto.packVersionId, published.dto.packVersionId, "§C published pack is serving");
}

/* §D — below-floor ready pack: serves (I4) but enqueues refresh */
{
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job = await queuedJob(store, dest);
  // Seed a below-floor ready pack the pre-gate way: publish directly
  // through the store, bypassing runBuildJob's gate.
  const lease = await store.claimBuild(job.jobId, "pack-gate-checks", 60_000);
  const version = await store.beginVersion(job.jobId, lease.leaseId, "test-classifier", 1);
  await store.publishVersion(version.dto.packVersionId, job.jobId, lease.leaseId, [cand("historic", 1)], PROV);
  const serving = await readServingPack(store, dest.destinationId);
  eq(serving.state, "ready", "§D below-floor pack still serves (I4 stale-while-revalidate)");
  ok(serving.refreshJobId, "§D below-floor pack enqueues a refresh regardless of age");
  eq(serving.stale, true, "§D below-floor pack reports stale");
}

/* §E — sparse-but-real publishes: Fredericton shape 6 sights/10 total */
{
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job = await queuedJob(store, dest);
  const published = await runBuildJob(store, job.jobId, collectorOf([...sights(6), ...stays(4)]), {
    workerId: "pack-gate-checks"
  });
  ok(published, "§E sparse-but-real pack publishes");
}

console.log(`pack-gate checks: ${count} assertions PASS`);
