/*
 * identity — canonical destination identity (permanent fix step 2,
 * 2026-12-24; Junel tap "Freeze surfaces, start permanent fix").
 *
 * The defect class: city identity was a name string. The registry ID
 * is minted from country + displayName + centre (destinations.ts
 * destinationRegistryId), the golden list matched displayName by
 * folded string, and nothing carried aliases or expected country.
 * Measured consequences (2026-12-24, Dell DB read-only):
 *   - "New York" (registered, ready, 33,716 candidates) never matched
 *     golden "New York City", so the nightly refresher never gave it
 *     golden rank;
 *   - "Saint John" is registered in the United States (centre
 *     38.0021, -98.7601 — Kansas) while the golden Saint John is
 *     Saint John, New Brunswick, Canada: the golden slot was being
 *     consumed by the wrong city on the wrong side of the border,
 *     and the real one was invisible to every golden mechanism;
 *   - Seoul and Bali (golden) are not registered at all, so no
 *     refresh mechanism could ever see them;
 *   - 155 pack rows sat in "building" with zero candidates, some
 *     since 2026-10-24, with no audit naming them.
 *
 * This module is the one canonical identity layer. It is pure and
 * import-free so every consumer (builder refresh ranking, geocode
 * wrong-city guard, registry audit) shares the same answer:
 *   - a golden identity spec per golden city: canonical name,
 *     aliases, expected country;
 *   - alias resolution for the known name-variant class
 *     ("New York" = "New York City" = "NYC", "Québec" = "Quebec
 *     City", "Zamboanga" = "Zamboanga City", ...);
 *   - a canonical identity key (folded canonical name + folded
 *     country) — the matching grain. The existing destinationId
 *     stays the storage identity; nothing here re-mints IDs, so no
 *     pack, pin, or trip reference is orphaned by this step;
 *   - a read-only registry audit: orphaned building rows,
 *     unregistered golden cities, golden names registered in the
 *     wrong country, and duplicate identities (one canonical key,
 *     several destinationIds).
 *
 * Deliberately NOT here: coordinates for golden cities (no invented
 * centres — registration still comes from the geocoder/seeds), ID
 * re-minting, and any data mutation. The schema/ID migration that
 * would make identity durable in the database is proposed in the
 * step-2 design doc and is a separate owner decision.
 */

export interface GoldenDestinationIdentity {
  /** The one canonical display name for this destination. */
  canonicalName: string;
  /** Other names that mean this same destination. */
  aliases: readonly string[];
  /** Country the golden destination must be registered in. A
   *  same-named registration in another country is a different
   *  city (Saint John, Kansas is not Saint John, New Brunswick). */
  country: string;
}

/** Golden cities (quality plan §3) as identities, not strings.
 *  Order matches the historical GOLDEN_DESTINATIONS list. */
export const GOLDEN_DESTINATION_IDENTITIES: readonly GoldenDestinationIdentity[] = [
  { canonicalName: "Toronto", aliases: [], country: "Canada" },
  { canonicalName: "Montreal", aliases: ["Montréal"], country: "Canada" },
  { canonicalName: "Quebec City", aliases: ["Québec", "Quebec"], country: "Canada" },
  { canonicalName: "Vancouver", aliases: [], country: "Canada" },
  { canonicalName: "Ottawa", aliases: [], country: "Canada" },
  { canonicalName: "Halifax", aliases: [], country: "Canada" },
  { canonicalName: "Calgary", aliases: [], country: "Canada" },
  { canonicalName: "Banff", aliases: [], country: "Canada" },
  { canonicalName: "Edmonton", aliases: [], country: "Canada" },
  // NOT "St. John's" — that is St. John's, Newfoundland, a
  // different city. No alias is safer than a wrong one.
  { canonicalName: "Saint John", aliases: [], country: "Canada" },
  { canonicalName: "New York City", aliases: ["New York", "NYC"], country: "United States" },
  { canonicalName: "London", aliases: [], country: "United Kingdom" },
  { canonicalName: "Paris", aliases: [], country: "France" },
  { canonicalName: "Rome", aliases: ["Roma"], country: "Italy" },
  { canonicalName: "Barcelona", aliases: [], country: "Spain" },
  { canonicalName: "Madrid", aliases: [], country: "Spain" },
  { canonicalName: "Lisbon", aliases: ["Lisboa"], country: "Portugal" },
  { canonicalName: "Amsterdam", aliases: [], country: "Netherlands" },
  { canonicalName: "Vienna", aliases: ["Wien"], country: "Austria" },
  { canonicalName: "Dublin", aliases: [], country: "Ireland" },
  { canonicalName: "Porto", aliases: [], country: "Portugal" },
  { canonicalName: "Tokyo", aliases: [], country: "Japan" },
  { canonicalName: "Bangkok", aliases: [], country: "Thailand" },
  { canonicalName: "Singapore", aliases: [], country: "Singapore" },
  { canonicalName: "Seoul", aliases: [], country: "South Korea" },
  { canonicalName: "Bali", aliases: [], country: "Indonesia" },
  { canonicalName: "Kuala Lumpur", aliases: ["KL"], country: "Malaysia" },
  { canonicalName: "Manila", aliases: [], country: "Philippines" },
  { canonicalName: "Boracay", aliases: [], country: "Philippines" }
];

/** Known name-variant aliases outside the golden set — the same
 *  class the geocode guard already met in production
 *  ("Zamboanga" requested, "Zamboanga City" canonical). Explicit
 *  table only: no suffix-stripping rule, because "Quebec City" and
 *  "Cebu City" show the suffix is sometimes the name. */
const EXTRA_ALIASES: Readonly<Record<string, string>> = {
  zamboanga: "Zamboanga City",
  cebu: "Cebu City",
  davao: "Davao City",
  "new york": "New York City",
  nyc: "New York City",
  quebec: "Quebec City"
};

/** Fold a place name for identity comparison: diacritics stripped,
 *  lowercased, punctuation collapsed. Same folding discipline as
 *  geocode.normalizePlaceNameForMatch, duplicated here so this
 *  module stays import-free (geocode imports identity, not the
 *  reverse — no cycle, no Photon dependency in the audit path). */
export function foldIdentityName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const CANONICAL_BY_FOLDED: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const spec of GOLDEN_DESTINATION_IDENTITIES) {
    map.set(foldIdentityName(spec.canonicalName), spec.canonicalName);
    for (const alias of spec.aliases) {
      map.set(foldIdentityName(alias), spec.canonicalName);
    }
  }
  for (const [alias, canonical] of Object.entries(EXTRA_ALIASES)) {
    if (!map.has(alias)) map.set(alias, canonical);
  }
  return map;
})();

/** The canonical name for any known alias; unknown names return
 *  themselves trimmed (identity resolution never invents a place). */
export function canonicalDestinationName(name: string): string {
  return CANONICAL_BY_FOLDED.get(foldIdentityName(name)) ?? name.trim();
}

/** True when two names mean the same destination by alias identity.
 *  Name-only: same-named cities in different countries are NOT
 *  distinguished here — that is the country check's job
 *  (goldenIdentityFor / auditDestinationRegistry). */
export function sameDestinationName(a: string, b: string): boolean {
  const fa = foldIdentityName(a);
  const fb = foldIdentityName(b);
  if (!fa || !fb) return false;
  if (fa === fb) return true;
  return foldIdentityName(canonicalDestinationName(a)) === foldIdentityName(canonicalDestinationName(b));
}

/** The matching grain for one destination: folded canonical name +
 *  folded country. Two registrations with the same key are the
 *  same destination wearing two IDs — an audit finding, never a
 *  silent merge. */
export function destinationIdentityKey(name: string, country: string): string {
  return `${foldIdentityName(canonicalDestinationName(name))}|${foldIdentityName(country)}`;
}

/** The golden identity a registration belongs to, or null. Country
 *  is part of the match when known: "Saint John" + "United States"
 *  is not the golden Saint John. When country is omitted the match
 *  is name-only (legacy callers that never carried country). */
export function goldenIdentityFor(
  displayName: string,
  country?: string | null
): GoldenDestinationIdentity | null {
  const canonical = foldIdentityName(canonicalDestinationName(displayName));
  for (const spec of GOLDEN_DESTINATION_IDENTITIES) {
    if (foldIdentityName(spec.canonicalName) !== canonical) continue;
    if (country && foldIdentityName(country) !== foldIdentityName(spec.country)) return null;
    return spec;
  }
  return null;
}

export function isGoldenDestination(displayName: string, country?: string | null): boolean {
  return goldenIdentityFor(displayName, country) !== null;
}

/* ------------------------------------------------------------------ */
/* Registry audit (read-only)                                          */
/* ------------------------------------------------------------------ */

export interface IdentityAuditDestination {
  destinationId: string;
  displayName: string;
  country: string;
  centre?: { lat: number; lon: number } | null;
}

export interface IdentityAuditPackRow {
  destinationId: string;
  destinationName: string;
  status: string;
  candidateCount: number;
  createdAt: string | null;
}

export interface DestinationIdentityAudit {
  /** Building rows older than the orphan age with zero candidates:
   *  builds that never completed and never will without action. */
  orphanedBuildingRows: IdentityAuditPackRow[];
  /** Golden cities with no registration in their expected country.
   *  Invisible to refresh/golden mechanisms until registered. */
  unregisteredGolden: GoldenDestinationIdentity[];
  /** Registrations whose name is a golden name but whose country
   *  is not the golden country — wrong-city registrations. */
  wrongCountryGolden: Array<{
    destination: IdentityAuditDestination;
    golden: GoldenDestinationIdentity;
  }>;
  /** One canonical identity key held by several destinationIds. */
  duplicateIdentities: Array<{
    identityKey: string;
    destinations: IdentityAuditDestination[];
  }>;
}

/** A building row is orphaned when it has produced zero candidates
 *  and is older than this. A cold build is ~3 minutes; a week is
 *  generous proof the build is dead, not slow. */
export const ORPHAN_BUILDING_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Pure, read-only audit over registry + pack rows. Callers supply
 *  rows from wherever they already read them (store.listDestinations,
 *  pack table); this function writes nothing and decides nothing —
 *  it names the defects so a human/owner decision can act. */
export function auditDestinationRegistry(input: {
  destinations: readonly IdentityAuditDestination[];
  packs: readonly IdentityAuditPackRow[];
  now?: Date;
  orphanAgeMs?: number;
}): DestinationIdentityAudit {
  const now = input.now ?? new Date();
  const orphanAgeMs = input.orphanAgeMs ?? ORPHAN_BUILDING_AGE_MS;

  const orphanedBuildingRows = input.packs.filter((row) => {
    if (row.status !== "building" || row.candidateCount !== 0) return false;
    if (!row.createdAt) return true;
    const createdMs = new Date(row.createdAt).getTime();
    return !Number.isFinite(createdMs) || now.getTime() - createdMs > orphanAgeMs;
  });

  const registeredKeys = new Set(
    input.destinations.map((d) => destinationIdentityKey(d.displayName, d.country))
  );
  const unregisteredGolden = GOLDEN_DESTINATION_IDENTITIES.filter(
    (spec) => !registeredKeys.has(destinationIdentityKey(spec.canonicalName, spec.country))
  );

  const wrongCountryGolden: DestinationIdentityAudit["wrongCountryGolden"] = [];
  for (const destination of input.destinations) {
    const canonical = foldIdentityName(canonicalDestinationName(destination.displayName));
    const spec = GOLDEN_DESTINATION_IDENTITIES.find(
      (g) => foldIdentityName(g.canonicalName) === canonical
    );
    if (spec && foldIdentityName(destination.country) !== foldIdentityName(spec.country)) {
      wrongCountryGolden.push({ destination, golden: spec });
    }
  }

  const byKey = new Map<string, IdentityAuditDestination[]>();
  for (const destination of input.destinations) {
    const key = destinationIdentityKey(destination.displayName, destination.country);
    const group = byKey.get(key) ?? [];
    group.push(destination);
    byKey.set(key, group);
  }
  const duplicateIdentities = [...byKey.entries()]
    .filter(([, group]) => new Set(group.map((d) => d.destinationId)).size > 1)
    .map(([identityKey, destinations]) => ({ identityKey, destinations }));

  return { orphanedBuildingRows, unregisteredGolden, wrongCountryGolden, duplicateIdentities };
}
