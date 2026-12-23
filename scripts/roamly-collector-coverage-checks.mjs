// Collector per-kind coverage checks (2026-12-22, quality plan Phase 3).
//
// Defect class (PLAN.md §1, 2026-12-20 ready-pack distribution):
// size does not imply coverage — Brussels 3,570 candidates, 0 museum /
// 0 park; Toronto 633, food=1; Montreal 593, food=0/stay=0; London 765,
// stay=1; Singapore 1,053, food=0. Root causes in builder.ts lanes:
//   - primaryCollector's extract lane serves on sights>=THIN_PACK_SIGHTS
//     alone, whatever the food/stay/museum/park counts are;
//   - liveCollector's widen/enrich sequence engages only when SIGHTS
//     are thin (<12), so a big pack with zero food never retries;
//   - Open Places fallback runs only when OSM failed/empty whole-pack.
// Phase 3: per-kind minimums for Tier A promotion (food>=10, stay>=5,
// museum-or-gallery>=1, park>=1). A refresh build (coveragePass on,
// cron drain only — never the customer kick path) whose pack misses a
// minimum makes ONE bounded widened-radius (~15 km) OSM attempt for the
// missing kinds only, merges only those kinds (capped), and records
// the outcome in provenance. Fail-open: a coverage attempt that finds
// nothing still publishes (Tier B by tier math, never blocked).
// Tier A now also requires museum-or-gallery>=1 and park>=1 (PLAN §4
// Phase 3: "A requires coverage") — a Brussels-class pack can no
// longer reach A with zero museum/park.
//
// FAIL-before on main 57e3c991: coverageGaps does not exist and a
// zero-museum/zero-park pack tiers A. PASS-after both TZs.
// Run: node --experimental-strip-types --import ./scripts/roamly-phase5-test-register.mjs scripts/roamly-collector-coverage-checks.mjs
import assert from "node:assert/strict";

import * as builder from "@/lib/roamly/engine/packs/builder.ts";

let count = 0;
function eq(actual, expected, label) {
  count += 1;
  assert.equal(actual, expected, label);
}
function ok(value, label) {
  count += 1;
  assert.ok(value, label);
}

const NOW = new Date("2026-12-22T12:00:00Z");
const FRESH = "2026-12-21T00:00:00Z";

// §A — coverage surface exists.
eq(typeof builder.coverageGaps, "function", "§A coverageGaps exists");
const { coverageGaps, destinationTier, primaryCollector } = builder;

// §B — gap detection against the real 2026-12-20 counts.
const gapsOf = (byKind) => coverageGaps(byKind).map((g) => g.kind).sort();
eq(JSON.stringify(gapsOf({ food: 1, park: 446, stay: 53, museum: 33, gallery: 51 })),
  JSON.stringify(["food"]), "§B Toronto (food=1) gaps on food only");
eq(JSON.stringify(gapsOf({ park: 532, historic: 59, attraction: 2 })),
  JSON.stringify(["food", "museum-or-gallery", "stay"]), "§B Montreal gaps food/stay/museum-or-gallery");
eq(JSON.stringify(gapsOf({ food: 40, stay: 20, attraction: 900 })),
  JSON.stringify(["museum-or-gallery", "park"]), "§B Brussels-class gaps museum-or-gallery/park");
eq(JSON.stringify(gapsOf({ food: 10, stay: 5, gallery: 1, park: 1 })),
  JSON.stringify([]), "§B exact minimums = no gaps (gallery satisfies museum-or-gallery)");
eq(JSON.stringify(gapsOf({ food: 9, stay: 4, museum: 1, park: 1 })),
  JSON.stringify(["food", "stay"]), "§B one below food/stay minimums gaps");

// §C — Tier A requires coverage: zero museum/park cannot reach A.
const BRUSSELS_CLASS = { candidates: 3570, byKind: { food: 400, stay: 300, attraction: 900, historic: 100 } };
eq(destinationTier(BRUSSELS_CLASS, FRESH, NOW), "B", "§C zero museum/park big pack is B, not A");
eq(destinationTier({ candidates: 3570, byKind: { food: 400, stay: 300, attraction: 900, museum: 1 } }, FRESH, NOW),
  "B", "§C museum but zero park is B");
eq(destinationTier({ candidates: 3570, byKind: { food: 400, stay: 300, attraction: 900, gallery: 1, park: 1 } }, FRESH, NOW),
  "A", "§C gallery+park coverage reaches A");
eq(destinationTier({ candidates: 633, byKind: { food: 1, park: 446, stay: 53, museum: 33, attraction: 39 } }, FRESH, NOW),
  "B", "§C Toronto food=1 stays B");

// §D — integration: zero-food primary lane, widened attempt fills food.
// Fake Overpass: primary box food chunk empty; the widened (~15 km)
// box returns food nodes. Extract lane disabled via loader -> null.
const DEST = {
  destinationId: "dst-coverage-fixture",
  displayName: "Coverage Fixture City",
  country: "Fixtureland",
  centre: { lat: 43.65, lon: -79.38 },
  bbox: { minLat: 43.6, minLon: -79.45, maxLat: 43.7, maxLon: -79.31 },
  timeZone: "America/Toronto",
  geocodeProvenance: { source: "fixture", sourceRef: null, recordedAt: null, label: "fixture" }
};
let nodeId = 1;
const el = (tags, i) => ({
  type: "node", id: nodeId++, lat: 43.65 + (i % 50) * 0.001, lon: -79.38 + Math.floor(i / 50) * 0.001,
  tags
});
function primaryElements(query) {
  if (query.includes('"tourism"')) {
    return [
      ...Array.from({ length: 170 }, (_, i) => el({ tourism: "attraction", name: `Attraction ${i}` }, i)),
      ...Array.from({ length: 6 }, (_, i) => el({ tourism: "hotel", name: `Hotel ${i}` }, 200 + i)),
      el({ tourism: "museum", name: "Fixture Museum" }, 300)
    ];
  }
  if (query.includes('"leisure"="park"')) {
    return Array.from({ length: 30 }, (_, i) => el({ leisure: "park", name: `Park ${i}` }, 400 + i));
  }
  return []; // food chunk: zero food in the primary box (Toronto class)
}
function makeFetcher({ widenFood }) {
  const calls = [];
  const fetcher = async (url, init) => {
    const body = decodeURIComponent(String(init?.body || ""));
    calls.push({ url: String(url), body });
    if (!String(url).includes("overpass")) {
      // OSRM leg matrix: unreachable is an honest publish-without-matrix.
      return { ok: false, status: 500, headers: {}, text: async () => "nope" };
    }
    const widened = body.includes("43.515"); // centre.lat - 0.135
    let elements;
    if (widened) {
      elements = widenFood
        ? Array.from({ length: 14 }, (_, i) => el({ amenity: "restaurant", name: `Widened Eats ${i}` }, 600 + i))
        : [];
    } else {
      elements = primaryElements(body);
    }
    return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify({ elements }) };
  };
  return { fetcher, calls };
}
const byKindOf = (candidates) => {
  const out = {};
  for (const c of candidates) out[c.kind] = (out[c.kind] || 0) + 1;
  return out;
};
const POLICY = { maxRounds: 1, attemptTimeoutMs: 5_000, backoffBaseMs: 1, politenessMs: 0 };

{
  const { fetcher, calls } = makeFetcher({ widenFood: true });
  const collect = primaryCollector(fetcher, POLICY, {
    openPlacesApiKey: null,
    extract: { loader: async () => null },
    coveragePass: true
  });
  const built = await collect(DEST);
  const byKind = byKindOf(built.candidates);
  eq(byKind.food, 14, "§D widened attempt fills zero-food primary (14 food)");
  ok(built.provenance.label.includes("coverage"), "§D provenance records the coverage pass");
  ok(built.provenance.label.includes("food 0->14"), "§D provenance records food 0->14");
  eq(destinationTier({ candidates: built.candidates.length, byKind }, FRESH, NOW), "A",
    "§D filled pack reaches Tier A");
  ok(calls.some((c) => c.body.includes("43.515")), "§D widened box was actually queried");
}

{
  // §E — alternate also empty: fail-open publish, B-not-A, gap recorded.
  const { fetcher } = makeFetcher({ widenFood: false });
  const collect = primaryCollector(fetcher, POLICY, {
    openPlacesApiKey: null,
    extract: { loader: async () => null },
    coveragePass: true
  });
  const built = await collect(DEST);
  const byKind = byKindOf(built.candidates);
  eq(byKind.food ?? 0, 0, "§E food still zero when alternate finds nothing");
  ok(built.candidates.length >= 200, "§E pack still publishes (fail-open, above gate floor)");
  ok(built.provenance.label.includes("food still 0"), "§E provenance records the unfilled gap");
  eq(destinationTier({ candidates: built.candidates.length, byKind }, FRESH, NOW), "B",
    "§E unfilled zero-food pack publishes B, not A");
}

{
  // §F — coveragePass off (customer kick path): no widened attempt.
  const { fetcher, calls } = makeFetcher({ widenFood: true });
  const collect = primaryCollector(fetcher, POLICY, {
    openPlacesApiKey: null,
    extract: { loader: async () => null }
  });
  const built = await collect(DEST);
  eq(byKindOf(built.candidates).food ?? 0, 0, "§F no coverage pass = zero food stands (cold path untouched)");
  ok(!calls.some((c) => c.body.includes("43.515")), "§F widened box never queried without coveragePass");
}

console.log(`roamly-collector-coverage-checks: ${count} assertions PASS`);
