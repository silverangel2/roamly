// Solver starvation fallback checks (2026-12-08, Singapore Dec 5 /
// Longyan Dec 7 blank-days defect).
//
// The defect: pick() chains stops within profile.maxLegKm (1.0 km
// base profile) of the current position and has NO fallback. On a
// thin/partial destination pack the reachable pool starves —
// Singapore had exactly 2 candidates within 1 km of the anchor, day
// 1 took both, days 2-4 were emitted blank; Longyan's 18-candidate
// pack left days 2-5 blank. Final validation has no empty-day
// floor, so the blank days passed.
//
// The fix (one mechanism): when no eligible candidate is within
// maxLegKm, progressively widen the allowed leg distance (doubling
// steps from maxLegKm, capped at 16 km) and pick the nearest
// eligible candidate at the first step that yields one. Every other
// eligibility rule (used ledger, name ledger, anti-clustering,
// kind/slot rules, hours, day end) still applies at every step;
// widening changes ONLY the distance gate. A dense pool never
// triggers widening and must behave exactly as before. A genuinely
// exhausted pool stays blank — nothing is invented.
//
// PROOF STANDARD (Junel 2026-11-20: no weak code): this script must
// FAIL on the unfixed solver and PASS on the fixed solver.
// - §A (starved pool) fails on unfixed code: days after the near
//   pair is consumed come back with zero stops.
// - §B (nearest at first widened step) fails on unfixed code: the
//   far candidates are unreachable, so the first stop differs.
// - §C (name ledger still binds at widened steps) fails on unfixed
//   code: the distinct far place is never reached.
// - §D (dense pool) passes either way: it pins current behaviour
//   byte-for-byte at the stop-sequence level so the fallback can
//   never change a healthy solve.
// - §E (exhausted / beyond-cap) passes either way: blank stays
//   blank, no repeats, no invented picks.
//
// Fixture rows only; no network, no production data, no secrets.
//
// Run: node --experimental-strip-types --import ./scripts/roamly-test-register.mjs scripts/roamly-solver-starvation-checks.mjs
import assert from "node:assert/strict";

const { solveTrip } = await import("../lib/roamly/engine/solver.ts");

let count = 0;
function ok(value, label) {
  count += 1;
  assert.ok(value, label);
}
function eq(actual, expected, label) {
  count += 1;
  assert.deepStrictEqual(actual, expected, `${label}\n  GOT:  ${JSON.stringify(actual)}\n  WANT: ${JSON.stringify(expected)}`);
}

const BASE = { lat: 45.0, lon: -64.0 };
const DATES = ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"];
// Offset in km east/north of base -> lat/lon (1 deg lat ~111.195 km;
// 1 deg lon ~78.85 km at lat 45).
const posKm = (eastKm, northKm) => ({
  lat: BASE.lat + northKm / 111.195,
  lon: BASE.lon + eastKm / 78.85
});
const sight = (key, name, kind, eastKm, northKm) => ({
  key, name, kind, pos: posKm(eastKm, northKm), hoursRaw: null, tags: {}, url: ""
});
const polar = (key, name, kind, radiusKm, angleDeg) => {
  const rad = (angleDeg * Math.PI) / 180;
  return sight(key, name, kind, radiusKm * Math.cos(rad), radiusKm * Math.sin(rad));
};
const food = (key, name, eastKm, northKm) => ({
  key, name, kind: "restaurant", pos: posKm(eastKm, northKm), hoursRaw: null, tags: {}, url: ""
});

function pack(sights, foods = [food("food-near", "Near Eatery", 0.05, 0.05)]) {
  return {
    destination: "Starve City", country: "Testland", center: BASE,
    counts: { total: sights.length + foods.length, sights: sights.length, foods: foods.length, stays: 0, transport: 0 },
    stays: [], sights, excursions: [], foods, transport: [],
    weather: DATES.map((date) => ({ date, tMax: 12, tMin: 4, precipProb: null }))
  };
}
function spec(days = 4) {
  return {
    days, startIso: DATES[0], dates: DATES.slice(0, days), earliestMin: 540,
    restSpec: null, mustSees: [], basePos: BASE, baseName: "Starve City centre (base anchor)"
  };
}
const stopsOf = (plan) =>
  plan.days.map((day) => day.items.filter((i) => i.type === "stop").map((i) => i.name));
function assertNoRepeats(stopDays, label) {
  const flat = stopDays.flat();
  eq(new Set(flat).size, flat.length, `${label}: no stop name repeats across days`);
}

/* ---------------- §A — starved pool: no blank days ---------------- */
{
  // Singapore shape: exactly 2 candidates within 1 km of the anchor;
  // the rest of the pool sits 3-6.5 km out in every direction.
  const kinds = ["museum", "park", "attraction", "gallery", "historic", "viewpoint", "market", "venue"];
  const far = Array.from({ length: 16 }, (_, i) =>
    polar(`far-${i}`, `Far ${kinds[i % kinds.length]} ${Math.floor(i / kinds.length) + 1}`,
      kinds[i % kinds.length], 3 + (i % 6) * 0.7, i * 137.5));
  const sights = [
    sight("near-museum", "Near Museum", "museum", 0, 0.45),
    sight("near-park", "Near Park", "park", 0, -0.45),
    ...far
  ];
  const plan = solveTrip(pack(sights), spec(4));
  const stopDays = stopsOf(plan);
  console.log("starved-pool stops:", JSON.stringify(stopDays));
  stopDays.forEach((stops, i) =>
    ok(stops.length >= 1, `starved pool: day ${i + 1} must have at least one stop (got ${stops.length})`));
  ok(stopDays.flat().length > 2, "starved pool: widening reaches beyond the near pair");
  assertNoRepeats(stopDays, "starved pool");
  const fixtureNames = new Set(sights.map((s) => s.name));
  ok(stopDays.flat().every((n) => fixtureNames.has(n)), "starved pool: every stop is a real fixture place");
}

/* ------------- §B — nearest eligible at first widened step ------------- */
{
  // First slot wants museum/market/attraction. Nothing eligible is
  // within 1 km (the near park is the wrong kind for the slot), so
  // the gate widens 1 -> 2 -> 4 km. At 4 km both the attraction
  // (3.0 km) and the museum (3.8 km) are eligible; the NEAREST one
  // wins even though museum outranks attraction in a dense pool.
  const sights = [
    sight("near-park", "Near Park", "park", 0, 0.5),
    sight("far-attraction", "Far Attraction", "attraction", 3.0, 0),
    sight("far-museum", "Far Museum", "museum", 3.8, 0)
  ];
  const plan = solveTrip(pack(sights), spec(1));
  const stopDays = stopsOf(plan);
  console.log("nearest-widened stops:", JSON.stringify(stopDays));
  eq(stopDays[0][0], "Far Attraction", "widened pick is the nearest eligible candidate at the first yielding step");
}

/* ------------- §C — name ledger still binds when widened ------------- */
{
  // The far twin shares the near museum's name: the GATE-1B name
  // ledger must refuse it at every widened step, and the distinct
  // far attraction is picked instead. Widening relaxes distance
  // only — never eligibility.
  const sights = [
    sight("near-twin", "Twin Museum", "museum", 0, 0.4),
    sight("near-park", "Near Park", "park", 0, -0.4),
    sight("far-twin", "Twin Museum", "museum", 3.0, 0),
    sight("far-distinct", "Distinct Attraction", "attraction", 3.6, 0)
  ];
  const plan = solveTrip(pack(sights), spec(1));
  const stopDays = stopsOf(plan);
  console.log("name-ledger stops:", JSON.stringify(stopDays));
  eq(stopDays.flat().filter((n) => n === "Twin Museum").length, 1,
    "same-name far twin is never scheduled, even widened");
  ok(stopDays.flat().includes("Distinct Attraction"),
    "distinct far place is reached by widening");
  assertNoRepeats(stopDays, "name ledger");
}

/* ------------- §D — dense pool: behaviour unchanged ------------- */
{
  // Every candidate within 1 km of base and chainable: widening
  // never triggers, so the stop sequence must be exactly what the
  // unfixed solver produces (rank first, then distance, then name).
  const sights = [
    sight("museum-a", "Museum A", "museum", 0.2, 0),
    sight("museum-b", "Museum B", "museum", -0.3, 0.2),
    sight("museum-c", "Museum C", "museum", 0.1, -0.4),
    sight("market-a", "Market A", "market", 0.5, 0.2),
    sight("attraction-a", "Attraction A", "attraction", -0.2, -0.3),
    sight("attraction-b", "Attraction B", "attraction", 0.6, -0.2),
    sight("gallery-a", "Gallery A", "gallery", 0.35, 0.35),
    sight("gallery-b", "Gallery B", "gallery", -0.45, -0.1),
    sight("park-a", "Park A", "park", 0, 0.55),
    sight("park-b", "Park B", "park", -0.55, 0.35),
    sight("park-c", "Park C", "park", 0.55, -0.45),
    sight("historic-a", "Historic A", "historic", -0.1, 0.65),
    sight("viewpoint-a", "Viewpoint A", "viewpoint", 0.7, 0.1),
    sight("venue-a", "Venue A", "venue", -0.65, -0.35)
  ];
  const foods = [food("food-1", "Eatery One", 0.05, 0.05), food("food-2", "Eatery Two", -0.05, -0.05)];
  const plan = solveTrip(pack(sights, foods), spec(2));
  const stopDays = stopsOf(plan);
  console.log("dense-pool stops:", JSON.stringify(stopDays));
  eq(stopDays, [
    ["Museum A", "Gallery A", "Museum B", "Park B"],
    ["Museum C", "Gallery B", "Attraction A", "Park C"]
  ], "dense pool stop sequence is identical to unfixed behaviour");
  assertNoRepeats(stopDays, "dense pool");
}

/* ------------- §E — exhausted / beyond cap: blank stays blank ------------- */
{
  // Only the near pair exists: later days stay blank, nothing is
  // repeated or invented to fill them.
  const sights = [
    sight("near-museum", "Near Museum", "museum", 0, 0.45),
    sight("near-park", "Near Park", "park", 0, -0.45)
  ];
  const plan = solveTrip(pack(sights), spec(4));
  const stopDays = stopsOf(plan);
  console.log("exhausted-pool stops:", JSON.stringify(stopDays));
  eq(stopDays.flat().sort(), ["Near Museum", "Near Park"],
    "exhausted pool schedules only the real places, once each");
  ok(stopDays.slice(1).every((s) => s.length === 0),
    "exhausted pool: later days stay honestly blank");
  assertNoRepeats(stopDays, "exhausted pool");

  // Beyond the 16 km cap: never reached, day stays blank.
  const beyond = solveTrip(pack([sight("too-far", "Too Far Museum", "museum", 20, 0)]), spec(2));
  const beyondStops = stopsOf(beyond);
  console.log("beyond-cap stops:", JSON.stringify(beyondStops));
  eq(beyondStops.flat(), [], "candidate beyond the widening cap is never picked");
}

console.log(`solver-starvation: all ${count} checks passed`);
