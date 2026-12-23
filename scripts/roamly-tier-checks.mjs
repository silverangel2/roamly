// Destination readiness tier checks (2026-12-20, quality plan Phase 1).
//
// The defect class: Roamly sells/generates trips for destinations whose
// place data cannot support one — Wuwei's 1-candidate pack produced a
// near-empty 4-day trip (2026-12-20 daily test). The pack publish gate
// (PR #152) stops empty packs publishing; Phase 1 stops the CUSTOMER
// boundary: a Tier C destination (thin pack or no pack) is not sold —
// the traveller sees a still-building state, joins the waitlist, and a
// rebuild is enqueued. Tier A/B generate exactly as before.
//
// Tiers (quality-plan-2026-12-20/PLAN.md §2, from the 2026-12-20
// ready-pack distribution):
//   A: candidates >=200, food >=10, sights >=30, stay >=5
//   B: candidates >=30, sights >=8 (not A)
//   C: everything else, including no ready pack
//   Age >30d caps at B until refreshed (plan §5 decision 3).
// Sights = SIGHT_KINDS + EXCURSION_KINDS (mirrors packCounts).
//
// PROOF STANDARD: FAIL on unfixed code, PASS on fixed. On main
// (f1c48c31) destinationTier / sellBoundaryTierDecision do not exist
// and a Tier C destination generates — §A fails there by construction
// and by assertion once the module loads.
//
// Fixture counts are the REAL 2026-12-20 ready-pack counts (Dell DB
// read-only): Paris, Tokyo, Toronto, Montreal, Wuwei, Fredericton,
// Lunenburg; NYC has no ready pack.
// Run: node --experimental-strip-types --import ./scripts/roamly-phase5-test-register.mjs scripts/roamly-tier-checks.mjs
import assert from "node:assert/strict";

import * as builder from "@/lib/roamly/engine/packs/builder.ts";

let count = 0;
function eq(actual, expected, label) {
  count += 1;
  assert.equal(actual, expected, label);
}

const NOW = new Date("2026-12-20T12:00:00Z");

// §A — the sell-boundary decision exists and refuses Tier C.
eq(typeof builder.destinationTier, "function", "§A destinationTier exists");
eq(typeof builder.sellBoundaryTierDecision, "function", "§A sellBoundaryTierDecision exists");
const { destinationTier, sellBoundaryTierDecision } = builder;

// Real counts_by_kind, 2026-12-20.
const PARIS = { candidates: 44686, byKind: { food: 27696, park: 547, stay: 5800, falls: 2, venue: 2622, market: 93, museum: 514, gallery: 1737, historic: 1785, attraction: 3395 } };
const TOKYO = { candidates: 14924, byKind: { food: 13053, park: 1, stay: 945, museum: 256, gallery: 94, historic: 1, viewpoint: 38, attraction: 536 } };
const TORONTO = { candidates: 633, byKind: { food: 1, park: 446, stay: 53, museum: 33, gallery: 51, historic: 7, viewpoint: 3, attraction: 39 } };
const MONTREAL = { candidates: 593, byKind: { park: 532, historic: 59, attraction: 2 } };
const WUWEI = { candidates: 9, byKind: { park: 6, falls: 1, attraction: 1, lighthouse: 1 } };
const FREDERICTON = { candidates: 10, byKind: { venue: 4, market: 2, station: 4 } };
const LUNENBURG = { candidates: 16, byKind: { food: 9, park: 4, venue: 2, lighthouse: 1 } };

// §B — tier assignment on real packs.
eq(destinationTier(TOKYO, "2026-12-10T00:00:00Z", NOW), "A", "§B Tokyo is Tier A");
eq(destinationTier(PARIS, "2026-12-15T00:00:00Z", NOW), "A", "§B fresh Paris counts are Tier A");
eq(destinationTier(TORONTO, "2026-12-15T00:00:00Z", NOW), "B", "§B Toronto (food=1) is Tier B, not A");
eq(destinationTier(MONTREAL, "2026-12-15T00:00:00Z", NOW), "B", "§B Montreal (food/stay=0) is Tier B");
eq(destinationTier(WUWEI, "2026-12-20T00:00:00Z", NOW), "C", "§B Wuwei is Tier C");
eq(destinationTier(FREDERICTON, "2026-12-15T00:00:00Z", NOW), "C", "§B Fredericton is Tier C");
eq(destinationTier(LUNENBURG, "2026-12-15T00:00:00Z", NOW), "C", "§B Lunenburg is Tier C");
eq(destinationTier(null, null, NOW), "C", "§B no ready pack (NYC) is Tier C");

// §C — age cap: >30d caps at B, never demotes to C, never blocks sale.
eq(destinationTier(PARIS, "2026-11-10T00:00:00Z", NOW), "B", "§C Paris pack 40d old caps at B");
eq(destinationTier(TORONTO, "2026-10-25T00:00:00Z", NOW), "B", "§C old B stays B");

// §D — boundary thresholds are exact.
// Phase 3 (2026-12-22): Tier A also requires museum-or-gallery>=1
// and park>=1 (coverage minimums) — the A-floor fixture carries a
// museum; sights stay exactly 30 (29 park + 1 museum).
eq(destinationTier({ candidates: 200, byKind: { food: 10, stay: 5, park: 29, museum: 1 } }, "2026-12-19T00:00:00Z", NOW), "A", "§D A floor exact");
eq(destinationTier({ candidates: 199, byKind: { food: 10, stay: 5, park: 29, museum: 1 } }, "2026-12-19T00:00:00Z", NOW), "B", "§D 199 candidates is B");
eq(destinationTier({ candidates: 30, byKind: { park: 8 } }, "2026-12-19T00:00:00Z", NOW), "B", "§D B floor exact");
eq(destinationTier({ candidates: 29, byKind: { park: 8 } }, "2026-12-19T00:00:00Z", NOW), "C", "§D 29 candidates is C");
eq(destinationTier({ candidates: 500, byKind: { park: 7 } }, "2026-12-19T00:00:00Z", NOW), "C", "§D big pack, 7 sights is C");

// §E — sell-boundary decision: C refused for customers, A/B allowed,
// QA/tester bypass keeps the frontier huntable (daily test).
eq(sellBoundaryTierDecision("C", { qaTester: false }).allow, false, "§E Tier C refused for customer");
eq(sellBoundaryTierDecision("C", { qaTester: false }).error, "DESTINATION_STILL_BUILDING", "§E refusal error code");
eq(sellBoundaryTierDecision("A", { qaTester: false }).allow, true, "§E Tier A allowed");
eq(sellBoundaryTierDecision("B", { qaTester: false }).allow, true, "§E Tier B allowed");
eq(sellBoundaryTierDecision("C", { qaTester: true }).allow, true, "§E QA tester bypasses Tier C");

console.log(`roamly-tier-checks: ${count} assertions PASS`);
