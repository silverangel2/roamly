// Destination identity checks (2026-12-24, permanent fix step 2).
//
// The defect class: city identity was a name string. Measured on
// the live registry 2026-12-24 (Dell DB read-only):
//   - "New York" (registered, ready, 33,716 candidates) never
//     matched golden "New York City" — no golden refresh rank, ever;
//   - "Saint John" is registered in the United States (centre
//     38.0021, -98.7601, Kansas) while golden Saint John is in
//     Canada — the wrong city consumed the golden slot and the
//     real one was invisible;
//   - Seoul and Bali (golden) are unregistered, invisible to every
//     refresh mechanism;
//   - 155 pack rows sat "building" with zero candidates, oldest
//     2026-10-24, named by no audit.
//
// Fix: lib/roamly/engine/packs/identity.ts — canonical name +
// aliases + expected country per golden city, alias resolution,
// country-aware golden matching in the refresher, alias identity
// in the geocode wrong-city guard, and a pure read-only registry
// audit. No ID re-minting, no data mutation.
//
// PROOF STANDARD: FAIL on main (e228d9f9 — identity module absent,
// NYC gets no golden rank, Saint John US does), PASS after.
// Run: node --experimental-strip-types --import ./scripts/roamly-phase5-test-register.mjs scripts/roamly-identity-checks.mjs
import assert from "node:assert/strict";

import * as builder from "@/lib/roamly/engine/packs/builder.ts";
import { placeNameMatchesRequest } from "@/lib/roamly/engine/geocode.ts";
import { resolveDestinationId } from "@/lib/roamly/engine/generate.ts";

let identity = null;
try {
  identity = await import("@/lib/roamly/engine/packs/identity.ts");
} catch {
  identity = null;
}

let count = 0;
function eq(actual, expected, label) {
  count += 1;
  assert.equal(actual, expected, label);
}
function ok(value, label) {
  count += 1;
  assert.ok(value, label);
}

const NOW = new Date("2026-12-24T12:00:00Z");

// §A — the identity module exists with its contract.
ok(identity, "§A identity module exists");
const {
  GOLDEN_DESTINATION_IDENTITIES,
  canonicalDestinationName,
  sameDestinationName,
  destinationIdentityKey,
  goldenIdentityFor,
  isGoldenDestination,
  auditDestinationRegistry
} = identity;

// §B — alias identity: the New York class.
eq(canonicalDestinationName("New York"), "New York City", "§B New York canonicalizes to New York City");
eq(canonicalDestinationName("NYC"), "New York City", "§B NYC canonicalizes to New York City");
eq(canonicalDestinationName("new york city"), "New York City", "§B canonical name is stable");
eq(canonicalDestinationName("Québec"), "Quebec City", "§B Québec canonicalizes to Quebec City");
eq(canonicalDestinationName("Zamboanga"), "Zamboanga City", "§B Zamboanga canonicalizes to Zamboanga City");
eq(canonicalDestinationName("Wuwei"), "Wuwei", "§B unknown names return themselves, never invented");
ok(sameDestinationName("New York", "New York City"), "§B New York = New York City");
ok(sameDestinationName("NYC", "New York"), "§B NYC = New York");
ok(!sameDestinationName("York", "New York"), "§B York is not New York");
ok(!sameDestinationName("Laoag", "Zamboanga City"), "§B Laoag is not Zamboanga City");
ok(!sameDestinationName("Saint John", "St. John's"), "§B Saint John is not St. John's (different city)");

// §C — identity key is canonical-name + country.
eq(
  destinationIdentityKey("New York", "United States"),
  destinationIdentityKey("New York City", "United States"),
  "§C alias registrations share one identity key"
);
ok(
  destinationIdentityKey("Saint John", "Canada") !== destinationIdentityKey("Saint John", "United States"),
  "§C same name, different country = different identity"
);

// §D — golden matching is alias- and country-aware.
eq(GOLDEN_DESTINATION_IDENTITIES.length, 29, "§D 29 golden identities");
eq(builder.GOLDEN_DESTINATIONS.length, 29, "§D builder golden list derives from identities");
ok(builder.GOLDEN_DESTINATIONS.includes("New York City"), "§D golden list keeps canonical NYC name");
ok(isGoldenDestination("New York", "United States"), "§D registered 'New York' IS golden");
ok(isGoldenDestination("NYC", "United States"), "§D 'NYC' IS golden");
ok(!isGoldenDestination("Saint John", "United States"), "§D Saint John, Kansas is NOT golden Saint John");
ok(isGoldenDestination("Saint John", "Canada"), "§D Saint John, Canada IS golden");
ok(!isGoldenDestination("London", "Canada"), "§D London, Ontario is NOT golden London");
ok(isGoldenDestination("London", "United Kingdom"), "§D London, UK IS golden");
eq(goldenIdentityFor("New York", "United States")?.canonicalName, "New York City", "§D golden spec resolves by alias");
eq(goldenIdentityFor("Wuwei", "China"), null, "§D frontier city is not golden");

// §E — refresher ranking uses identity (the live defects).
// Real-shape counts: NYC ready pack is Tier A; stale A golden must
// outrank an older stale frontier pack. On main, "New York" never
// matched golden "New York City", so the frontier pack won.
const A_COUNTS = { candidates: 33716, byKind: { food: 9000, stay: 3000, museum: 200, gallery: 300, park: 400, attraction: 2000, historic: 1000, venue: 800, market: 50 } };
const B_COUNTS = { candidates: 500, byKind: { food: 2, stay: 40, museum: 5, park: 30, attraction: 60, historic: 20, venue: 10, market: 3 } };
const C_COUNTS = { candidates: 10, byKind: { venue: 4, market: 2, station: 4 } };
{
  const selected = builder.selectProactiveRefresh(
    [
      { destinationId: "dst-nyc", displayName: "New York", country: "United States", counts: A_COUNTS, builtAt: "2026-11-20T00:00:00Z" },
      { destinationId: "dst-frontier", displayName: "Pest", country: "Hungary", counts: B_COUNTS, builtAt: "2026-11-01T00:00:00Z" }
    ],
    { now: NOW, bound: 1 }
  );
  eq(selected[0]?.destinationId, "dst-nyc", "§E stale golden New York outranks older frontier");
  eq(selected[0]?.reason, "golden", "§E New York selected for golden reason");
}
{
  // Saint John, Kansas (Tier C) must not consume the golden slot;
  // an older frontier Tier C goes first. On main it ranked golden.
  const selected = builder.selectProactiveRefresh(
    [
      { destinationId: "dst-sj-us", displayName: "Saint John", country: "United States", counts: C_COUNTS, builtAt: "2026-12-24T08:33:00Z" },
      { destinationId: "dst-frontier-c", displayName: "Wuwei", country: "China", counts: C_COUNTS, builtAt: "2026-11-01T00:00:00Z" }
    ],
    { now: NOW, bound: 1 }
  );
  eq(selected[0]?.destinationId, "dst-frontier-c", "§E Saint John US gets no golden rank");
}

// §F — geocode wrong-city guard uses alias identity, stays strict.
ok(placeNameMatchesRequest("NYC", "New York"), "§F guard: NYC request matches New York canonical");
ok(placeNameMatchesRequest("New York City", "New York"), "§F guard: NYC full name matches New York");
ok(placeNameMatchesRequest("Zamboanga", "Zamboanga City"), "§F guard: Zamboanga matches Zamboanga City");
ok(!placeNameMatchesRequest("Zamboanga", "Laoag"), "§F guard: Zamboanga never matches Laoag");
ok(!placeNameMatchesRequest("York", "New York"), "§F guard: York never matches New York");

// §G — registry audit names the measured defects, read-only.
// Fixture mirrors the live registry subset read 2026-12-24.
{
  const audit = auditDestinationRegistry({
    destinations: [
      { destinationId: "dst-f7e6233c47aa68d4", displayName: "New York", country: "United States", centre: { lat: 40.7127281, lon: -74.0060152 } },
      { destinationId: "dst-ba28c41cee1bc268", displayName: "Saint John", country: "United States", centre: { lat: 38.0021145, lon: -98.7601021 } },
      { destinationId: "dst-toronto", displayName: "Toronto", country: "Canada" },
      { destinationId: "dst-toronto-dup", displayName: "Toronto", country: "Canada" }
    ],
    packs: [
      { destinationId: "dst-old", destinationName: "Montreal", status: "building", candidateCount: 0, createdAt: "2026-10-24T04:23:00Z" },
      { destinationId: "dst-kl", destinationName: "Kuala Lumpur", status: "building", candidateCount: 0, createdAt: "2026-12-24T07:19:00Z" },
      { destinationId: "dst-nyc", destinationName: "New York", status: "ready", candidateCount: 33716, createdAt: "2026-12-24T08:35:00Z" },
      { destinationId: "dst-half", destinationName: "Tokyo", status: "building", candidateCount: 120, createdAt: "2026-11-07T00:00:00Z" }
    ],
    now: NOW
  });
  eq(audit.orphanedBuildingRows.length, 1, "§G audit: only the dead building row is orphaned");
  eq(audit.orphanedBuildingRows[0]?.destinationName, "Montreal", "§G audit: orphan is the Oct 24 row, not today's build");
  ok(
    audit.unregisteredGolden.some((g) => g.canonicalName === "Saint John"),
    "§G audit: golden Saint John (Canada) is unregistered"
  );
  ok(
    audit.unregisteredGolden.some((g) => g.canonicalName === "Seoul"),
    "§G audit: golden Seoul is unregistered"
  );
  ok(
    audit.unregisteredGolden.some((g) => g.canonicalName === "Bali"),
    "§G audit: golden Bali is unregistered"
  );
  ok(
    !audit.unregisteredGolden.some((g) => g.canonicalName === "New York City"),
    "§G audit: New York City is registered via its 'New York' alias"
  );
  eq(audit.wrongCountryGolden.length, 1, "§G audit: one wrong-country golden registration");
  eq(audit.wrongCountryGolden[0]?.destination.displayName, "Saint John", "§G audit: wrong-country is Saint John US");
  eq(audit.duplicateIdentities.length, 1, "§G audit: duplicate Toronto identity named");
  eq(audit.duplicateIdentities[0]?.destinations.length, 2, "§G audit: both Toronto IDs listed, none merged");
}

// §H — registry resolution is country-aware: Saint John, Canada
// must not steal the Kansas registration; NYC resolves by alias.
{
  const registry = [
    { destinationId: "dst-sj-us", displayName: "Saint John", country: "United States" },
    { destinationId: "dst-newyork", displayName: "New York", country: "United States" }
  ];
  const registered = [];
  const deps = {
    packStore: {
      listDestinations: async () => registry,
      registerDestination: async (dto) => {
        registered.push(dto);
        return dto;
      }
    },
    geocoder: async (name) => ({
      kind: "found",
      place: {
        canonicalName: name,
        country: "Canada",
        countryCode: "ca",
        centre: { lat: 45.2733, lon: -66.0633 },
        osmType: "relation",
        osmId: 7,
        importance: 0.6,
        displayName: "Saint John, Canada",
        source: "photon"
      }
    }),
    timeZoneForCoords: async () => "America/Moncton"
  };
  const sjId = await resolveDestinationId(deps, { destination: "Saint John", destinationCountry: "Canada" });
  ok(sjId !== "dst-sj-us", "§H Saint John, Canada does not resolve to Kansas registration");
  eq(registered[0]?.country, "Canada", "§H Saint John auto-registers in Canada");
  eq(
    await resolveDestinationId(deps, { destination: "NYC", destinationCountry: "United States" }),
    "dst-newyork",
    "§H NYC resolves to registered New York by alias"
  );
  eq(
    await resolveDestinationId(deps, { destination: "Saint John", destinationCountry: "United States" }),
    "dst-sj-us",
    "§H Saint John, United States still resolves to its registration"
  );
}

console.log(`roamly-identity-checks: ${count} checks PASS`);
