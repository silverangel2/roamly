// Proactive pack refresh checks (2026-12-21, quality plan Phase 2).
//
// Defect class: packs only refresh when a customer trip reads a stale
// one (readServingPack, I4). 2026-12-21 measured: 63 ready packs, 46
// older than 14 days, 29 older than 30 — stale data is the default
// serving state and nothing rebuilds before a trip touches it.
//
// Phase 2: the existing hourly pack-refresh cron, in one nightly
// window, proactively enqueues a bounded batch of rebuilds —
// waitlist destinations first (a customer is waiting), then golden-30
// cities below Tier A or stale, then Tier C, then stalest — through
// the existing coalescing enqueueBuild. The publish gate (PR #152)
// already prevents a thin rebuild superseding a good pack.
//
// PROOF STANDARD: FAIL on unfixed code (selectProactiveRefresh /
// runProactiveRefresh do not exist on main 62ead88b — §A fails),
// PASS on fixed.
//
// Run: node --experimental-strip-types --import ./scripts/roamly-phase5-test-register.mjs scripts/roamly-proactive-refresh-checks.mjs
import assert from "node:assert/strict";

import * as builder from "@/lib/roamly/engine/packs/builder.ts";

let count = 0;
function eq(actual, expected, label) {
  count += 1;
  assert.equal(actual, expected, label);
}
function deepEq(actual, expected, label) {
  count += 1;
  assert.deepEqual(actual, expected, label);
}

const NOW = new Date("2026-12-21T07:15:00Z");
const daysAgo = (d) => new Date(NOW.getTime() - d * 86400000).toISOString();
// Phase 3 (2026-12-22): Tier A requires museum-or-gallery>=1 and
// park>=1, so the fixture's sight stock carries one of each
// (sights total unchanged).
const counts = (candidates, food, sights, stay) => ({
  candidates,
  byKind: { food, attraction: Math.max(0, sights - 2), museum: 1, park: 1, stay }
});
const cand = (destinationId, displayName, c, builtAt) => ({
  destinationId,
  displayName,
  counts: c,
  builtAt
});

// §A — the proactive selection exists.
eq(typeof builder.selectProactiveRefresh, "function", "selectProactiveRefresh exists");
eq(typeof builder.runProactiveRefresh, "function", "runProactiveRefresh exists");
eq(builder.PROACTIVE_REFRESH_NIGHTLY_BOUND, 5, "nightly bound is 5");
eq(builder.GOLDEN_DESTINATIONS.length, 29, "golden list matches PLAN.md 00a73 named cities (plan says 30, lists 29 — flagged)");

// §B — ordering: waitlist > golden below-A/stale > Tier C > stalest.
// Fresh Tier A is skipped; fresh non-golden B is skipped.
const pool = [
  cand("dst-fresh-a", "Tokyo", counts(900, 50, 80, 20), daysAgo(2)),
  cand("dst-fresh-b", "Nowhere B", counts(100, 2, 20, 1), daysAgo(2)),
  cand("dst-stale-40", "Oldtown", counts(300, 20, 40, 10), daysAgo(40)),
  cand("dst-stale-20", "Midtown", counts(300, 20, 40, 10), daysAgo(20)),
  cand("dst-tier-c", "Wuwei", counts(9, 0, 6, 0), daysAgo(1)),
  cand("dst-golden-b", "Toronto", counts(633, 1, 60, 10), daysAgo(50)),
  cand("dst-golden-nopack", "New York City", null, null),
  cand("dst-waitlist", "Fredericton", counts(10, 0, 6, 0), daysAgo(3))
];
const selected = builder.selectProactiveRefresh(pool, {
  now: NOW,
  bound: 5,
  waitlistDestinationIds: ["dst-waitlist"]
});
deepEq(
  selected.map((s) => s.destinationId),
  ["dst-waitlist", "dst-golden-nopack", "dst-golden-b", "dst-tier-c", "dst-stale-40"],
  "order: waitlist, golden (no-pack first), tier C, stalest; bound 5"
);
eq(selected[0].reason, "waitlist", "waitlist reason recorded");
eq(selected[1].reason, "golden", "golden reason recorded");
eq(selected[3].reason, "tier-c", "tier-c reason recorded");
eq(selected[4].reason, "stale", "stale reason recorded");

// §C — bound is hard; fresh packs never selected even under bound.
const small = builder.selectProactiveRefresh(pool, { now: NOW, bound: 2, waitlistDestinationIds: [] });
eq(small.length, 2, "bound caps selection");
const freshOnly = builder.selectProactiveRefresh(
  [cand("dst-fresh-a", "Tokyo", counts(900, 50, 80, 20), daysAgo(2))],
  { now: NOW, bound: 5, waitlistDestinationIds: [] }
);
eq(freshOnly.length, 0, "fresh Tier A skipped");
const staleGoldenA = builder.selectProactiveRefresh(
  [cand("dst-paris", "Paris", counts(800, 60, 90, 30), daysAgo(40))],
  { now: NOW, bound: 5, waitlistDestinationIds: [] }
);
eq(staleGoldenA.length, 1, "golden A stale >14d selected (age cap demotes at 30d)");

// §D — runProactiveRefresh enqueues through the store, coalescing
// is the store's job; already-queued destinations report coalesced.
const enqueued = [];
const fakeStore = {
  async listDestinations() {
    return pool.map((p) => ({ destinationId: p.destinationId, displayName: p.displayName }));
  },
  async getReadyVersion(destinationId) {
    const p = pool.find((x) => x.destinationId === destinationId);
    if (!p || !p.counts) return null;
    return { dto: { counts: p.counts, builtAt: p.builtAt } };
  },
  async enqueueBuild(destinationId, reason) {
    enqueued.push({ destinationId, reason });
    return { job: { jobId: `job-${destinationId}` }, coalesced: destinationId === "dst-tier-c" };
  }
};
const run = await builder.runProactiveRefresh(fakeStore, {
  now: NOW,
  bound: 5,
  waitlistDestinationIds: ["dst-waitlist"]
});
eq(enqueued.length, 5, "run enqueues the bounded selection");
eq(enqueued.every((e) => e.reason === "proactive-refresh"), true, "enqueue reason is proactive-refresh");
eq(run.find((r) => r.destinationId === "dst-tier-c").coalesced, true, "coalesced reported, not double-built");
eq(run[0].destinationId, "dst-waitlist", "run preserves priority order");

console.log(`roamly-proactive-refresh-checks: ${count}/${count} PASS`);
