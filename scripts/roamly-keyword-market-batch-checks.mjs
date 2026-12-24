// Keyword-market batch-stability checks (2026-12-24, golden suite
// 2026-12-23/24). The golden request asks to "include one museum
// morning and a visit to a local food market please". Extraction
// and the head-noun requirement were never the defect: the label
// derives patterns [market] / kinds [market], and a single clean
// solve over the serving pack force-places a real market (Banff:
// The Banff Farmers Market; Calgary: Inglewood Night Market;
// Halifax: JMJ Food Market; Ottawa: Ottawa Flower Market; Quebec
// City: Marché Local ULaval — all day 3). The loss happens in the
// day-batch stage: each batch re-solves the WHOLE trip with the
// completed days' items as priors and keeps only its own day. In
// the batch-2/3 re-solves the priors free room on day 1, so the
// market force-places on day 1 — a discarded day — and the kept
// days never carry it. Assembly reconciliation then names an
// honest gap for a market the pack plainly holds (Banff/Halifax/
// Ottawa/Quebec City), or a kind=market misnomer satisfies it by
// kind alone (Calgary kept "Extreme Pita"). Edmonton is the
// honest exception: its serving pack carries zero market-kind
// candidates, so the named gap there is correct and must stay.
// Fix: batch re-solves pin each must-see to the day the clean
// (no-priors) solve placed it (deriveMustSeeDayPins -> the
// solver's existing mustSeeDayPins), so placement is stable
// across batches. Fixture: 277 real candidates trimmed from
// Calgary's serving pack (nearest sights/foods to the anchor +
// every market-kind row, 2026-12-24 Dell DB read); it reproduces
// the defect shape exactly (clean: market day 3; unpinned
// batches: market migrates to discarded day 1, kept days carry
// only the Extreme Pita misnomer).
import assert from "node:assert/strict";
import * as generate from "@/lib/roamly/engine/generate.ts";
import { extractConstraints, mustSeeRequirement, namedMustSeeMiss } from "@/lib/roamly/engine/understand.ts";

let count = 0;
function eq(actual, expected, label) {
  count += 1;
  assert.equal(actual, expected, `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
}
function ok(value, label) {
  count += 1;
  assert.ok(value, label);
}

const REQUEST =
  "We are a couple in our thirties for a relaxed three day city break. Please keep every day gentle, with no starts before nine and one full rest afternoon in the middle. We need a building with an elevator and transit friendly routes wherever possible. We eat halal food, so please favor places with clear halal options. Keep the total budget under one thousand five hundred dollars, avoid long walks between stops, and also include one museum morning and a visit to a local food market please. We prefer small family run places over big chains whenever there is a choice.";
const ANCHOR = { name: "Home Oil Tower", pos: { lat: 51.0455, lon: -114.0719 }, key: null, source: "scored-fallback" };
const SIGHT_KINDS = ["museum", "gallery", "attraction", "viewpoint", "park", "historic", "market", "venue"];

// [name, kind, lat, lon] — Calgary serving pack trim (see header).
const FIXTURE = [["Yasko Entertainment","venue",51.04593,-114.07021],["Devonian Gardens","park",51.04633,-114.06968],["Stephen Ave Mall","historic",51.04603,-114.07081],["Inglewood Community Association","attraction",51.04497,-114.07022],["Gallery 505","gallery",51.04562,-114.0716],["Gulf Canada Square","historic",51.04452,-114.06999],["The Alcove Centre for the Arts","gallery",51.04677,-114.06767],["Rowles & Co Ltd","gallery",51.0474,-114.06816],["The Palace Theatre","venue",51.04558,-114.06653],["Indigo Park Canada","park",51.04685,-114.07205],["Caity Hoops","attraction",51.04399,-114.06865],["AG Gardens","park",51.04735,-114.06738],["Conversation Sculpture","gallery",51.04575,-114.06628],["Embassy Nightclub","attraction",51.045,-114.07236],["Sub Rosa","attraction",51.04613,-114.0661],["High Park","park",51.0437,-114.06966],["BURST","attraction",51.04559,-114.07308],["Harley Hotchkiss Gardens","park",51.04704,-114.07259],["Music at Knox United","venue",51.04795,-114.07121],["Transformation Fine Art","gallery",51.04494,-114.06594],["Truck Gallery","gallery",51.04498,-114.06586],["PNT Calgary","attraction",51.04501,-114.0658],["Black Diamond Tattoo Studio","gallery",51.04492,-114.06553],["Calgary Folk Arts Council","venue",51.04695,-114.0656],["The Oliver Calgary","historic",51.04374,-114.07236],["Leighton Art Foundation","gallery",51.0473,-114.06557],["Making Treaty 7","venue",51.04717,-114.0653],["Gainsborough Galleries Ltd.","gallery",51.04863,-114.07117],["Calgary Courthouse No. 2","historic",51.04662,-114.07409],["Theatre Junction","venue",51.04713,-114.06502],["Stephen Lowe Art Gallery","gallery",51.04842,-114.06671],["Speakers' Spotlight","attraction",51.04275,-114.06857],["The Uptown Stage & Screen","venue",51.04607,-114.07462],["Park","park",51.04697,-114.06454],["Bijan Maysami Music","venue",51.04399,-114.0738],["Wallace Galleries Ltd","gallery",51.04878,-114.07201],["The Pioneer","attraction",51.04559,-114.0641],["Lewis Lofts","historic",51.04263,-114.06787],["Buckaroos","venue",51.04525,-114.06414],["The Metropolitan Conference Centre","attraction",51.04929,-114.06853],["Globe Cinema","venue",51.04583,-114.075],["The Garret","attraction",51.04558,-114.0639],["One Eleven Patio and Lounge","attraction",51.04626,-114.0638],["Mount Royal House","historic",51.04346,-114.0652],["Hudson Loft","historic",51.04359,-114.07394],["Metropolitan Conference Centre","attraction",51.0495,-114.06864],["It's Just Lunch","attraction",51.04766,-114.07461],["Velvet Room YYC","attraction",51.04616,-114.0754],["Soundbar - Calgary Stage & Bar","attraction",51.04608,-114.07542],["The Art Lounge","attraction",51.04608,-114.07542],["Rumur","attraction",51.04617,-114.07541],["Two Park Central","historic",51.04241,-114.07182],["628 Stage and Lounge","venue",51.0459,-114.07545],["Royal Conservatory Of Music The","venue",51.0465,-114.06328],["Hoodoo Canyon","park",51.04982,-114.06939],["London House","historic",51.04945,-114.07217],["The New Gallery","gallery",51.04666,-114.06314],["Telus Sky","historic",51.04667,-114.06314],["DJ AK","attraction",51.04532,-114.063],["Aspen Village","historic",51.04532,-114.063],["Calgary Soccer Centre","venue",51.04522,-114.06303],["Cindy Smith AEP","attraction",51.04522,-114.06303],["Leighton Art Centre, Gallery and Museum","gallery",51.04522,-114.063],["EXO Karaoke Bar","venue",51.04277,-114.06516],["Calgary House","historic",51.04681,-114.06309],["The International Apartments - Minto Apartments","historic",51.04959,-114.06654],["Calgary International Salsa Congress","attraction",51.04621,-114.06277],["Grid 5","historic",51.04886,-114.07418],["Jamieson Place","historic",51.05005,-114.06833],["Calgary Tower","historic",51.04435,-114.06311],["Screen Acting Academy of Canada","venue",51.04767,-114.06323],["Winter Garden","park",51.05012,-114.06826],["One Park Central","historic",51.04185,-114.07236],["Centennial Art Gallery","gallery",51.04438,-114.06284],["Calgary Marriott Downtown Hotel","attraction",51.04459,-114.06271],["DTS","venue",51.04292,-114.07475],["BSMT YYC","attraction",51.0438,-114.07571],["Portales at Gulbar","venue",51.0438,-114.07571],["Hazelview Properties","historic",51.04304,-114.06396],["\u5361\u5c14\u52a0\u91cc (\u827e\u4f2f\u5854\u7701)","historic",51.05,-114.06667],["True Lounge at Gerry Thomas art Gallery","gallery",51.04289,-114.07484],["Ground Zero Theatre","venue",51.04461,-114.06245],["CISV Calgary","attraction",51.04153,-114.06709],["Extreme Pita","market",51.04787,-114.06286],["Calgary Cinematheque","attraction",51.04142,-114.06712],["Modern Love","venue",51.04266,-114.07496],["Boer War Memorial Equestrian Statue","historic",51.04116,-114.07024],["Nanta Karaoke and Bar","venue",51.04817,-114.07606],["Central Memorial Park","park",51.04112,-114.07008],["The Foot Institute","attraction",51.04932,-114.06419],["Wordfest","attraction",51.0411,-114.06867],["Western Canadian Place - South","venue",51.04549,-114.07714],["Sculpture","gallery",51.04852,-114.06297],["Eau Claire Residences","historic",51.05032,-114.07276],["Burns Manor","historic",51.04118,-114.07195],["Little Mermaid Statue","historic",51.04471,-114.06179],["Otafest","attraction",51.04548,-114.06158],["Wonderland Sculpture","attraction",51.04761,-114.06207],["Gibson Fine Art","gallery",51.04275,-114.07566],["Cal-Sun Life Plaza Branch","historic",51.04961,-114.06413],["James Short Park","park",51.04916,-114.06339],["Chateau Apartments","historic",51.04849,-114.07634],["Erin English","attraction",51.04299,-114.07619],["Banger Bingo","attraction",51.04356,-114.06211],["Artpoint Gallery and Studios Society","gallery",51.04243,-114.07562],["Stride Gallery","gallery",51.04241,-114.07563],["The Bow","historic",51.04777,-114.06175],["The Erratics Indie Arts Club","gallery",51.04241,-114.07565],["Alberta Beer Festivals","attraction",51.04276,-114.0761],["Glenbow Museum","museum",51.04483,-114.06113],["The Tea House","venue",51.04091,-114.06606],["13 Avenue Park","park",51.04049,-114.06817],["Tasmanian Ballroom","attraction",51.04081,-114.06612],["The Core","venue",51.04059,-114.07212],["Life Plaza","attraction",51.047,-114.07812],["Haultain School","historic",51.0404,-114.06763],["Haultain Park","park",51.04037,-114.06759],["Kryvolap.ca","gallery",51.04411,-114.06086],["\u5361\u5c14\u52a0\u91cc\u5510\u4eba\u8857","historic",51.05083,-114.06499],["Heritage Capital Corp","park",51.04817,-114.06096],["Central Towers","historic",51.04071,-114.07381],["Arts Commons","venue",51.0453,-114.06013],["The Famous Five","historic",51.04562,-114.06008],["Jack Singer Concert Hall","venue",51.04525,-114.0601],["Commonwealth Bar & Stage","attraction",51.0436,-114.07829],["ProArts Noon Concert Series","attraction",51.04667,-114.05998],["Calgary Philharmonic Orchestra","venue",51.0453,-114.05992],["Crazy Horse Night Club","attraction",51.04027,-114.06589],["Warehouse","attraction",51.04361,-114.07841],["Blondies Cabaret","attraction",51.04394,-114.07861],["Werklund Centre","venue",51.04532,-114.05982],["Calgary Public Building","historic",51.04534,-114.05979],["The Family of Man","historic",51.04812,-114.06044],["National Music Centre","museum",51.0425,-114.06135],["EPCOR CENTRE for the Performing Arts","attraction",51.04499,-114.05984],["Honens International Piano Competition and Festival","venue",51.04119,-114.06318],["The HAT at 9th","historic",51.0443,-114.06001],["Paul Kuhn Gallery","gallery",51.0429,-114.07801],["Pearl's House","attraction",51.04959,-114.06166],["McDougall Centre","historic",51.04953,-114.07737],["Mt. Norquay, Banff","park",51.04007,-114.06573],["The Underwood Presentation Centre","historic",51.04005,-114.06573],["Broadway Centre","historic",51.03966,-114.07092],["Nexen Building, Calgary","historic",51.04639,-114.07944],["Portfolio","historic",51.04041,-114.06441],["Newzones Gallery of Contemporary Art","gallery",51.04287,-114.07832],["Home sweet Home","historic",51.0407,-114.07527],["Lil' Red Rooster","venue",51.03997,-114.06572],["Hull Estates","historic",51.04126,-114.07641],["The Birkenshaw Apartments","historic",51.04068,-114.07528],["McDougall Fountain","historic",51.04918,-114.07808],["Exd","historic",51.04158,-114.07706],["UPTEN","historic",51.04306,-114.06026],["Pure Lounge","attraction",51.04574,-114.0797],["Taste of Calgary","attraction",51.05235,-114.06908],["St Moritz Villa","historic",51.03973,-114.07302],["Cineplex","venue",51.05233,-114.06805],["Ng Tower Centre","historic",51.05116,-114.0633],["Fiestaval Latin Festival","attraction",51.04602,-114.05898],["Chinese Cultural Society","venue",51.05132,-114.06346],["Calgary Night Market","market",51.05249,-114.0689],["Sandpiper Condominium","historic",51.04199,-114.07804],["Apik Fine Art","gallery",51.05252,-114.06886],["Amaze Calgary Escape Game","attraction",51.04234,-114.0604],["Big Secret Theatre","venue",51.04543,-114.05882],["Martha Cohen Theatre","venue",51.04539,-114.0588],["Fire Exit Theatre","venue",51.04462,-114.05894],["Century Gardens","park",51.0466,-114.08027],["Engineered Air Theatre","venue",51.04459,-114.05875],["Burns Building","historic",51.04528,-114.05851],["Polo Terrace Condos","historic",51.0397,-114.06445],["Chelsea Sky's","historic",51.04308,-114.0593],["UHL Hockey Cossacks","attraction",51.04297,-114.05933],["Max Bell Theatre","venue",51.0447,-114.05848],["Chester Lake, Peter Lougheed Provincial Park","park",51.04872,-114.07961],["Webster Galleries & Avenida Framing","gallery",51.043,-114.07973],["Eau Claire Estates","historic",51.05269,-114.07238],["White Diamond Conference Center","attraction",51.05061,-114.06104],["Lougheed House","museum",51.04066,-114.07721],["Prince's Crossing","historic",51.05082,-114.07769],["Beaulieu Gardens","attraction",51.04011,-114.07636],["Evergreen Estates","historic",51.0398,-114.07591],["Armengol Statues","historic",51.04773,-114.05824],["Sundial Apartments","historic",51.04778,-114.08069],["Outlook","historic",51.05311,-114.06735],["Girolamo Raimondi Museum","museum",51.04966,-114.07951],["Calgary Public Library \u2013 John Dutton Theatre","venue",51.04713,-114.05785],["Calgary's +15 Skywalk","historic",51.04721,-114.08104],["(MOCA)  Museum Of Contemporary Art of Calgary","gallery",51.04511,-114.0576],["Chocolate Condos","historic",51.03875,-114.06574],["Neff Apartments","historic",51.04995,-114.07944],["Keynote One","historic",51.04159,-114.05965],["Bacchus 5th","venue",51.04904,-114.08035],["Prince's Island Park, Calgary","park",51.04881,-114.08052],["Sien Lok Park","park",51.0527,-114.06412],["The Carlyle","historic",51.03878,-114.06497],["The Conservatory","historic",51.03867,-114.07359],["Princeton Hall","historic",51.05302,-114.07383],["Princeton Grand Condominiums","historic",51.05302,-114.07383],["Calgary Police Service","museum",51.04646,-114.05721],["BLOX Arts Centre","attraction",51.04297,-114.08089],["Loch Gallery","gallery",51.03819,-114.0713],["BeTheChangeYYC","park",51.04638,-114.05714],["Oxford Stomp","venue",51.05245,-114.076],["Sundance","historic",51.04908,-114.0807],["Place Cam-Helene","historic",51.04176,-114.07999],["Tr\u00e9panier Baer Gallery","gallery",51.04399,-114.08153],["The D","venue",51.05143,-114.07821],["Karuta Alley Market","market",51.045,-114.05701],["River Hall YYC","venue",51.045,-114.05701],["Wonderland Statue in Calgary","gallery",51.045,-114.05701],["Encore At University District ","historic",51.045,-114.05701],["Boudoir Rouge","attraction",51.04499,-114.08195],["Chelsea House","historic",51.04001,-114.07797],["YouthLink Calgary Police Interpretive Centre","museum",51.04653,-114.05688],["Continental Towers","historic",51.04523,-114.08211],["Mark On 10th","historic",51.04377,-114.08175],["Heffel Gallery Limited","gallery",51.04998,-114.08054],["Garden Towers","historic",51.04692,-114.08222],["Liberte Eau Claire","historic",51.05095,-114.0795],["Global Drugs","market",51.06656,-114.067],["Inglewood Night Market","market",51.04026,-114.03679],["Calgary Farmers Market","market",51.01481,-114.12061],["Crossroads Farmers Market","market",51.00187,-114.04937],["Triwood Farmers\u2019 Market","market",51.08625,-114.11142],["Farmers and Makers Market Sunalta","market",51.02748,-114.10072],["Bridgeland Riverside Community Association","market",51.05197,-114.0407],["Nature's Food & Spice","market",51.0379,-113.99269],["Triple S Farm","market",51.03508,-113.99355],["Noel Festival","market",51.0374,-114.0559],["Hillhurst Sunnyside Farmers' Market","market",51.05728,-114.09269],["Sustain And Live Fresh Fruits and Vegetables","market",51.0673,-114.04324],["Wise and Wright","food",51.04588,-114.06968],["Earls Kitchen and Bar","food",51.0456,-114.06936],["Eaton Ctr - The CORE","food",51.0462,-114.0694],["Koya Japan","food",51.04552,-114.06929],["The Pink Pearl","food",51.0456,-114.06898],["Earl's Restaurant","food",51.0456,-114.06898],["Local Public Eatery","food",51.04585,-114.06875],["Bourbon St. Grill - Bankers Hall","food",51.0455,-114.06904],["Barcelona Tavern","food",51.04582,-114.06873],["OPA of Greece","food",51.04545,-114.06898],["Les Truffes Au Chocolat Inc","food",51.04551,-114.06887],["Taco Bell","food",51.04623,-114.07021],["Tiki Ming Restaurant","food",51.04629,-114.07024],["Fatburger","food",51.04538,-114.06858],["Mr. Pretzel's - Core","food",51.04625,-114.07043],["Hy's Steakhouse","food",51.04582,-114.07087],["Pink Pearl Chinese Restaurant & Lounge","food",51.04496,-114.0691],["New York Fries TD Core","food",51.04612,-114.0709],["Villa Madina","food",51.04611,-114.07092],["Sushi Shop","food",51.04611,-114.07092],["Ripe Tomato Pizza Bar","food",51.04616,-114.07097],["The CORE Food Court","food",51.04616,-114.07097],["Greek Express","food",51.04599,-114.07104],["Chocolaterie Bernard Callebaut by Cococo Chocolatiers / Bankers Hall","food",51.04478,-114.06921],["Goro and Gun","food",51.04582,-114.06761],["Barbarella Bar","food",51.04594,-114.06759],["Hoopla Donuts","food",51.04584,-114.06756],["Major Tom Bar","food",51.04633,-114.06761],["Made From Scratch","food",51.04459,-114.06946],["Caffe Trieste","food",51.04612,-114.07146],["Kogiya Korean BBQ","food",51.04457,-114.06924],["Cafe Alchemist Inc","food",51.04505,-114.06773],["The Tastemarket Canadian Kitchen by SAIT","food",51.04691,-114.07095],["Ha Long Bay Vietnamese Cuisine","food",51.04678,-114.06769],["Extreme Pita","food",51.04471,-114.07085],["Oriental Phoenix","food",51.04471,-114.07085],["Copper Branch Intact Place","food",51.04733,-114.0694],["Perfecto! Italiano","food",51.0447,-114.07102],["Fortune Place","food",51.0447,-114.07102],["Eighth Avenue Trattoria","food",51.04573,-114.07187],["Home Oil Tower","stay",51.04586,-114.06945],["Wild Mountain RV","stay",51.04645,-114.06566],["Holiday Inn & Suites Calgary South","stay",51.04645,-114.06566],["Omni Television Calgary","stay",51.04667,-114.07356],["Fairmont Palliser","stay",51.04443,-114.06497]];

function calgaryPack(rows = FIXTURE) {
  const cands = rows.map(([name, kind, lat, lon], i) => ({
    key: `fixture/${i}`, name, kind, pos: { lat, lon }, hoursRaw: null, tags: {}, url: "", google: null
  }));
  const by = (kinds) => cands.filter((c) => kinds.includes(c.kind));
  return {
    destination: "Calgary", country: "Canada", center: ANCHOR.pos,
    counts: { total: cands.length, sights: by(SIGHT_KINDS).length, foods: by(["food"]).length, stays: by(["stay"]).length, transport: 0 },
    stays: by(["stay"]), sights: by(SIGHT_KINDS), excursions: by(["falls", "lighthouse"]),
    foods: by(["food"]), transport: by(["ferry", "station"]), weather: []
  };
}

function plan(pack, extra = {}) {
  return generate.runEnginePlan({
    pack,
    payload: { specialNotes: REQUEST, startDate: "2026-12-25", destination: "Calgary" },
    totalDayCount: 3,
    anchorOverride: ANCHOR,
    ...extra
  });
}

// The day-batch stage, mirrored: batch N re-solves the whole trip
// with completed days' meals/activities as priors (and, after the
// fix, must-see day pins from the clean solve) and keeps day N.
function keptDays(pack) {
  const priorMeals = [];
  const priorActivities = [];
  const kept = [];
  for (let batch = 1; batch <= 3; batch += 1) {
    const pins =
      (priorMeals.length || priorActivities.length) && typeof generate.deriveMustSeeDayPins === "function"
        ? generate.deriveMustSeeDayPins(plan(pack).plan, batch - 1)
        : null;
    const run = plan(pack, { priorMeals: [...priorMeals], priorActivities: [...priorActivities], mustSeeDayPins: pins });
    const day = run.daysOut[batch - 1];
    kept.push(day);
    for (const item of day.items) {
      if (item.type === "food") priorMeals.push({ key: item.key, name: item.name });
      else if (item.type === "stop") priorActivities.push({ key: item.key, name: item.name });
    }
  }
  return kept;
}

// Extraction + requirement: never the defect, pinned so a future
// scene-derivation change cannot silently re-break the ask.
const extracted = extractConstraints(REQUEST);
eq(JSON.stringify(extracted.placeItems), JSON.stringify(["one museum morning", "a visit to a local food market"]), "place items extracted");
const req = mustSeeRequirement("a visit to a local food market");
eq(JSON.stringify(req.patterns), JSON.stringify(["market"]), "market requirement patterns");
eq(JSON.stringify(req.kinds), JSON.stringify(["market"]), "market requirement kinds");

// Clean solve: a real, market-named place is scheduled.
const pack = calgaryPack();
ok(pack.sights.filter((c) => c.kind === "market").length >= 10, "fixture carries market-kind candidates");
const clean = plan(pack);
const cleanMarket = clean.plan.mustSeeResults.find((r) => r.label.includes("market"));
eq(cleanMarket.status, "scheduled", "clean solve schedules the market must-see");
ok(/market/i.test(cleanMarket.item), `clean market item names a market (${cleanMarket.item})`);

// Batch sequence: the kept days — what the traveller actually
// gets — must carry the museum and a real market.
const kept = keptDays(pack);
const keptStops = kept.flatMap((d) => d.items.filter((i) => i.type === "stop"));
ok(keptStops.some((i) => /museum/i.test(i.name)), "kept days carry a museum");
const keptMarket = keptStops.find((i) => /market/i.test(i.name));
ok(keptMarket, `kept days carry a market-named place (kept: ${keptStops.map((i) => i.name).join(" | ")})`);
eq(keptMarket?.kind, "market", "kept market is market-kind, not a name-trading substitute");
const keptNames = keptStops.map((i) => i.name.toLowerCase());
eq(new Set(keptNames).size, keptNames.length, "no kept stop repeats across days");

// Pin derivation: scheduled must-sees pin to their clean day;
// pins for already-kept days drop.
if (typeof generate.deriveMustSeeDayPins === "function") {
  const pins = generate.deriveMustSeeDayPins(clean.plan, 0);
  eq(pins[cleanMarket.id], cleanMarket.day - 1, "market pins to its clean-solve day");
  const latePins = generate.deriveMustSeeDayPins(clean.plan, cleanMarket.day);
  eq(latePins[cleanMarket.id], undefined, "pin for an already-kept day is dropped");
} else {
  ok(false, "deriveMustSeeDayPins exists (batch re-solves pin must-sees to their clean day)");
}

// Honest gap preserved: a pack with no market at all (Edmonton
// shape) leaves the must-see unmet and named, never substituted.
const noMarketPack = calgaryPack(FIXTURE.filter(([name, kind]) => kind !== "market" && !/market/i.test(name)));
const noMarket = plan(noMarketPack);
const unmet = noMarket.plan.mustSeeResults.find((r) => r.label.includes("market"));
eq(unmet.status, "unmet", "no-market pack leaves the market must-see unmet");
ok(
  JSON.stringify(noMarket.daysOut[0].narrative).includes("One honest gap: you asked for a visit to a local food market"),
  "unmet market is named in the day words"
);
eq(
  namedMustSeeMiss("a visit to a local food market", "Edmonton"),
  "One honest gap: you asked for a visit to a local food market. The open place data for Edmonton has no verified match for it, so it is named here instead of being invented.",
  "honest-gap sentence unchanged"
);

console.log(`roamly-keyword-market-batch-checks: ${count} assertions passed`);
