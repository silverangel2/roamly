// Riverside-scene must-see checks (2026-12-12, Brussels daily test —
// daily-test-runs/2026-12-12; same wording family as Dublin
// 2026-12-09). The request asked to "include an afternoon at the
// city's main museum and a riverside or harbour walk in the morning
// please". No riverside/harbour/canal walk was scheduled; an honest
// gap WAS named. Root cause, pinned here: extraction carried the
// ask, but mustSeeRequirement derived patterns [harbour, walk] —
// "riverside" was not a head noun at all, so it was dropped; the
// activity noun "walk" stayed as a satisfying pattern (the
// "Walking is Measuring" thief shape from Porto, 2026-12-11); and
// no waterside synonym (canal, quay, quai, river) could satisfy, so
// Brussels' real canal quays ("Quai des Péniches", ferry-kind in
// the pack) were rejected as related-only. A riverside/harbour ask
// names a SCENE, not a name: any candidate naming a waterside
// place fulfils it, and the activity noun (walk/tour — HOW it is
// experienced) never satisfies it on its own when a place/scene
// noun is present. Typed kinds (ferry, museum, gondola) still
// govern; the PR #147 named-place anchor is unchanged.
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

const BRUSSELS_REQUEST =
  "We are a couple traveling with our two kids, aged four and nine for a relaxed four day break. Please keep every day gentle, with no starts before nine and one slow morning with nothing booked at all. We need a room on a low floor with an elevator in the building and as few stairs as possible. I cannot eat shellfish and my partner is lactose intolerant, so please favor restaurants with clear allergen labels. Keep the total budget under one thousand two hundred fifty dollars, avoid long walks between stops, and also include an afternoon at the city's main museum and a riverside or harbour walk in the morning please. We prefer small family run places over big chains whenever there is a choice.";

const DUBLIN_REQUEST =
  "We are a couple in our thirties for a relaxed four day break. Please keep every day gentle, with no starts before ten and one full rest afternoon in the middle. We need a building with an elevator and step free routes wherever possible. I am vegetarian and my partner cannot eat nuts, so please favor restaurants with clear allergen labels. Keep the total budget under one thousand seven hundred dollars, avoid long walks between stops, and also include a visit to Trinity College and a riverside or harbour walk in the morning please. We prefer small family run places over big chains whenever there is a choice.";

function cand(key, name, kind, lat, lon) {
  return { key, name, kind, pos: { lat, lon }, hoursRaw: null, tags: {}, url: "", google: null };
}
function brusselsPack(withQuay) {
  const sights = [
    cand("node/301", "Agora", "venue", 50.845, 4.352),
    // The thief shape: "walk" inside "Walking" must never satisfy
    // a riverside scene ask.
    cand("node/302", "Walking is Measuring", "museum", 50.846, 4.353),
    cand("node/303", "La Bellone", "venue", 50.848, 4.345),
    cand("node/304", "Maison poème", "venue", 50.842, 4.35),
    cand("node/305", "Brussels Art Melting Pot", "gallery", 50.855, 4.36)
  ];
  const transport = withQuay
    ? [cand("way/401", "Quai des Péniches - Akenkaai", "ferry", 50.857, 4.345)]
    : [];
  return {
    destination: "Brussels",
    country: "Belgium",
    center: { lat: 50.85045, lon: 4.34878 },
    counts: { total: sights.length + transport.length + 2, sights: sights.length, foods: 1, stays: 1, transport: transport.length },
    stays: [cand("node/300", "Fondation Universitaire", "stay", 50.844, 4.36)],
    sights,
    excursions: [],
    foods: [cand("node/320", "The Sister Brussels Café", "restaurant", 50.847, 4.352)],
    transport,
    weather: []
  };
}
function solveBrussels(pack, mustSees) {
  return solveTrip(pack, {
    days: 4,
    startIso: "2026-12-14",
    dates: ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"],
    earliestMin: 540,
    restSpec: { type: "morning", text: "one slow morning with nothing booked" },
    mustSees,
    basePos: { lat: 50.844, lon: 4.36 },
    baseName: "Fondation Universitaire",
    calendar: null
  });
}

/* ---- extraction was never the loss ------------------------------ */
{
  const extracted = extractConstraints(BRUSSELS_REQUEST);
  eq((extracted.placeItems || []).join(" | "),
    "an afternoon at the city's main museum | a riverside or harbour walk in the morning",
    "extraction carries both Brussels asks");
}

/* ---- the requirement is the waterside scene, never the walk ----- */
{
  const req = mustSeeRequirement("a riverside or harbour walk in the morning");
  ok(!req.patterns.includes("riverside"), "riverside triggers the scene but is never a candidate pattern (venue-name word)");
  ok(req.patterns.includes("harbour"), "harbour stays a requirement pattern");
  ok(req.patterns.includes("canal"), "canal-named waterside places can satisfy a riverside ask");
  ok(req.patterns.includes("quai"), "quai-named waterside places can satisfy a riverside ask");
  ok(!req.patterns.includes("walk"), "the activity noun walk never satisfies a scene ask");
  eq(req.kinds.length, 0, "the scene requirement is a name test, never a kind test");
  ok(!req.nameAnchor, "a scene ask is not a name-anchor ask");

  const dublin = extractConstraints(DUBLIN_REQUEST);
  const label = (dublin.placeItems || []).find((p) => /riverside/.test(p));
  ok(label, "Dublin wording extracts the riverside ask");
  const dreq = mustSeeRequirement(label);
  ok(dreq.patterns.includes("quai") && !dreq.patterns.includes("walk"),
    "Dublin variant derives the same scene requirement");
}

/* ---- with a canal quay in the data, the ask is built ------------ */
{
  const extracted = extractConstraints(BRUSSELS_REQUEST);
  const pack = brusselsPack(true);
  const mustSees = deriveMustSees({ specialNotes: BRUSSELS_REQUEST }, extracted, pack);
  const river = mustSees.find((m) => /riverside/.test(m.label));
  ok(river, "the riverside ask derives into a must-see");
  const result = solveBrussels(pack, mustSees);
  const r = result.mustSeeResults.find((x) => x.id === river.id);
  eq(r.status, "scheduled", "with a canal quay in the data the riverside ask schedules");
  eq(r.item, "Quai des Péniches - Akenkaai", "the scheduled item is the canal quay itself, not a walk-named thief");
}

/* ---- without one, honestly UNMET — never the thief -------------- */
{
  const extracted = extractConstraints(BRUSSELS_REQUEST);
  const pack = brusselsPack(false);
  const mustSees = deriveMustSees({ specialNotes: BRUSSELS_REQUEST }, extracted, pack);
  const river = mustSees.find((m) => /riverside/.test(m.label));
  const result = solveBrussels(pack, mustSees);
  const r = result.mustSeeResults.find((x) => x.id === river.id);
  eq(r.status, "unmet", "with no waterside place in the data the ask is UNMET, not silently substituted");
  ok(
    !result.mustSeeResults.some((x) => x.item === "Walking is Measuring" && x.id === river.id),
    "the walk-named thief does not satisfy the riverside ask"
  );
  const miss = namedMustSeeMiss(river.label, "Brussels");
  ok(/riverside/.test(miss) && /no verified match/.test(miss), "the named-miss sentence names the riverside ask for the day words");
}

/* ---- non-regression pins ---------------------------------------- */
{
  const museum = mustSeeRequirement("an afternoon at the city's main museum");
  eq(museum.patterns.join(","), "museum", "typed museum ask unchanged");
  eq(museum.kinds.join(","), "museum", "typed museum kind unchanged");

  const ferry = mustSeeRequirement("one harbour ferry ride");
  eq(ferry.patterns.join(","), "ferry", "Halifax rule: typed ferry still governs over harbour modifier");
  eq(ferry.kinds.join(","), "ferry", "typed ferry kind unchanged");

  const ribeira = mustSeeRequirement("a slow walk along the Ribeira riverside");
  eq(ribeira.patterns.join(","), "ribeira", "PR #147: named-place walk still anchors on the name");
  eq(ribeira.nameAnchor, true, "PR #147: name-anchor shape unchanged");

  const garden = mustSeeRequirement("a garden walk");
  eq(garden.patterns.join(","), "garden", "activity noun drops when a place noun names the ask");

  const bareWalk = mustSeeRequirement("a morning walk");
  eq(bareWalk.patterns.join(","), "walk", "a bare unnamed walk keeps the activity requirement, unchanged");

  const canal = mustSeeRequirement("a canal tour");
  ok(canal.patterns.includes("canal") && !canal.patterns.includes("tour"),
    "a canal tour asks for the canal, not any tour");
}

console.log(`riverside-scene checks: ${count} assertions passed`);
