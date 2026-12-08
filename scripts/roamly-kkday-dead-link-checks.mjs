// KKday dead-link checks (2026-12-08, weekly booking audit).
//
// The defect: the KKday affiliate link https://kkday.tpo.lu/DrPvqlSH
// redirects to an expired promo page (kkday.com/en-us/promo/
// 99-travelsale26) that 404s in-browser. Four surfaces linked
// customers to it: the /finds promo config, the /finds travel-deals
// list, the home BookYourTrip partners, and the trip-gap tours
// offer. Owner decision (Junel, 2026-12-08): hide every KKday
// surface until a fresh Travelpayouts KKday link exists. No
// replacement URL is invented — affiliate tracking would be lost.
//
// The fix: activeFindsPromo.enabled = false (config kept intact for
// one-line restore; FindsPromo renders null when disabled), the
// Tours & activities entries removed from FindsTravelDeals and
// BookYourTrip, and the trip-gap tours detection/offer removed so
// no tours offer is made. Restore each surface only with a fresh
// Travelpayouts KKday link.
//
// PROOF STANDARD (Junel 2026-11-20: no weak code): this script must
// FAIL on the unfixed code and PASS on the fixed code. On unfixed
// main the promo is enabled, both components carry the dead href,
// and detectTripGaps emits a tours gap whose offer href is the
// dead link.
//
// Fixture rows only; no network, no production data, no secrets.
//
// Run: node --experimental-strip-types --import ./scripts/roamly-test-register.mjs scripts/roamly-kkday-dead-link-checks.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
// Source with comment lines stripped, so restore-notes may mention
// the dead link without counting as a live href.
const codeOnly = (relative) =>
  read(relative)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");

const DEAD = "kkday.tpo.lu/DrPvqlSH";
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const config = await import("../lib/roamly/findsCommercialConfig.ts");
const gaps = await import("../lib/roamly/tripGapCore.ts");

check("/finds promo is disabled while its KKday link is dead", () => {
  assert.equal(config.activeFindsPromo.enabled, false, "activeFindsPromo must be disabled until a fresh KKday link exists");
});

check("FindsTravelDeals carries no KKday entry or dead href", () => {
  const src = codeOnly("components/roamly/FindsTravelDeals.tsx");
  assert.ok(!src.includes(DEAD), "dead KKday href must not be live in FindsTravelDeals");
  assert.ok(!src.includes("KKday"), "no KKday deal entry may remain in FindsTravelDeals");
});

check("BookYourTrip carries no KKday entry or dead href", () => {
  const src = codeOnly("components/roamly/BookYourTrip.tsx");
  assert.ok(!src.includes(DEAD), "dead KKday href must not be live in BookYourTrip");
  assert.ok(!src.includes("KKday"), "no KKday partner entry may remain in BookYourTrip");
});

check("trip-gap core holds no dead KKday link", () => {
  const src = codeOnly("lib/roamly/tripGapCore.ts");
  assert.ok(!src.includes(DEAD), "dead KKday href must not be live in tripGapCore");
  assert.ok(!("kkdayPromoLink" in gaps.GAP_AFFILIATE_SOURCES), "kkdayPromoLink source must be removed");
});

check("no tours gap is detected and no offer carries the dead link", () => {
  const trip = {
    tripId: "t1",
    destinationLabel: "Lisbon",
    originCountry: "Canada",
    destinationCountry: "Portugal"
  };
  const bookings = [{ bookingType: "hotel", bookingStatus: "booked", origin: null, destination: null, provider: null }];
  const preferences = { accepted: {}, inferred: {}, enabled: true };
  const found = gaps.detectTripGaps({ trip, bookings, preferences });
  assert.ok(!found.map((g) => g.type).includes("tours"), "tours gap must not be detected while the KKday link is dead");
  const amazon = (query) => `https://www.amazon.com/s?k=${encodeURIComponent(query)}&tag=roamly02e-20`;
  for (const type of gaps.TRIP_GAP_TYPES) {
    const offer = gaps.buildGapOffer(type, trip, amazon);
    assert.ok(!offer.href.includes(DEAD), `${type} offer must not carry the dead KKday link`);
  }
});

console.log(`kkday-dead-link: all ${passed} checks passed`);
