// Wrong-city geocode checks (2026-12-13, Zamboanga daily test —
// daily-test-runs/2026-12-13). The trip asked for Zamboanga; the
// itinerary was entirely Laoag (destination_summary "Laoag,
// Philippines...", stops Laoag International Airport, Diocese of
// Laoag, Bacarra). Root cause, pinned here with the day's real
// Photon results: rank 0 for "Zamboanga" is a VILLAGE named
// Zamboanga inside Laoag (place/village, city=Laoag). The Photon
// mapping put the containing city in address.city and
// canonicalNameOf prefers address.city, so the candidate's
// canonical identity became "Laoag" — and nothing ever compared
// that identity against the requested name. It registered/served
// Laoag (dst-2918fe85d72ecfe8, registered that morning) while the
// real Zamboanga City sat at rank 3. A geocoded place whose
// canonical name does not match the requested name is a different
// place, however the geocoder ranked it: it must be skipped, and
// if nothing matches the answer is honest not_found — never a
// silently substituted city.
import assert from "node:assert/strict";
import {
  classifyGeocodeResults,
  geocodePlaceWithPhoton,
  photonFeatureToNominatimShape
} from "@/lib/roamly/engine/geocode.ts";
import { resolveDestinationId } from "@/lib/roamly/engine/generate.ts";

let count = 0;
function eq(actual, expected, label) {
  count += 1;
  assert.equal(actual, expected, `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
}
function ok(value, label) {
  count += 1;
  assert.ok(value, label);
}

// Today's real Photon top-8 for q=Zamboanga (2026-12-13, verbatim
// properties/coords from photon.komoot.io).
const ZAMBOANGA_FEATURES = [
  { geometry: { coordinates: [120.5457287, 18.1890754] }, properties: { name: "Zamboanga", city: "Laoag", country: "Philippines", countrycode: "PH", osm_type: "N", osm_id: 1, osm_key: "place", osm_value: "village", type: "city" } },
  { geometry: { coordinates: [124.9825233, 11.2367353] }, properties: { name: "Zamboanga", city: "Tacloban", country: "Philippines", countrycode: "PH", osm_type: "W", osm_id: 2, osm_key: "highway", osm_value: "residential", type: "street" } },
  { geometry: { coordinates: [122.0766393, 6.9006133] }, properties: { name: "Zamboanga", city: "Zamboanga City", country: "Philippines", countrycode: "PH", osm_type: "N", osm_id: 3, osm_key: "amenity", osm_value: "ferry_terminal", type: "house" } },
  { geometry: { coordinates: [122.0764868, 6.9046876] }, properties: { name: "Zamboanga City", country: "Philippines", countrycode: "PH", osm_type: "R", osm_id: 4, osm_key: "place", osm_value: "city", type: "city" } },
  { geometry: { coordinates: [123.3194, 7.9043] }, properties: { name: "Zamboanga del Sur", country: "Philippines", countrycode: "PH", osm_type: "R", osm_id: 5, osm_key: "place", osm_value: "state", type: "state" } }
];

function photonFetcher(features) {
  return async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ features })
  });
}

// §A — the production failure: Zamboanga must resolve to
// Zamboanga City (6.90N), never to the Laoag village (18.19N).
{
  const outcome = await geocodePlaceWithPhoton(photonFetcher(ZAMBOANGA_FEATURES), "Zamboanga", "Philippines");
  eq(outcome.kind, "found", "§A Zamboanga found");
  eq(outcome.place.canonicalName, "Zamboanga City", "§A canonical name is Zamboanga City, not Laoag");
  ok(Math.abs(outcome.place.centre.lat - 6.9046876) < 0.01, "§A centre is Zamboanga latitude");
}

// §B — honest failure: only the Laoag village on offer means
// not_found, not a substituted city.
{
  const outcome = await geocodePlaceWithPhoton(photonFetcher([ZAMBOANGA_FEATURES[0]]), "Zamboanga", "Philippines");
  eq(outcome.kind, "not_found", "§B village-only field is honest not_found");
}

// §C — the same field asked as Laoag still resolves to Laoag
// (the village's containing city IS the requested identity).
{
  const outcome = await geocodePlaceWithPhoton(photonFetcher(ZAMBOANGA_FEATURES), "Laoag", "Philippines");
  eq(outcome.kind, "found", "§C Laoag found");
  eq(outcome.place.canonicalName, "Laoag", "§C canonical name is Laoag");
}

// §D — typo tolerance survives: a one-letter typo still finds
// the city (Photon was adopted partly for this).
{
  const outcome = await geocodePlaceWithPhoton(photonFetcher(ZAMBOANGA_FEATURES), "Zambonga", "Philippines");
  eq(outcome.kind, "found", "§D typo Zambonga found");
  eq(outcome.place.canonicalName, "Zamboanga City", "§D typo resolves to Zamboanga City");
}

// §E — name-shape variants that must keep working: requested
// name with a suffix the canonical drops, and diacritics.
{
  const quebec = [
    { geometry: { coordinates: [-71.2082, 46.8139] }, properties: { name: "Québec", country: "Canada", countrycode: "CA", osm_type: "R", osm_id: 10, osm_key: "place", osm_value: "city", type: "city" } }
  ];
  const outcome = await geocodePlaceWithPhoton(photonFetcher(quebec), "Quebec City", "Canada");
  eq(outcome.kind, "found", "§E Quebec City found");
  eq(outcome.place.canonicalName, "Québec", "§E canonical Québec accepted for Quebec City");
}

// §F — Nominatim lane gets the same discipline: a boundary
// result whose canonical city is a different place is skipped.
{
  const results = [
    { osm_type: "node", osm_id: 20, lat: "18.1890754", lon: "120.5457287", category: "place", type: "village", importance: 0.6, display_name: "Zamboanga, Laoag, Philippines", address: { city: "Laoag", country: "Philippines", country_code: "ph" } },
    { osm_type: "relation", osm_id: 21, lat: "6.9046876", lon: "122.0764868", category: "boundary", type: "administrative", importance: 0.5, display_name: "Zamboanga City, Philippines", address: { city: "Zamboanga City", country: "Philippines", country_code: "ph" } }
  ];
  const outcome = classifyGeocodeResults(results, "Zamboanga");
  eq(outcome.kind, "found", "§F Nominatim Zamboanga found");
  eq(outcome.place.canonicalName, "Zamboanga City", "§F Nominatim canonical is Zamboanga City");
}

// §G — registry resolution must not substring-steal: "York"
// must not resolve to New York, and "Zamboanga" must not
// resolve to a registered Laoag (it auto-registers instead).
{
  const registry = [
    { destinationId: "dst-newyork", displayName: "New York" },
    { destinationId: "dst-york", displayName: "York" },
    { destinationId: "dst-laoag", displayName: "Laoag" }
  ];
  const deps = {
    packStore: {
      listDestinations: async () => registry,
      registerDestination: async (dto) => dto
    },
    geocoder: async (name) => ({
      kind: "found",
      place: {
        canonicalName: name === "Zamboanga" ? "Zamboanga City" : name,
        country: "Philippines",
        countryCode: "ph",
        centre: { lat: 6.9046876, lon: 122.0764868 },
        osmType: "relation",
        osmId: 4,
        importance: 0.6,
        displayName: "Zamboanga City, Philippines",
        source: "photon"
      }
    }),
    timeZoneForCoords: async () => "Asia/Manila"
  };
  eq(await resolveDestinationId(deps, { destination: "York" }), "dst-york", "§G York resolves to York, not New York");
  eq(await resolveDestinationId(deps, { destination: "Laoag City" }), "dst-laoag", "§G Laoag City resolves to registered Laoag");
  const zamboangaId = await resolveDestinationId(deps, { destination: "Zamboanga", destinationCountry: "Philippines" });
  ok(zamboangaId !== "dst-laoag", "§G Zamboanga does not resolve to Laoag");
}

console.log(`wrong-city geocode checks: ${count} assertions passed`);
