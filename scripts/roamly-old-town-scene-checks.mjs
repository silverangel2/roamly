// Old-town-scene must-see checks (2026-12-14, Ottawa daily test —
// daily-test-runs/2026-12-14). The request asked to "include a
// riverside or harbour walk in the morning and a slow walk through
// the old town please". The riverside ask scheduled the Rideau
// Canal; the old-town ask was silently satisfied by "Mackay Walk"
// (must_do, day 1) and no honest gap was named. Root cause, pinned
// here: extraction carried the ask, but mustSeeRequirement derived
// patterns [walk] — neither "old" nor "town" is a head noun, so
// the historic-core scene was dropped and the activity noun stayed
// as a satisfying pattern (the Porto "Walking is Measuring" thief
// shape, 2026-12-11; the Brussels [harbour, walk] shape,
// 2026-12-12). Ottawa's pack carries no old-town-named place
// (Byward Market is the historic core, but its name does not say
// so), so the honest outcome there is a named unmet — never a
// walk-named substitute. An old-town ask names a SCENE, like the
// waterside ask: any candidate naming a historic core — "old
// town" itself or its standing foreign equivalents (Altstadt,
// vieille ville, casco antiguo, ...) — fulfils it, and the
// activity noun (walk/tour — HOW it is experienced) never
// satisfies it on its own. Typed kinds still govern; the PR #147
// named-place anchor is unchanged.
import assert from "node:assert/strict";
import { extractConstraints, mustSeeRequirement, namedMustSeeMiss } from "@/lib/roamly/engine/understand.ts";
import { deriveMustSees } from "@/lib/roamly/engine/generate.ts";
import { solveTrip } from "@/lib/roamly/engine/solver.ts";

let count = 0;
function eq(actual, expected, label) {
  count += 1;
  assert.equal(actual, expected, `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
}
function ok(value, label) {
  count += 1;
  assert.ok(value, label);
}

const OTTAWA_REQUEST =
  "We are two friends in our twenties for a relaxed three day break. Please keep every day gentle, with no starts before ten and one slow morning with nothing booked at all. We need a ground floor room or a building with an elevator and quiet streets at night. My partner is gluten free and I am dairy free, so please favor restaurants that label menus clearly. Keep the total budget under one thousand five hundred fifty dollars, avoid long walks between stops, and also include a riverside or harbour walk in the morning and a slow walk through the old town please.";

function cand(key, name, kind, lat, lon) {
  return { key, name, kind, pos: { lat, lon }, hoursRaw: null, tags: {}, url: "", google: null };
}
// Real names from Ottawa's serving pack (packv-ee929f4c378ca5f5,
// 71 candidates): the thief, the historic core that does not say
// so, and the waterside place the sibling ask scheduled.
function ottawaPack(withOldTown) {
  const sights = [
    cand("node/5991239686", "Mackay Walk", "attraction", 45.444, -75.690),
    cand("node/102", "Bytown Museum", "museum", 45.429, -75.697),
    cand("node/103", "Rideau Canal", "attraction", 45.425, -75.694),
    cand("node/104", "National War Memorial", "attraction", 45.424, -75.695),
    cand("node/105", "Byward Market", "market", 45.429, -75.692)
  ];
  if (withOldTown) sights.push(cand("way/201", "Old Town", "attraction", 45.430, -75.693));
  return {
    destination: "Ottawa",
    country: "Canada",
    center: { lat: 45.4215, lon: -75.6972 },
    counts: { total: sights.length + 2, sights: sights.length, foods: 1, stays: 1, transport: 0 },
    stays: [cand("node/300", "Courtyard", "stay", 45.423, -75.692)],
    sights,
    excursions: [],
    foods: [cand("node/320", "The Scone Witch", "restaurant", 45.424, -75.693)],
    transport: [],
    weather: []
  };
}
function solveOttawa(pack, mustSees) {
  return solveTrip(pack, {
    days: 3,
    startIso: "2026-12-15",
    dates: ["2026-12-15", "2026-12-16", "2026-12-17"],
    earliestMin: 600,
    restSpec: { type: "morning", text: "one slow morning with nothing booked" },
    mustSees,
    basePos: { lat: 45.423, lon: -75.692 },
    baseName: "Courtyard",
    calendar: null
  });
}

/* ---- extraction was never the loss ------------------------------ */
{
  const extracted = extractConstraints(OTTAWA_REQUEST);
  eq((extracted.placeItems || []).join(" | "),
    "a riverside or harbour walk in the morning | a slow walk through the old town",
    "extraction carries both Ottawa asks");
}

/* ---- the requirement is the historic-core scene, never the walk - */
{
  const req = mustSeeRequirement("a slow walk through the old town");
  ok(req.patterns.includes("old town"), "old town is a requirement pattern");
  ok(!req.patterns.includes("walk"), "the activity noun walk never satisfies a scene ask");
  ok(req.patterns.includes("altstadt"), "Altstadt-named historic cores can satisfy an old-town ask");
  ok(req.patterns.includes("vieille ville"), "vieille ville historic cores can satisfy an old-town ask");
  ok(req.patterns.includes("casco antiguo"), "casco antiguo historic cores can satisfy an old-town ask");
  eq(req.kinds.length, 0, "the scene requirement is a name test, never a kind test");
  ok(!req.nameAnchor, "a scene ask is not a name-anchor ask");

  const historic = mustSeeRequirement("a walk through the historic district");
  ok(historic.patterns.includes("old town") && !historic.patterns.includes("walk"),
    "a historic-district ask derives the same scene requirement");
}

/* ---- with an old-town place in the data, the ask is built ------- */
{
  const extracted = extractConstraints(OTTAWA_REQUEST);
  const pack = ottawaPack(true);
  const mustSees = deriveMustSees({ specialNotes: OTTAWA_REQUEST }, extracted, pack);
  const oldTown = mustSees.find((m) => /old town/.test(m.label));
  ok(oldTown, "the old-town ask derives into a must-see");
  const result = solveOttawa(pack, mustSees);
  const r = result.mustSeeResults.find((x) => x.id === oldTown.id);
  eq(r.status, "scheduled", "with an old-town place in the data the ask schedules");
  eq(r.item, "Old Town", "the scheduled item is the old town itself, not a walk-named thief");
}

/* ---- without one, honestly UNMET — never the thief -------------- */
{
  const extracted = extractConstraints(OTTAWA_REQUEST);
  const pack = ottawaPack(false);
  const mustSees = deriveMustSees({ specialNotes: OTTAWA_REQUEST }, extracted, pack);
  const oldTown = mustSees.find((m) => /old town/.test(m.label));
  const result = solveOttawa(pack, mustSees);
  const r = result.mustSeeResults.find((x) => x.id === oldTown.id);
  eq(r.status, "unmet", "with no old-town place in the data the ask is UNMET, not silently substituted");
  ok(
    !result.mustSeeResults.some((x) => x.item === "Mackay Walk" && x.id === oldTown.id),
    "the walk-named thief does not satisfy the old-town ask"
  );
  const miss = namedMustSeeMiss(oldTown.label, "Ottawa");
  ok(/old town/.test(miss) && /no verified match/.test(miss), "the named-miss sentence names the old-town ask for the day words");
}

/* ---- non-regression pins ---------------------------------------- */
{
  const bareWalk = mustSeeRequirement("a morning walk");
  eq(bareWalk.patterns.join(","), "walk", "a bare unnamed walk keeps the activity requirement, unchanged");

  const ribeira = mustSeeRequirement("a slow walk along the Ribeira riverside");
  eq(ribeira.patterns.join(","), "ribeira", "PR #147: named-place walk still anchors on the name");
  eq(ribeira.nameAnchor, true, "PR #147: name-anchor shape unchanged");

  const riverside = mustSeeRequirement("a riverside or harbour walk in the morning");
  ok(riverside.patterns.includes("canal") && !riverside.patterns.includes("walk"),
    "PR #149: waterside scene requirement unchanged");

  const museum = mustSeeRequirement("an afternoon at the city's main museum");
  eq(museum.patterns.join(","), "museum", "typed museum ask unchanged");

  const garden = mustSeeRequirement("a garden walk");
  eq(garden.patterns.join(","), "garden", "activity noun drops when a place noun names the ask");
}

console.log(`old-town-scene checks: ${count} assertions passed`);
