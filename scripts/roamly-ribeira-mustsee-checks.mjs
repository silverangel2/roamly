// Ribeira must-see checks (2026-12-11, Porto pack-ready proof run —
// daily-test-runs/2026-12-11-pack-ready-proof). The request asked to
// "include a visit to Livraria Lello and a slow walk along the
// Ribeira riverside please". Lello scheduled; Ribeira never appeared
// and no honest gap was named — instead "Walking is Measuring" was
// a day-1 must-do. Root cause, pinned here: extraction carried BOTH
// asks, but mustSeeRequirement treated the generic activity noun
// "walk" as the whole requirement and discarded the proper-name
// anchor, and the solver adds required patterns to its needles — so
// any candidate whose name contains "walk" satisfied the ask, while
// a Ribeira-named candidate without "walk" in its name was rejected
// as related-only. An activity noun (walk/tour) naming HOW a named
// place is experienced must anchor on the place's own name, exactly
// like the pure named-place ask (Versailles, 2026-11-08); typed
// experience/kind nouns (gondola, ferry, museum) keep governing.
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

const PORTO_REQUEST =
  "We are a couple in our thirties for a relaxed five day break. Please keep every day gentle, with no starts before nine and one full rest afternoon in the middle. We need a building with an elevator and step free routes wherever possible. I am vegetarian and my partner cannot eat nuts, so please favor restaurants with clear allergen labels. Keep the total budget under one thousand four hundred dollars, avoid long walks between stops, and also include a visit to Livraria Lello and a slow walk along the Ribeira riverside please. We prefer small family run places over big chains whenever there is a choice.";

function cand(key, name, kind, lat, lon) {
  return { key, name, kind, pos: { lat, lon }, hoursRaw: null, tags: {}, url: "", google: null };
}
function portoPack(withRibeira) {
  const sights = [
    cand("node/201", "Livraria Lello & Irmão", "library", 41.1469, -8.6148),
    // The production thief: "walk" inside "Walking" satisfied the
    // Ribeira ask and it shipped as a day-1 must-do.
    cand("node/202", "Walking is Measuring", "museum", 41.15, -8.61),
    cand("node/203", "Museu dos Clérigos", "museum", 41.1457, -8.6149),
    cand("node/204", "SBN Galeria", "gallery", 41.147, -8.613),
    cand("node/205", "Neonia", "museum", 41.148, -8.612),
    cand("node/206", "Leica Gallery Porto", "gallery", 41.149, -8.615),
    cand("node/207", "Casa da Câmara", "museum", 41.151, -8.611),
    cand("node/208", "Banco de Materiais", "museum", 41.144, -8.617)
  ];
  if (withRibeira) sights.push(cand("node/209", "Cais da Ribeira", "viewpoint", 41.1406, -8.6131));
  return {
    destination: "Porto",
    country: "Portugal",
    center: { lat: 41.1579, lon: -8.6291 },
    counts: { total: sights.length + 2, sights: sights.length, foods: 1, stays: 1, transport: 0 },
    stays: [cand("node/200", "One Shot Aliados Goldsmith 12", "stay", 41.1485, -8.6113)],
    sights,
    excursions: [],
    foods: [cand("node/220", "O Macrobiótico", "restaurant", 41.1475, -8.6125)],
    transport: [],
    weather: []
  };
}
function solvePorto(pack, mustSees) {
  return solveTrip(pack, {
    days: 5,
    startIso: "2026-12-14",
    dates: ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"],
    earliestMin: 540,
    restSpec: { type: "afternoon", text: "one full rest afternoon in the middle" },
    mustSees,
    basePos: { lat: 41.1485, lon: -8.6113 },
    baseName: "One Shot Aliados Goldsmith 12",
    calendar: null
  });
}

/* ---- extraction was never the loss ------------------------------ */
{
  const extracted = extractConstraints(PORTO_REQUEST);
  eq((extracted.placeItems || []).join(" | "), "a visit to Livraria Lello | a slow walk along the Ribeira riverside",
    "extraction carries both Porto asks");
}

/* ---- the requirement anchors on the named place ----------------- */
{
  const req = mustSeeRequirement("a slow walk along the Ribeira riverside");
  eq(req.patterns.join(","), "ribeira", "the Ribeira walk anchors on Ribeira, not on the activity noun walk");
  eq(req.kinds.length, 0, "the anchor is a name test, never a kind test");
  eq(req.nameAnchor, true, "the Ribeira walk is a name-anchor ask");

  const tour = mustSeeRequirement("a guided tour of the Colosseum");
  eq(tour.patterns.join(","), "colosseum", "a tour OF a named place anchors on that place");
  eq(tour.nameAnchor, true, "the Colosseum tour is a name-anchor ask");
}

/* ---- with a Ribeira candidate, the ask is built as itself ------- */
{
  const extracted = extractConstraints(PORTO_REQUEST);
  const pack = portoPack(true);
  const mustSees = deriveMustSees({ specialNotes: PORTO_REQUEST }, extracted, pack);
  const ribeira = mustSees.find((m) => /Ribeira/.test(m.label));
  ok(ribeira, "the Ribeira ask derives into a must-see");
  eq((ribeira.requiredPatterns || []).join(","), "ribeira", "the derived must-see carries the Ribeira anchor");
  const result = solvePorto(pack, mustSees);
  const r = result.mustSeeResults.find((x) => x.id === ribeira.id);
  eq(r.status, "scheduled", "with a Ribeira place in the data the ask schedules");
  eq(r.item, "Cais da Ribeira", "the scheduled item is the Ribeira place itself, not a walk-named thief");
  const lello = result.mustSeeResults.find((x) => /Lello/.test(x.label));
  eq(lello.status, "scheduled", "the Lello visit still schedules");
  eq(lello.item, "Livraria Lello & Irmão", "the Lello match is Lello itself");
}

/* ---- without one, honestly UNMET and named — never substituted -- */
{
  const extracted = extractConstraints(PORTO_REQUEST);
  const pack = portoPack(false);
  const mustSees = deriveMustSees({ specialNotes: PORTO_REQUEST }, extracted, pack);
  const ribeira = mustSees.find((m) => /Ribeira/.test(m.label));
  const result = solvePorto(pack, mustSees);
  const r = result.mustSeeResults.find((x) => x.id === ribeira.id);
  eq(r.status, "unmet", "with no Ribeira place in the data the ask is UNMET, not silently substituted");
  ok(
    !result.mustSeeResults.some((x) => x.item === "Walking is Measuring" && x.id === ribeira.id),
    "the walk-named thief no longer satisfies the Ribeira ask"
  );
  const miss = namedMustSeeMiss(ribeira.label, "Porto");
  ok(/Ribeira/.test(miss) && /no verified match/.test(miss), "the named-miss sentence names Ribeira for the day words");
}

/* ---- generality: an invented named walk obeys the same law ------ */
{
  const label = "a slow walk along the Halloway riverside";
  const req = mustSeeRequirement(label);
  eq(req.patterns.join(","), "halloway", "generality: an invented named walk anchors on its own name");
  const pack = portoPack(false);
  pack.sights.push(cand("node/210", "Halloway Quay", "viewpoint", 41.141, -8.614));
  const result = solvePorto(pack, [
    { id: "ms-x", label, patterns: [label, "halloway riverside", "halloway"], requiredPatterns: req.patterns, requiredKinds: req.kinds, requiredNameAnchor: true }
  ]);
  eq(result.mustSeeResults[0].status, "scheduled", "generality: the invented named walk schedules");
  eq(result.mustSeeResults[0].item, "Halloway Quay", "generality: it schedules the named place, not the walk-named thief");
}

/* ---- non-regression: every other requirement shape unchanged ---- */
{
  // No proper name: a waterside scene ask (Brussels, 2026-12-12 —
  // this pin previously expected [harbour,walk], the exact shape
  // that dropped "riverside", kept the walk thief pattern, and
  // rejected Brussels' canal quays; see roamly-riverside-scene-checks).
  eq(mustSeeRequirement("a riverside or harbour walk in the morning").patterns.join(","),
    "harbour,harbor,canal,quay,quai",
    "an unnamed riverside walk is a waterside scene requirement, never the activity noun");
  eq(mustSeeRequirement("a walking tour").patterns.join(","), "tour",
    "an unnamed walking tour keeps its head noun");
  // Typed experience/kind nouns still govern over proper context
  // (Banff gondola, Halifax ferry, Louvre museum day).
  eq(mustSeeRequirement("the gondola ride up Sulphur Mountain").patterns.join(","), "gondola",
    "the gondola ask still requires the gondola, not the mountain");
  eq(mustSeeRequirement("one harbour ferry ride").patterns.join(","), "ferry",
    "the ferry ask still requires the ferry, not the harbour");
  eq(mustSeeRequirement("one full museum day at the Louvre").patterns.join(","), "museum",
    "the museum day still requires a museum");
  // A place-kind head noun beside a proper name is untouched by
  // this change (its own layer, not silently widened here).
  eq(mustSeeRequirement("a morning at Senso-ji temple in Asakusa").patterns.join(","), "temple",
    "a temple ask is unchanged by the activity-noun fix");
  // Pure named-place anchor unchanged (Versailles).
  eq(mustSeeRequirement("a day trip to Versailles if it fits the plan").patterns.join(","), "versailles",
    "the pure named-place anchor is unchanged");
}

console.log(`RIBEIRA-MUSTSEE CHECKS: ${count}/${count} PASS`);
