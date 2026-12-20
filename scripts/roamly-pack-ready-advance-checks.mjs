// Pack-ready push checks (2026-12-02, slow-generation stall).
//
// The stall: a cold city needs a destination-pack build (~3m22s–3m30s
// via the Overture extract lane), the outline stage releases the job
// as `waiting` with next_attempt_at = now + 90 s, and once the pack
// publishes NOTHING tells the generation driver — the job is only
// re-claimed by a later poll wake, ~70–98 s later. Pack build +
// re-claim lag ≈ 4m45s > the runner's 300 s window. London Nov 30
// (warm pack) was 24.3 s — proves the rule.
//
// The fix (one mechanism): on pack-build publish, immediately advance
// the trips waiting on that pack — push, not poll. runBuildJob calls
// the pack-published hook after every successful publish; the
// default hook (advanceTripsWaitingOnPack) finds the trips whose
// staged state carries waitingOnPack.destinationId == this destination
// and schedules a staged-generation advance (reason "pack_ready")
// for each, through the exact seam trip creation already uses.
//
// PROOF STANDARD (Junel 2026-11-20: no weak code): this script must
// FAIL on the unfixed code and PASS on the fixed code.
// - §A (hook plumbing) fails on unfixed code: runBuildJob ignores
//   onPackPublished, so the spy is never called.
// - §B (advance behavior) fails on unfixed code: advanceTripsWaitingOnPack
//   does not exist to import.
// - §C (source contract) fails on unfixed code: no pack-ready hook in
//   runBuildJob's publish paths.
// - §D (default wiring guard) passes either way: the default notifier
//   no-ops without Supabase config and never breaks the publish.
//   It guards the regression, it is not the fail-before proof.
//
// Fixture rows only; no network, no production data, no secrets.
//
// Run: node --experimental-strip-types --import ./scripts/roamly-phase5-test-register.mjs scripts/roamly-pack-ready-advance-checks.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { InMemoryPackStore } from "@/lib/roamly/engine/packs/store.ts";
import { advanceTripsWaitingOnPack, runBuildJob } from "@/lib/roamly/engine/packs/builder.ts";

let count = 0;
function ok(value, label) {
  count += 1;
  assert.ok(value, label);
}
function eq(actual, expected, label) {
  count += 1;
  // Deep-strict: scalar and array/object comparisons alike (§B
  // compares returned trip-id arrays, which assert.equal would
  // fail on reference identity despite equal contents).
  assert.deepStrictEqual(actual, expected, `${label}\n  GOT:  ${JSON.stringify(actual)}\n  WANT: ${JSON.stringify(expected)}`);
}

const clone = (v) => JSON.parse(JSON.stringify(v));

let destSeq = 0;
function testDestination() {
  destSeq += 1;
  return {
    destinationId: `dst-pack-ready-${destSeq}`,
    displayName: `Packready ${destSeq}`,
    country: "Testland",
    centre: { lat: 45.0, lon: -64.0 },
    bbox: null,
    timeZone: "UTC",
    geocodeProvenance: { source: "test", sourceRef: null, recordedAt: null, label: "pack-ready checks" }
  };
}

function fakeCandidates() {
  return [
    { candidateKey: "osm:test/stay-1", osmKey: "test/stay-1", kind: "stay", name: "Packready Grand Hotel", nameEn: null, pos: { lat: 45.001, lon: -64.001 }, hoursRaw: null, tags: {}, url: "https://example.invalid/stay", enrichment: null },
    { candidateKey: "osm:test/sight-1", osmKey: "test/sight-1", kind: "museum", name: "Packready Museum", nameEn: null, pos: { lat: 45.002, lon: -64.0 }, hoursRaw: null, tags: {}, url: "https://example.invalid/museum", enrichment: null },
    // Pack-gate floor padding (2026-12-20): a publishable pack needs
    // >= 4 sights / >= 8 candidates; the named rows above stay first.
    ...Array.from({ length: 5 }, (_, i) => ({ candidateKey: `osm:test/sight-pad-${i + 2}`, osmKey: `test/sight-pad-${i + 2}`, kind: "museum", name: `Pad Museum ${i + 2}`, nameEn: null, pos: { lat: 45.01 + i * 0.001, lon: -64.0 }, hoursRaw: null, tags: {}, url: null, enrichment: null })),
    ...Array.from({ length: 3 }, (_, i) => ({ candidateKey: `osm:test/stay-pad-${i + 2}`, osmKey: `test/stay-pad-${i + 2}`, kind: "stay", name: `Pad Hotel ${i + 2}`, nameEn: null, pos: { lat: 45.02 + i * 0.001, lon: -64.0 }, hoursRaw: null, tags: {}, url: null, enrichment: null }))
  ];
}

const TEST_PROVENANCE = { source: "test", sourceRef: "pack-ready-checks", recordedAt: "2026-12-02T00:00:00.000Z", label: "pack-ready checks collector" };

async function queuedJob(store, dest) {
  await store.registerDestination(dest);
  const { job } = await store.enqueueBuild(dest.destinationId, "pack-ready-checks");
  return job;
}

const collector = async () => ({ candidates: fakeCandidates(), provenance: TEST_PROVENANCE });

/* ---------------- §A — publish triggers the hook ---------------- */
{
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job = await queuedJob(store, dest);
  const calls = [];
  const published = await runBuildJob(store, job.jobId, collector, {
    workerId: "pack-ready-checks",
    onPackPublished: async (args) => {
      calls.push(clone(args));
    }
  });
  ok(published, "§A the build publishes");
  eq(calls.length, 1, "§A the hook fires exactly once per publish");
  eq(calls[0].destinationId, dest.destinationId, "§A the hook names the published destination");
  eq(calls[0].version.dto.packVersionId, published.dto.packVersionId, "§A the hook carries the published version");
  const after = await store.getBuildJob(job.jobId);
  eq(after.status, "done", "§A the build job completed");
}

/* ---------------- §A2 — no hook without a publish ---------------- */
{
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job = await queuedJob(store, dest);
  const calls = [];
  const spy = async (args) => {
    calls.push(clone(args));
  };
  // Failing collector: nothing publishes, so nothing advances.
  const failed = await runBuildJob(store, job.jobId, async () => {
    throw new Error("collector blew up");
  }, { workerId: "pack-ready-checks", onPackPublished: spy }).catch((err) => err);
  ok(failed instanceof Error, "§A2 the failing collector still surfaces its error");
  eq(calls.length, 0, "§A2 no hook call when the collector fails (nothing published)");

  // Unclaimable job: a second run finds the job done, returns null.
  const store2 = new InMemoryPackStore();
  const dest2 = testDestination();
  const job2 = await queuedJob(store2, dest2);
  await runBuildJob(store2, job2.jobId, collector, { workerId: "pack-ready-checks", onPackPublished: spy });
  eq(calls.length, 1, "§A2 the first build hooks once");
  const second = await runBuildJob(store2, job2.jobId, collector, { workerId: "pack-ready-checks", onPackPublished: spy });
  eq(second, null, "§A2 the done job is not claimable again");
  eq(calls.length, 1, "§A2 no second hook call for the unclaimable job");
}

/* ---------------- §A3 — a throwing hook never breaks the publish ---------------- */
{
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job = await queuedJob(store, dest);
  const published = await runBuildJob(store, job.jobId, collector, {
    workerId: "pack-ready-checks",
    onPackPublished: async () => {
      throw new Error("wake blew up");
    }
  });
  ok(published, "§A3 the build still publishes when the hook throws");
  const after = await store.getBuildJob(job.jobId);
  eq(after.status, "done", "§A3 the build job still completes when the hook throws");
}

/* ---------------- §B — the advance moves exactly the waiting trips ---------------- */
{
  // Fake trip lookup: two trips wait on dst-a, one waits on dst-b.
  const waitingByDestination = {
    "dst-a": ["trip-wait-a1", "trip-wait-a2"],
    "dst-b": ["trip-wait-b1"]
  };
  const scheduled = [];
  const deps = {
    findWaitingTripIds: async (destinationId) => [...(waitingByDestination[destinationId] || [])],
    scheduleAdvance: (params) => {
      scheduled.push(clone(params));
    }
  };
  const advanced = await advanceTripsWaitingOnPack("dst-a", "pv-1", deps);
  eq(advanced, ["trip-wait-a1", "trip-wait-a2"], "§B both trips waiting on this pack are advanced");
  eq(scheduled.length, 2, "§B exactly two advances are scheduled — no waiting trip left to poll");
  eq(scheduled[0].tripId, "trip-wait-a1", "§B first advance names the first waiting trip");
  eq(scheduled[0].reason, "pack_ready", "§B the advance reason is pack_ready");
  ok(scheduled[0].requestId.includes("dst-a"), "§B the advance requestId names the destination");
  ok(scheduled[0].requestId.includes("pv-1"), "§B the advance requestId names the pack version");
  eq(scheduled[1].tripId, "trip-wait-a2", "§B second advance names the second waiting trip");
  ok(!scheduled.some((call) => call.tripId === "trip-wait-b1"), "§B the trip waiting on another pack is untouched");
}

/* ---------------- §B2 — no waiting trips, no advances ---------------- */
{
  const scheduled = [];
  const advanced = await advanceTripsWaitingOnPack("dst-empty", "pv-9", {
    findWaitingTripIds: async () => [],
    scheduleAdvance: (params) => {
      scheduled.push(clone(params));
    }
  });
  eq(advanced, [], "§B2 no waiting trips advances nobody");
  eq(scheduled.length, 0, "§B2 no advance is scheduled when nothing waits");
}

/* ---------------- §B3 — one failing advance never blocks the rest ---------------- */
{
  const scheduled = [];
  const advanced = await advanceTripsWaitingOnPack("dst-c", "pv-3", {
    findWaitingTripIds: async () => ["trip-ok-1", "trip-broken", "trip-ok-2"],
    scheduleAdvance: (params) => {
      if (params.tripId === "trip-broken") throw new Error("after() blew up");
      scheduled.push(clone(params));
    }
  });
  eq(advanced, ["trip-ok-1", "trip-ok-2"], "§B3 the surviving trips still advance when one advance throws");
  eq(scheduled.length, 2, "§B3 two advances land despite the broken one");
  ok(!scheduled.some((call) => call.tripId === "trip-broken"), "§B3 the broken trip is not reported advanced");
}

/* ---------------- §B4 — a failing lookup never throws ---------------- */
{
  const advanced = await advanceTripsWaitingOnPack("dst-d", "pv-4", {
    findWaitingTripIds: async () => {
      throw new Error("supabase blew up");
    },
    scheduleAdvance: () => {
      throw new Error("must never be called");
    }
  });
  eq(advanced, [], "§B4 a failing lookup advances nobody and never throws");
}

/* ---------------- §C — source contract: the publish paths hook the notifier ---------------- */
{
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const source = fs.readFileSync(path.join(root, "lib/roamly/engine/packs/builder.ts"), "utf8");
  ok(source.includes("advanceTripsWaitingOnPack"), "§C builder.ts defines the pack-ready advance");
  ok(source.includes("onPackPublished"), "§C builder.ts carries the pack-published hook option");
  ok(source.includes('reason: "pack_ready"'), "§C the advance reason is pack_ready in source");
  ok(source.includes("waitingOnPack"), "§C the lookup keys off the waitingOnPack staged state");
  ok(
    source.includes("metadata->generation->waitingOnPack->>destinationId"),
    "§C the lookup filters trips by waitingOnPack.destinationId"
  );
}

/* ---------------- §D — default wiring guard: publish survives no Supabase config ---------------- */
{
  // This process has no Supabase service-role config, so the default
  // notifier's admin client is null and the advance no-ops. The
  // publish must still land — the push is best-effort, the poll
  // backstop still applies, and a missing config never breaks a build.
  const store = new InMemoryPackStore();
  const dest = testDestination();
  const job = await queuedJob(store, dest);
  const published = await runBuildJob(store, job.jobId, collector, { workerId: "pack-ready-checks" });
  ok(published, "§D the build publishes with the default hook and no Supabase config");
  const after = await store.getBuildJob(job.jobId);
  eq(after.status, "done", "§D the build job completes with the default hook and no Supabase config");
}

/* ---------------- §E — the advance must be claimable (Yongzhou 2026-12-11) ----------------
 *
 * The Dec 11 daily test (Yongzhou, trip 2098e8d9) proved the push
 * alone is not enough: the pack published 12:43:07Z, the outline
 * still only ran at 12:44:36Z — the 90 s poll cadence. The claim
 * RPC (roamly_claim_generation_job_by_trip) only claims queued/
 * waiting jobs whose next_attempt_at <= now(), and the pack-wait
 * release stamps next_attempt_at = release + 90 s. So a pack-ready
 * wake inside that window claims NOTHING: the push was defeated by
 * the very backoff it exists to bypass. The advance must first make
 * the waiting trips' jobs claimable (next_attempt_at pulled to now —
 * the wait's reason just published), THEN schedule the wake, and it
 * must record the outcome in roamly_app_events so the next miss is
 * visible in data, not console logs. */
{
  const order = [];
  const outcomes = [];
  const advanced = await advanceTripsWaitingOnPack("dst-e", "pv-5", {
    findWaitingTripIds: async () => ["trip-e1", "trip-e2"],
    makeClaimable: async (tripIds) => {
      order.push(`makeClaimable:${tripIds.join(",")}`);
    },
    scheduleAdvance: (params) => {
      order.push(`schedule:${params.tripId}`);
    },
    recordOutcome: async (outcome) => {
      outcomes.push(clone(outcome));
    }
  });
  eq(advanced, ["trip-e1", "trip-e2"], "§E both waiting trips advance");
  eq(
    order,
    ["makeClaimable:trip-e1,trip-e2", "schedule:trip-e1", "schedule:trip-e2"],
    "§E jobs are made claimable BEFORE any wake is scheduled (claim RPC gates on next_attempt_at)"
  );
  eq(outcomes.length, 1, "§E exactly one outcome is recorded");
  eq(outcomes[0].destinationId, "dst-e", "§E the outcome names the destination");
  eq(outcomes[0].packVersionId, "pv-5", "§E the outcome names the pack version");
  eq(outcomes[0].waitingCount, 2, "§E the outcome counts the waiting trips");
  eq(outcomes[0].advancedCount, 2, "§E the outcome counts the advanced trips");
  eq(outcomes[0].outcome, "advanced", "§E the outcome verdict is advanced");
}

/* ---------------- §E2 — make-claimable failure is recorded, never fatal ---------------- */
{
  const scheduled = [];
  const outcomes = [];
  const advanced = await advanceTripsWaitingOnPack("dst-e2", "pv-6", {
    findWaitingTripIds: async () => ["trip-e3"],
    makeClaimable: async () => {
      throw new Error("update blew up");
    },
    scheduleAdvance: (params) => {
      scheduled.push(params.tripId);
    },
    recordOutcome: async (outcome) => {
      outcomes.push(clone(outcome));
    }
  });
  eq(advanced, ["trip-e3"], "§E2 the wake is still scheduled when make-claimable fails (poll backstop intact)");
  eq(scheduled, ["trip-e3"], "§E2 exactly one wake scheduled");
  eq(outcomes.length, 1, "§E2 exactly one outcome is recorded");
  eq(outcomes[0].outcome, "make_claimable_failed", "§E2 the outcome verdict names the failure");
  ok(String(outcomes[0].error || "").includes("update blew up"), "§E2 the outcome carries the failure reason");
}

/* ---------------- §E3 — lookup failure is recorded ---------------- */
{
  const outcomes = [];
  const advanced = await advanceTripsWaitingOnPack("dst-e3", "pv-7", {
    findWaitingTripIds: async () => {
      throw new Error("supabase blew up");
    },
    makeClaimable: async () => {
      throw new Error("must never be called");
    },
    scheduleAdvance: () => {
      throw new Error("must never be called");
    },
    recordOutcome: async (outcome) => {
      outcomes.push(clone(outcome));
    }
  });
  eq(advanced, [], "§E3 a failing lookup advances nobody");
  eq(outcomes.length, 1, "§E3 exactly one outcome is recorded");
  eq(outcomes[0].outcome, "lookup_failed", "§E3 the outcome verdict names the lookup failure");
  ok(String(outcomes[0].error || "").includes("supabase blew up"), "§E3 the outcome carries the failure reason");
}

/* ---------------- §E4 — no waiting trips: no claimable write, outcome still recorded ---------------- */
{
  const outcomes = [];
  let makeClaimableCalls = 0;
  const advanced = await advanceTripsWaitingOnPack("dst-e4", "pv-8", {
    findWaitingTripIds: async () => [],
    makeClaimable: async () => {
      makeClaimableCalls += 1;
    },
    scheduleAdvance: () => {
      throw new Error("must never be called");
    },
    recordOutcome: async (outcome) => {
      outcomes.push(clone(outcome));
    }
  });
  eq(advanced, [], "§E4 nobody advances when nothing waits");
  eq(makeClaimableCalls, 0, "§E4 no claimable write when nothing waits");
  eq(outcomes.length, 1, "§E4 exactly one outcome is recorded (a missing row means the hook never ran)");
  eq(outcomes[0].outcome, "no_waiting_trips", "§E4 the outcome verdict is no_waiting_trips");
  eq(outcomes[0].waitingCount, 0, "§E4 the outcome counts zero waiting trips");
}

/* ---------------- §E5 — source contract: production defaults clear the backoff + record ---------------- */
{
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const source = fs.readFileSync(path.join(root, "lib/roamly/engine/packs/builder.ts"), "utf8");
  ok(source.includes("next_attempt_at"), "§E5 the production make-claimable clears next_attempt_at");
  ok(source.includes("roamly_trip_generation_jobs"), "§E5 the production make-claimable targets the generation jobs table");
  ok(source.includes("pack_ready_advance"), "§E5 the outcome is recorded under the pack_ready_advance event type");
  ok(source.includes("recordAppEvent"), "§E5 the outcome rides the existing roamly_app_events seam");
}

console.log(`pack-ready-advance checks: ${count} assertions passed`);
