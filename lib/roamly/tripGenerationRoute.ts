import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import {
  getStagedGenerationState,
  prepareStagedGenerationContext,
  publicStagedGenerationProgress,
  StagedGenerationError,
  startStagedItineraryGeneration
} from "@/lib/roamly/stagedItineraryGeneration";
import {
  buildEngineRuntimeDeps,
  prepareEngineGenerationContext,
  resolveDestinationId,
  startEngineGeneration,
  zeroEngineFlagEnabled,
  ZERO_ENGINE_GENERATION_VERSION
} from "@/lib/roamly/engine/generate";
import {
  destinationTier,
  readServingPack,
  sellBoundaryTierDecision
} from "@/lib/roamly/engine/packs/builder";
import { normalizeLocale } from "@/lib/i18n";
import { getRequestLocale } from "@/lib/i18n-server";
import {
  canGenerateFinalItinerary,
  markTripAsQaTester,
  requireTripEditable
} from "@/lib/roamly/billing";
import { requireUser } from "@/lib/roamly/auth";
import {
  createSupabaseGateStore,
  enforceGenerationGate,
  type GateFlowContext
} from "@/lib/roamly/gateService";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getRoamlyAccessForUser } from "@/lib/roamly/access";
import { calculateTripDateRange, type TripDateRangeResult } from "@/lib/roamly/dateUtils";
import { recordAppEvent, recordTripEvent } from "@/lib/roamly/events";
import { scheduleStagedGenerationAdvance } from "@/lib/roamly/stagedGenerationBackground";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/trips";
import { normalizeCustomPlace, type NormalizedPlace } from "@/lib/roamly/places";
import {
  buildTripPlanningMetadata,
  getTripPlanningMetadata,
  normalizeExplicitRequirements,
  normalizeTravelConstraints
} from "@/lib/roamly/tripMetadata";
import {
  getPublicSupabaseHost,
  logGenerationDiagnostic,
} from "@/lib/roamly/generationDiagnostics";
import {
  createOrResumeGenerationJob,
  findActiveGenerationJobVersion,
  getGenerationQueueForTripAdmin,
  markQueueFromLegacyState,
  publicQueueProgress,
  queueTableMissing,
  ROAMLY_BRAIN_VERSION
} from "@/lib/roamly/generationQueue";
import {
  GENERATION_START_FAILED_MESSAGE,
  GENERATION_TRIP_SAVE_FAILED_MESSAGE
} from "@/lib/roamly/generationErrorMessages";
import {
  duplicateGenerationRequestKey,
  generationPriorityForEntitlement
} from "@/lib/roamly/generationScalability";
import type { TravelerDetails, TripPlannerPayload, TripType } from "@/lib/trip-planner";

export const runtime = "nodejs";
export const maxDuration = 90;

/** The generate route's own platform cap (app/api/trips/generate/
 *  route.ts declares maxDuration = 300; this module's 90 above is
 *  NOT the effective value for that route). The background chain
 *  armed below runs inside after() under the 300 s cap, so a pack
 *  drive it schedules is capped at this deadline minus the host
 *  margin (pack-wedge fix, 2026-11-18). */
const GENERATE_HOST_LIFETIME_MS = 300_000;

function getString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function getPositiveNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function getNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function getBoolean(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function getFirstString(...values: unknown[]) {
  for (const value of values) {
    const stringValue = getString(value);
    if (stringValue) return stringValue;
  }
  return "";
}

function getFirstPositiveNumber(...values: unknown[]) {
  for (const value of values) {
    const numberValue = getPositiveNumber(value);
    if (numberValue) return numberValue;
  }
  return null;
}

function getFirstBoolean(fallback: boolean, ...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "boolean") return value;
  }
  return fallback;
}

function getRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/*
 * Phase 6 (DESIGN §2.4): the Build 2 flow context the plan form sends
 * with a generation request — which surface the flow runs on, and the
 * device whose gate attestation the server enforces. Absent context
 * (legacy clients, non-Build-2 flows) carries no gate.
 */
function gateFlowContextFromBody(body: Record<string, unknown>): GateFlowContext | null {
  const flow = getRecord(body.gateFlow);
  if (!flow) return null;
  const surface = flow.surface === "mobile" || flow.surface === "desktop" ? flow.surface : null;
  if (!surface) return null;
  const deviceId = getString(flow.deviceId);
  return { surface, deviceId: deviceId || null };
}

function getTripType(value: unknown): TripType {
  return value === "multi_city" ? "multi_city" : "single_destination";
}

function cleanTextArray(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function cleanPlace(value: unknown): NormalizedPlace | undefined {
  if (typeof value === "string" && value.trim().length >= 2) return normalizeCustomPlace(value);
  const record = getRecord(value);
  if (!record) return undefined;
  const label = getString(record.label || record.value || record.formatted_address);
  const placeValue = getString(record.value || record.label || record.formatted_address);
  if (placeValue.length < 2 && label.length < 2) return undefined;
  return {
    label: label || placeValue,
    value: placeValue || label,
    city: getString(record.city) || undefined,
    region: getString(record.region) || undefined,
    country: getString(record.country) || undefined,
    place_id: getString(record.place_id || record.placeId) || undefined,
    latitude: getNumber(record.latitude) ?? undefined,
    longitude: getNumber(record.longitude) ?? undefined,
    formatted_address: getString(record.formatted_address || record.formattedAddress) || undefined,
    currency: getString(record.currency) || undefined,
    timezone: getString(record.timezone) || undefined,
    source: record.source === "google" || record.source === "local" ? record.source : "custom"
  };
}

function cleanStops(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map(cleanPlace).filter((place): place is NormalizedPlace => Boolean(place)).slice(0, 12);
}

function cleanTravelers(value: unknown, travelersCount: number): TravelerDetails {
  const record = getRecord(value);
  const adults = Math.max(1, Math.round(getPositiveNumber(record?.adults) || travelersCount || 1));
  const children = Math.max(0, Math.round(getNumber(record?.children) || 0));
  const infants = Math.max(0, Math.round(getNumber(record?.infants) || 0));
  return { adults, children, infants };
}

function cleanPayload(body: Record<string, unknown>, requestLocale?: string): TripPlannerPayload {
  const startDate = getString(body.startDate || body.start_date);
  const endDate = getString(body.endDate || body.end_date);
  const explicitDays = getPositiveNumber(body.daysCount ?? body.days_count);
  const dateRange = calculateTripDateRange(startDate, endDate);
  const resolvedDaysCount = dateRange.ok ? dateRange.days || 1 : dateRange.errorCode === "MISSING_DATES" ? explicitDays ?? 3 : 0;
  const tripType = getTripType(body.tripType || body.trip_type);
  const destinationStops = cleanStops(body.destinationStops || body.destination_stops);
  const destinationPlace = cleanPlace(body.destinationPlace || body.destination_place);
  const originPlace = cleanPlace(body.originPlace || body.origin_place);
  const destination =
    tripType === "multi_city" && destinationStops.length
      ? destinationStops.map((place) => place.value).join(" \u2192 ")
      : getString(body.destination) || destinationPlace?.value || "";
  const travelersCount = getPositiveNumber(body.travelersCount ?? body.travelers_count) || 1;
  const travelers = cleanTravelers(
    getRecord(body.travelers) || {
      adults: getPositiveNumber(body.adults) || travelersCount,
      children: getNumber(body.children) || 0,
      infants: getNumber(body.infants) || 0
    },
    travelersCount
  );

  return {
    tripType,
    origin: getString(body.origin) || originPlace?.value || "",
    originPlaceId: getString(body.originPlaceId || body.origin_place_id || originPlace?.place_id) || undefined,
    originCity: getString(body.originCity || body.origin_city || originPlace?.city) || undefined,
    originRegion: getString(body.originRegion || body.origin_region || originPlace?.region) || undefined,
    originCountry: getString(body.originCountry || body.origin_country || originPlace?.country) || undefined,
    originLatitude: getNumber(body.originLatitude ?? body.origin_latitude ?? originPlace?.latitude) ?? undefined,
    originLongitude: getNumber(body.originLongitude ?? body.origin_longitude ?? originPlace?.longitude) ?? undefined,
    originPlace,
    destination,
    destinationPlaceId: getString(body.destinationPlaceId || body.destination_place_id || destinationPlace?.place_id) || undefined,
    destinationCity: getString(body.destinationCity || body.destination_city || destinationPlace?.city || destinationStops.at(-1)?.city) || undefined,
    destinationCountry:
      getString(body.destinationCountry || body.destination_country || destinationPlace?.country || destinationStops.at(-1)?.country) || undefined,
    destinationRegion:
      getString(body.destinationRegion || body.destination_region || destinationPlace?.region || destinationStops.at(-1)?.region) || undefined,
    destinationLatitude: getNumber(body.destinationLatitude ?? body.destination_latitude ?? destinationPlace?.latitude ?? destinationStops.at(-1)?.latitude) ?? undefined,
    destinationLongitude:
      getNumber(body.destinationLongitude ?? body.destination_longitude ?? destinationPlace?.longitude ?? destinationStops.at(-1)?.longitude) ?? undefined,
    destinationPlace,
    destinationStops: tripType === "multi_city" ? destinationStops : undefined,
    returnToOrigin: getBoolean(body.returnToOrigin ?? body.return_to_origin, true),
    flexibleCityOrder: getBoolean(body.flexibleCityOrder ?? body.flexible_city_order, false),
    flexibleDates: getBoolean(body.flexibleDates ?? body.flexible_dates, false),
    startDate,
    endDate,
    daysCount: resolvedDaysCount,
    travelersCount: travelers.adults + travelers.children + (travelers.infants || 0),
    travelers,
    rooms: getPositiveNumber(body.rooms) || 1,
    bedPreference: getString(body.bedPreference || body.bed_preference) || "No preference",
    budgetAmount: getPositiveNumber(body.budgetAmount ?? body.budget_total),
    budgetCurrency: getString(body.budgetCurrency || body.budget_currency) || "CAD",
    budgetIncludesFlights: body.budgetIncludesFlights !== false && body.budget_includes_flights !== false,
    budgetIncludesHotel: body.budgetIncludesHotel !== false && body.budget_includes_hotel !== false,
    budgetIncludesActivities: body.budgetIncludesActivities !== false && body.budget_includes_activities !== false,
    travelStyle: getString(body.travelStyle || body.travel_style) || "Balanced",
    interests: cleanTextArray(body.interests),
    pace: getString(body.pace) || "Balanced",
    walkingTolerance: getString(body.walkingTolerance || body.walking_tolerance) || "Medium",
    accommodationPreference: getString(body.accommodationPreference) || "Not sure",
    transportationPreference: getString(body.transportationPreference) || "Mixed",
    accessibilityNeeds: getString(body.accessibilityNeeds || body.accessibility_needs),
    dietaryPreference: getString(body.dietaryPreference || body.dietary_preference),
    specialNotes: getString(body.specialNotes),
    language: normalizeLocale(requestLocale || getString(body.language)),
    priceDiscoveryId: getString(body.priceDiscoveryId) || null,
    budgetConstraint: getString(body.budgetConstraint),
    constraints: normalizeTravelConstraints(body.constraints),
    explicitRequirements: normalizeExplicitRequirements(body.explicitRequirements)
  };
}

function payloadFromTrip(trip: Record<string, unknown>, language?: string): TripPlannerPayload {
  const planning = getTripPlanningMetadata(trip.metadata);
  const destinationStops = cleanStops(planning.destinationStops || planning.destination_stops);
  const tripType = getTripType(planning.tripType || planning.trip_type || (destinationStops.length >= 2 ? "multi_city" : "single_destination"));
  const travelersCount = getFirstPositiveNumber(trip.travelers_count, planning.travelersCount, planning.travelers_count) || 1;
  const travelers = cleanTravelers(planning.travelers, travelersCount);
  const startDate = getFirstString(trip.start_date, planning.startDate, planning.start_date);
  const endDate = getFirstString(trip.end_date, planning.endDate, planning.end_date);
  const dateRange = calculateTripDateRange(startDate, endDate);
  const daysCount =
    dateRange.ok
      ? dateRange.days || 1
      : dateRange.errorCode === "MISSING_DATES"
        ? getFirstPositiveNumber(trip.days_count, planning.daysCount, planning.days_count) || 3
        : 0;

  return {
    tripType,
    origin: getFirstString(trip.origin, planning.origin),
    originPlaceId: getString(planning.originPlaceId || planning.origin_place_id) || undefined,
    originCity: getString(planning.originCity || planning.origin_city) || undefined,
    originRegion: getString(planning.originRegion || planning.origin_region) || undefined,
    originCountry: getString(planning.originCountry || planning.origin_country) || undefined,
    originLatitude: getNumber(planning.originLatitude ?? planning.origin_latitude) ?? undefined,
    originLongitude: getNumber(planning.originLongitude ?? planning.origin_longitude) ?? undefined,
    originPlace: cleanPlace(planning.originPlace || planning.origin_place),
    destination: getFirstString(trip.destination, trip.destination_name, planning.destination),
    destinationCity: getFirstString(trip.destination_city, planning.destinationCity, planning.destination_city),
    destinationCountry: getFirstString(trip.destination_country, planning.destinationCountry, planning.destination_country),
    destinationRegion: getFirstString(trip.destination_region, planning.destinationRegion, planning.destination_region),
    destinationPlace: cleanPlace(planning.destinationPlace || planning.destination_place),
    destinationStops: tripType === "multi_city" ? destinationStops : undefined,
    returnToOrigin: getBoolean(planning.returnToOrigin ?? planning.return_to_origin, true),
    flexibleCityOrder: getBoolean(planning.flexibleCityOrder ?? planning.flexible_city_order, false),
    flexibleDates: getBoolean(planning.flexibleDates ?? planning.flexible_dates, false),
    startDate,
    endDate,
    daysCount,
    travelersCount: travelers.adults + travelers.children + (travelers.infants || 0),
    travelers,
    rooms: getPositiveNumber(planning.rooms) || 1,
    bedPreference: getString(planning.bedPreference || planning.bed_preference) || "No preference",
    budgetAmount: getFirstPositiveNumber(trip.budget_amount, planning.budgetAmount, planning.budget_amount, planning.budget_total) || 1,
    budgetCurrency: getFirstString(trip.budget_currency, planning.budgetCurrency, planning.budget_currency) || "CAD",
    budgetIncludesFlights: getFirstBoolean(true, trip.budget_includes_flights, planning.budgetIncludesFlights, planning.budget_includes_flights),
    budgetIncludesHotel: getFirstBoolean(true, trip.budget_includes_hotel, planning.budgetIncludesHotel, planning.budget_includes_hotel),
    budgetIncludesActivities: getBoolean(planning.budgetIncludesActivities ?? planning.budget_includes_activities, true),
    travelStyle: getFirstString(trip.travel_style, planning.travelStyle, planning.travel_style) || "Balanced",
    interests: Array.isArray(trip.interests) ? cleanTextArray(trip.interests) : cleanTextArray(planning.interests),
    pace: getString(planning.pace) || "Balanced",
    walkingTolerance: getString(planning.walkingTolerance || planning.walking_tolerance) || "Medium",
    accommodationPreference: getFirstString(trip.accommodation_preference, planning.accommodationPreference, planning.accommodation_preference) || "Not sure",
    transportationPreference: getFirstString(trip.transportation_preference, planning.transportationPreference, planning.transportation_preference) || "Mixed",
    accessibilityNeeds: getString(planning.accessibilityNeeds || planning.accessibility_needs),
    dietaryPreference: getString(planning.dietaryPreference || planning.dietary_preference),
    specialNotes: getFirstString(trip.special_notes, planning.specialNotes, planning.special_notes),
    language: normalizeLocale(language || getString(planning.language)),
    priceDiscoveryId: getFirstString(trip.latest_price_discovery_id, planning.priceDiscoveryId, planning.price_discovery_id) || null,
    budgetConstraint: getString(planning.budgetConstraint || planning.budget_constraint) || undefined,
    constraints: normalizeTravelConstraints(planning.constraints),
    explicitRequirements: normalizeExplicitRequirements(planning.explicitRequirements || planning.explicit_requirements)
  };
}

function validatePayload(payload: TripPlannerPayload) {
  if (!payload.origin || payload.origin.trim().length < 2) return "Please choose or enter your origin before continuing.";
  if (!payload.destination || payload.destination.trim().length < 2) return "Please choose or enter a destination before continuing.";
  if (payload.tripType === "multi_city" && (!payload.destinationStops || payload.destinationStops.length < 2)) {
    return "Please add at least two cities for a multi-city trip.";
  }
  const dateRange = calculateTripDateRange(payload.startDate, payload.endDate);
  if (!dateRange.ok) return dateRange;
  if (!payload.budgetAmount) return "Budget amount is required.";
  return "";
}

function invalidTripDatesResponse(range: TripDateRangeResult) {
  const message =
    range.errorCode === "END_BEFORE_START"
      ? "End date must be after or the same as the start date."
      : range.errorCode === "INVALID_DATES"
        ? "Enter valid start and end dates."
        : "Start date and end date are required.";

  return NextResponse.json(
    {
      ok: false,
      code: "INVALID_TRIP_DATES",
      message,
      error: message
    },
    { status: 400 }
  );
}

function paymentRequiredResponse(tripId: string, message?: string) {
  return NextResponse.json(
    {
      ok: false,
      error: "PAYMENT_REQUIRED",
      message: message || "You’ve already used your account’s free itinerary. Payment is required to generate another itinerary.",
      tripId,
      previewUrl: `/trip/${tripId}?payment=required`,
      checkout: {
        itinerary: "/api/stripe/checkout/itinerary",
        features: "/api/stripe/checkout/features",
        completeTrip: "/api/stripe/checkout/complete-trip",
        bundle: "/api/stripe/checkout/bundle"
      }
    },
    { status: 402 }
  );
}

async function activeGenerationResponse(params: {
  supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;
  userId: string;
  tripId: string;
  trip: Record<string, unknown>;
  payload: TripPlannerPayload;
  requestId: string;
  requestOrigin: string;
}) {
  const progress = publicStagedGenerationProgress(params.trip.metadata, params.tripId);
  // 409-STORM FIX (2026-10-29): forward the ACTIVE job's version.
  // The old call omitted generationVersion, defaulted to the BRAIN
  // key, missed an active zero-engine job, INSERTed, and collided
  // with the active-trip index on every duplicate-generate request.
  // (The RPC path now also ignores key mismatches, so this is
  // defense-in-depth: the route is correct even standalone.)
  const activeVersion = await findActiveGenerationJobVersion({
    supabase: params.supabase,
    tripId: params.tripId,
    userId: params.userId
  });
  const queueResult = await createOrResumeGenerationJob({
    supabase: params.supabase,
    tripId: params.tripId,
    userId: params.userId,
    payload: params.payload,
    generationVersion: activeVersion || undefined,
    reason: "duplicate_generate_resume"
  });
  if (queueResult.ok) {
    await markQueueFromLegacyState({
      supabase: params.supabase,
      tripId: params.tripId,
      userId: params.userId,
      metadata: params.trip.metadata
    });
  } else {
    logGenerationDiagnostic("generation_queue_resume_failed", {
      requestId: params.requestId,
      route: "/api/trips/generate",
      tripId: params.tripId,
      supabaseHost: getPublicSupabaseHost(),
      errorCode: queueResult.error
    });
  }
  const queueState = queueResult.ok
    ? publicQueueProgress(
        await getGenerationQueueForTripAdmin({ tripId: params.tripId, userId: params.userId }),
        params.trip.metadata,
        params.tripId
      )
    : null;
  logGenerationDiagnostic("generation_active_job_resumed", {
    requestId: params.requestId,
    route: "/api/trips/generate",
    tripId: params.tripId,
    supabaseHost: getPublicSupabaseHost(),
    status: 202,
    completedDayCount: progress?.completedDayCount ?? 0,
    totalDayCount: progress?.totalDayCount ?? 0
  });
  scheduleStagedGenerationAdvance({
    tripId: params.tripId,
    origin: params.requestOrigin,
    reason: "duplicate_generate_resume",
    requestId: params.requestId,
    // Pack-wedge fix (2026-11-18): the chain runs inside after()
    // under the generate route's 300 s cap; its drives are capped
    // at that deadline minus the host margin.
    hostDeadlineMs: Date.now() + GENERATE_HOST_LIFETIME_MS
  });
  return NextResponse.json(
    {
      ok: true,
      status: "generating",
      error: null,
      code: "ITINERARY_GENERATING",
      tripId: params.tripId,
      previewUrl: `/trip/${params.tripId}?generating=1`,
      message: "This itinerary is already being generated. Resuming the existing job.",
      staged: true,
      aiUsed: false,
      locked: false,
      progress,
      queue: queueState
    },
    { status: 202 }
  );
}

async function ensureDurableGenerationQueue(params: {
  supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;
  userId: string;
  tripId: string;
  payload: TripPlannerPayload;
  requestId: string;
  priority?: number;
  userPlan?: string | null;
  paidPriority?: boolean;
  queuePriorityReason?: string | null;
  duplicateRequestKey?: string | null;
  generationVersion?: string;
}) {
  const result = await createOrResumeGenerationJob({
    supabase: params.supabase,
    tripId: params.tripId,
    userId: params.userId,
    payload: params.payload,
    priority: params.priority,
    userPlan: params.userPlan,
    paidPriority: params.paidPriority,
    queuePriorityReason: params.queuePriorityReason,
    duplicateRequestKey: params.duplicateRequestKey,
    generationVersion: params.generationVersion,
    reason: "generate_route"
  });

  if (result.ok) return result;

  logGenerationDiagnostic("generation_queue_create_failed", {
    requestId: params.requestId,
    route: "/api/trips/generate",
    tripId: params.tripId,
    supabaseHost: getPublicSupabaseHost(),
    status: queueTableMissing(result.error) ? 503 : 500,
    errorCode: result.error
  });

  return result;
}

/**
 * KF-2 (M6b) companion to the creation-order fix in finalizeItinerary:
 * the staged state is now persisted BEFORE the queue job is created,
 * so any failure after that persistence (queue unavailable, or a
 * throw after start persisted the state) must not leave a
 * NON-TERMINAL generation state behind on a trip this route resets
 * to draft — that is the job-without-driver / state-without-job
 * orphan shape in reverse. Best-effort: re-read the trip, and if a
 * non-terminal staged state is present, persist it back as a
 * terminal failure (same metadata merge shape persistState uses in
 * stagedItineraryGeneration: the full current metadata with only the
 * `generation` document replaced). Terminal states are left alone.
 */
async function failPersistedGenerationState(params: {
  supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;
  userId: string;
  tripId: string;
  errorCode: string;
  errorMessage: string;
}) {
  try {
    const { data: trip } = await params.supabase
      .from("roamly_trips")
      .select("metadata")
      .eq("id", params.tripId)
      .eq("user_id", params.userId)
      .maybeSingle();
    const metadata = getRecord(trip?.metadata);
    if (!metadata) return;
    const existing = getStagedGenerationState(metadata, params.tripId);
    if (!existing) return;
    if (existing.status === "complete" || existing.status === "failed" || existing.status === "partially_failed") return;
    const now = new Date().toISOString();
    await params.supabase
      .from("roamly_trips")
      .update({
        metadata: {
          ...metadata,
          generation: {
            ...existing,
            status: "failed",
            currentStage: "failed",
            lastError: params.errorMessage,
            lastErrorCode: params.errorCode,
            completedAt: now,
            updatedAt: now,
            worker: null
          }
        }
      })
      .eq("id", params.tripId)
      .eq("user_id", params.userId);
  } catch {
    // Best effort only — the caller's own error response stands.
  }
}

async function finalizeItinerary(params: {
  supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;
  userId: string;
  userEmail?: string | null;
  tripId: string;
  payload: TripPlannerPayload;
  requestId: string;
  requestOrigin: string;
  gateContext?: GateFlowContext | null;
}) {
  const serverDateRange = calculateTripDateRange(params.payload.startDate, params.payload.endDate);
  if (!serverDateRange.ok) return invalidTripDatesResponse(serverDateRange);
  const serverDaysCount = serverDateRange.days || 1;
  const payload: TripPlannerPayload = { ...params.payload, daysCount: serverDaysCount };
  logGenerationDiagnostic("generation_finalize_start", {
    requestId: params.requestId,
    route: "/api/trips/generate",
    tripId: params.tripId,
    supabaseHost: getPublicSupabaseHost(),
    tripType: payload.tripType || "single_destination",
    daysCount: serverDaysCount,
    hasOrigin: Boolean(payload.origin),
    hasDestination: Boolean(payload.destination),
    hasDates: Boolean(payload.startDate && payload.endDate)
  });

  if (process.env.NODE_ENV === "development") {
    console.log("[Roamly generate] Inclusive trip days", {
      startDate: payload.startDate,
      endDate: payload.endDate,
      serverDaysCount
    });
  }

  const access = getRoamlyAccessForUser(params.userEmail);

  // Quality plan Phase 1 (2026-12-20): destination readiness tiers at
  // the sell/generate boundary, BEFORE the billing gate so a refused
  // destination never consumes a free itinerary or a paid unlock.
  // Tier C (thin pack or no pack) is not sold: the traveller sees a
  // still-building state, the waitlist capture records their email,
  // and readServingPack has already enqueued the rebuild — Tier C is
  // a queue, not a wall. Tier A/B are unchanged. QA/tester accounts
  // bypass so the daily frontier test keeps hunting thin cities.
  // Existing generated/paid trips are untouched (this guards only
  // generation START). I4 carve-out is sell-boundary only; serving
  // reads still stale-while-revalidate. A tier-check failure (deps
  // unavailable, geocoder outage) fails OPEN to the existing path —
  // blocking every generation on a tier lookup would be worse than
  // the thin trip it prevents; the failure is logged.
  const tierDeps = buildEngineRuntimeDeps(params.supabase);
  if (tierDeps && !access.hasQaAccess) {
    try {
      const stops =
        payload.tripType === "multi_city" && payload.destinationStops?.length
          ? payload.destinationStops.map((place) => ({
              ...payload,
              destination: place.value,
              destinationCity: place.city || place.value,
              destinationCountry: place.country || payload.destinationCountry
            }))
          : [payload];
      for (const stopPayload of stops) {
        const destinationId = await resolveDestinationId(tierDeps, stopPayload);
        const serving = await readServingPack(tierDeps.packStore, destinationId);
        const tier =
          serving.state === "ready" && serving.pack
            ? destinationTier(serving.pack.dto.counts, serving.pack.dto.builtAt)
            : destinationTier(null, null);
        const decision = sellBoundaryTierDecision(tier, { qaTester: false });
        if (!decision.allow) {
          const destinationName =
            stopPayload.destinationCity || stopPayload.destination || "this destination";
          await recordAppEvent(params.supabase, {
            userId: params.userId,
            eventType: "destination_waitlist",
            metadata: {
              tripId: params.tripId,
              destination: destinationName,
              destinationId,
              tier,
              email: params.userEmail || null
            }
          });
          logGenerationDiagnostic("generation_tier_blocked", {
            requestId: params.requestId,
            route: "/api/trips/generate",
            tripId: params.tripId,
            supabaseHost: getPublicSupabaseHost(),
            status: 409,
            errorCode: decision.error
          });
          return NextResponse.json(
            {
              ok: false,
              error: decision.error,
              tier,
              waitlist: true,
              message:
                `We're still building ${destinationName} — our place data there isn't ` +
                `good enough yet to plan a trip we'd charge for. Nothing has been charged. ` +
                `We've added you to the waitlist and will email you when it's ready.`
            },
            { status: 409 }
          );
        }
      }
    } catch (tierError) {
      logGenerationDiagnostic("generation_tier_check_failed_open", {
        requestId: params.requestId,
        route: "/api/trips/generate",
        tripId: params.tripId,
        supabaseHost: getPublicSupabaseHost(),
        status: 0,
        errorCode: tierError instanceof Error ? tierError.message : "TIER_CHECK_FAILED"
      });
    }
  }

  const canGenerate = await canGenerateFinalItinerary(params.supabase, params.userId, params.tripId, params.userEmail);

  if (!canGenerate.ok) {
    if (canGenerate.error === "ITINERARY_GENERATING" && canGenerate.trip?.id) {
      return activeGenerationResponse({
        supabase: params.supabase,
        userId: params.userId,
        tripId: params.tripId,
        trip: canGenerate.trip as Record<string, unknown>,
        payload,
        requestId: params.requestId,
        requestOrigin: params.requestOrigin
      });
    }

    await recordAppEvent(params.supabase, {
      userId: params.userId,
      eventType: "itinerary_generation_failed",
      metadata: {
        tripId: params.tripId,
        destination: payload.destination,
        error: canGenerate.error
      }
    });
    logGenerationDiagnostic("generation_access_blocked", {
      requestId: params.requestId,
      route: "/api/trips/generate",
      tripId: params.tripId,
      supabaseHost: getPublicSupabaseHost(),
      status: canGenerate.status || 500,
      errorCode: canGenerate.error
    });
    if (canGenerate.error === "PAYMENT_REQUIRED" && canGenerate.trip?.id) {
      await params.supabase
        .from("roamly_trips")
        .update({ status: "payment_required", itinerary_status: "payment_required" })
        .eq("id", params.tripId)
        .eq("user_id", params.userId);
      return paymentRequiredResponse(params.tripId, canGenerate.message);
    }

    return NextResponse.json(
      {
        ok: false,
        error: canGenerate.error,
        message: "message" in canGenerate ? canGenerate.message : undefined
      },
      { status: canGenerate.status || 500 }
    );
  }

  // Phase 6 (DESIGN §2.4): entry-gate enforcement, beside the billing
  // gate above. With ROAMLY_BUILD2_GATES_ENABLED off (the default) this
  // is inert. A mobile Build 2 flow without a green (READY) attestation
  // for its device is refused HERE — before the trip is marked
  // generating and before any generation job exists. Desktop flows
  // carry no gate (owner ruling 2026-10-21 18:54 ADT).
  const gateAdmin = createSupabaseAdminClient();
  const gateDecision = await enforceGenerationGate({
    store: gateAdmin ? createSupabaseGateStore(gateAdmin) : null,
    userId: params.userId,
    context: params.gateContext ?? null
  });
  if (!gateDecision.ok) {
    await recordAppEvent(params.supabase, {
      userId: params.userId,
      eventType: "itinerary_generation_failed",
      metadata: {
        tripId: params.tripId,
        destination: payload.destination,
        error: gateDecision.error
      }
    });
    logGenerationDiagnostic("generation_gate_blocked", {
      requestId: params.requestId,
      route: "/api/trips/generate",
      tripId: params.tripId,
      supabaseHost: getPublicSupabaseHost(),
      status: gateDecision.status,
      errorCode: gateDecision.error
    });
    return NextResponse.json(
      { ok: false, error: gateDecision.error, message: gateDecision.message },
      { status: gateDecision.status }
    );
  }

  const qaTester = access.hasQaAccess || ("qaTester" in canGenerate && canGenerate.qaTester === true);
  if (qaTester) {
    await markTripAsQaTester(params.supabase, params.userId, params.tripId, {
      qa_access_role: access.role,
      qa_generation: true
    });
  }

  await params.supabase
    .from("roamly_trips")
    .update({ status: "generating", itinerary_status: "generating", days_count: serverDaysCount })
    .eq("id", params.tripId)
    .eq("user_id", params.userId);
  await recordTripEvent(params.supabase, {
    userId: params.userId,
    tripId: params.tripId,
    eventType: "itinerary_generation_started",
    eventTitle: "Itinerary generation started",
    metadata: {
      tripType: payload.tripType || "single_destination",
      destination: payload.destination,
      stops: payload.destinationStops || [],
      daysCount: serverDaysCount,
      qa_tester: qaTester
    }
  });

  const priority = generationPriorityForEntitlement({
    unlockSource: "source" in canGenerate ? canGenerate.source : null,
    qaTester
  });
  const duplicateRequestKey = duplicateGenerationRequestKey({
    tripId: params.tripId,
    generationVersion: ROAMLY_BRAIN_VERSION,
    payloadFingerprint: [
      payload.origin,
      payload.destination,
      payload.startDate,
      payload.endDate,
      payload.budgetAmount,
      payload.budgetCurrency,
      payload.pace,
      payload.transportationPreference,
      payload.accommodationPreference
    ].join("|")
  });

  // Phase 5 (DESIGN §2.3): the zero-engine decision is made once, here,
  // at job creation. It requires BOTH the flag (default OFF) and the
  // engine runtime deps to be live; with either absent the incumbent
  // staged-AI path below runs exactly as before.
  const engineDeps = buildEngineRuntimeDeps(params.supabase);
  const useZeroEngine = engineDeps !== null && zeroEngineFlagEnabled();
  if (useZeroEngine) {
    logGenerationDiagnostic("generation_engine_selected", {
      requestId: params.requestId,
      route: "/api/trips/generate",
      tripId: params.tripId,
      generationVersion: ZERO_ENGINE_GENERATION_VERSION
    });
  }

  // KF-2 (M6b) CREATION ORDER: the staged generation state is
  // persisted FIRST (the try block below), and the durable queue job
  // is created only after it exists. The old order (job, then state)
  // meant a crash between the two left a queued job with no staged
  // state — unrecoverable, because the worker cannot invent the
  // state (GENERATION_JOB_NOT_FOUND loop). A crash in the new order
  // leaves state-without-job, which the stranded-generation recovery
  // sweep adopts and drives (class C, no_active_job). Job creation
  // reads only the payload (createOrResumeGenerationJob /
  // currentStagedLayerType), never the state, so the reorder changes
  // no creation semantics; every response below is unchanged.
  let state: Awaited<ReturnType<typeof startStagedItineraryGeneration>>;
  try {
    if (useZeroEngine && engineDeps) {
      const engineContext = await prepareEngineGenerationContext({
        supabase: params.supabase,
        userId: params.userId,
        tripId: params.tripId,
        payload
      });
      state = await startEngineGeneration({
        store: engineDeps.store,
        tripId: params.tripId,
        userId: params.userId,
        payload,
        requestId: params.requestId,
        unlockSource: canGenerate.source,
        qaTester,
        context: engineContext
      });
    } else {
      const context = await prepareStagedGenerationContext({
        supabase: params.supabase,
        userId: params.userId,
        tripId: params.tripId,
        payload
      });
      state = await startStagedItineraryGeneration({
        supabase: params.supabase,
        userId: params.userId,
        tripId: params.tripId,
        payload: {
          ...payload,
          priceDiscoveryId: context.priceDiscoveryId,
          budgetConstraint: context.budgetConstraint
        },
        requestId: params.requestId,
        unlockSource: canGenerate.source,
        qaTester,
        context
      });
    }
  } catch (error) {
    const generationError =
      error instanceof StagedGenerationError
        ? error
        : new StagedGenerationError(
            "Roamly could not start itinerary generation. Please try again in a moment.",
            "STAGED_GENERATION_START_FAILED",
            502
          );
    await params.supabase
      .from("roamly_trips")
      .update({ status: "draft", itinerary_status: "draft" })
      .eq("id", params.tripId)
      .eq("user_id", params.userId);
    // KF-2 (M6b): start may have persisted the staged state before
    // throwing; this route just reset the trip, so the just-persisted
    // state must be failed too — never left non-terminal behind.
    await failPersistedGenerationState({
      supabase: params.supabase,
      userId: params.userId,
      tripId: params.tripId,
      errorCode: generationError.code,
      errorMessage: generationError.message
    });
    await recordTripEvent(params.supabase, {
      userId: params.userId,
      tripId: params.tripId,
      eventType: "itinerary_generation_failed",
      eventTitle: "Itinerary generation failed",
      eventBody: generationError.message,
      metadata: {
        destination: payload.destination,
        error: generationError.code,
        staged: true
      }
    });
    logGenerationDiagnostic("generation_ai_error_response", {
      requestId: params.requestId,
      route: "/api/trips/generate",
      tripId: params.tripId,
      supabaseHost: getPublicSupabaseHost(),
      status: generationError.status,
      errorCode: generationError.code
    });
    return NextResponse.json(
      {
        ok: false,
        error: generationError.code,
        message: generationError.message
      },
      { status: generationError.status }
    );
  }

  // KF-2 (M6b): the queue job is created only now that the staged
  // state exists (see the creation-order note above the try block).
  // If the queue is unavailable, the route fails the whole request
  // exactly as before — and, because the state now exists, fails the
  // just-persisted state alongside the trip reset so nothing
  // non-terminal is left behind.
  const queueResult = await ensureDurableGenerationQueue({
    supabase: params.supabase,
    userId: params.userId,
    tripId: params.tripId,
    payload,
    requestId: params.requestId,
    priority: priority.priority,
    userPlan: priority.userPlan,
    paidPriority: priority.paidPriority,
    queuePriorityReason: priority.queuePriorityReason,
    duplicateRequestKey,
    generationVersion: useZeroEngine ? ZERO_ENGINE_GENERATION_VERSION : undefined
  });
  if (!queueResult.ok) {
    await params.supabase
      .from("roamly_trips")
      .update({ status: "draft", itinerary_status: "draft" })
      .eq("id", params.tripId)
      .eq("user_id", params.userId);
    await failPersistedGenerationState({
      supabase: params.supabase,
      userId: params.userId,
      tripId: params.tripId,
      errorCode: "ROAMLY_GENERATION_QUEUE_UNAVAILABLE",
      errorMessage: queueResult.error
    });
    logGenerationDiagnostic("generation_queue_unavailable", {
      requestId: params.requestId,
      route: "/api/trips/generate",
      tripId: params.tripId,
      supabaseHost: getPublicSupabaseHost(),
      status: queueTableMissing(queueResult.error) ? 503 : 500,
      errorCode: queueResult.error
    });
    return NextResponse.json(
      {
        ok: false,
        error: queueResult.error,
        code: "ROAMLY_GENERATION_QUEUE_UNAVAILABLE",
        message: "Roamly could not safely queue this itinerary. Please try again in a moment."
      },
      { status: queueTableMissing(queueResult.error) ? 503 : 500 }
    );
  }

  logGenerationDiagnostic("generation_staged_job_started", {
    requestId: params.requestId,
    route: "/api/trips/generate",
    tripId: params.tripId,
    supabaseHost: getPublicSupabaseHost(),
    totalDayCount: state.totalDayCount,
    batchCount: Object.keys(state.batches).length,
    progress: publicStagedGenerationProgress({ generation: state }, params.tripId)
  });

  await markQueueFromLegacyState({
    supabase: params.supabase,
    tripId: params.tripId,
    userId: params.userId,
    metadata: { generation: state }
  });
  const queueState = publicQueueProgress(
    await getGenerationQueueForTripAdmin({ tripId: params.tripId, userId: params.userId }),
    { generation: state },
    params.tripId
  );

  await recordTripEvent(params.supabase, {
    userId: params.userId,
    tripId: params.tripId,
    eventType: "itinerary_generation_progress",
    eventTitle: "Itinerary generation started",
    metadata: {
      staged: true,
      source: canGenerate.source,
      qa_tester: qaTester,
      tripType: payload.tripType || "single_destination",
      destination: payload.destination,
      daysCount: serverDaysCount,
      totalDayCount: state.totalDayCount,
      batchCount: Object.keys(state.batches).length
    }
  });

  logGenerationDiagnostic("generation_route_response", {
    requestId: params.requestId,
    route: "/api/trips/generate",
    tripId: params.tripId,
    supabaseHost: getPublicSupabaseHost(),
    status: 202,
    staged: true,
    previewUrlPresent: true,
    totalDayCount: state.totalDayCount,
    batchCount: Object.keys(state.batches).length
  });

  scheduleStagedGenerationAdvance({
    tripId: params.tripId,
    origin: params.requestOrigin,
    reason: "generation_job_created",
    requestId: params.requestId,
    // Pack-wedge fix (2026-11-18): the chain runs inside after()
    // under the generate route's 300 s cap; its drives are capped
    // at that deadline minus the host margin.
    hostDeadlineMs: Date.now() + GENERATE_HOST_LIFETIME_MS
  });

  return NextResponse.json(
    {
      ok: true,
      status: "queued",
      tripId: params.tripId,
      previewUrl: `/trip/${params.tripId}?generating=1`,
      message: "We’re building your itinerary. You can leave this page—we’ll email you when it’s ready.",
      staged: true,
      aiUsed: false,
      locked: false,
      unlockSource: canGenerate.source,
      qaTester,
      progress: publicStagedGenerationProgress({ generation: state }, params.tripId),
      queue: queueState
    },
    { status: 202 }
  );
}


async function checkRoamlyGenerationSchema(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>) {
  if (!supabase) {
    return {
      ok: false,
      missing: ["supabase_client"]
    };
  }

  const required: Record<string, string[]> = {
    roamly_trips: [
      "id",
      "user_id",
      "title",
      "destination_name",
      "start_date",
      "end_date",
      "status",
      "metadata"
    ],
    roamly_trip_days: [
      "id",
      "trip_id",
      "day_number",
      "date",
      "title",
      "summary"
    ],
    roamly_activities: [
      "id",
      "trip_id",
      "trip_day_id",
      "title",
      "description",
      "category",
      "address",
      "sort_order",
      "status",
      "metadata"
    ],
    roamly_trip_usage: [
      "id",
      "user_id",
      "usage_date",
      "itinerary_generations"
    ]
  };

  const missing: string[] = [];

  for (const [table, columns] of Object.entries(required)) {
    const { error } = await supabase
      .from(table)
      .select(columns.join(","))
      .limit(1);

    if (error) {
      missing.push(`${table}: ${error.message}`);
    }
  }

  return {
    ok: missing.length === 0,
    missing
  };
}

type TripGenerationClient = NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;

export async function generateTripForActor(
  request: NextRequest,
  actor: { supabase: TripGenerationClient; user: { id: string; email?: string | null } },
  existingRequestId?: string
) {
  const requestId = existingRequestId || randomUUID();
  if (!existingRequestId) {
    logGenerationDiagnostic("generation_route_request_received", {
      requestId,
      route: request.nextUrl.pathname,
      supabaseHost: getPublicSupabaseHost(),
      method: request.method
    });
  }
  const { supabase, user } = actor;
  logGenerationDiagnostic("generation_route_auth_success", {
    requestId,
    route: request.nextUrl.pathname,
    supabaseHost: getPublicSupabaseHost(),
    authenticatedUserPresent: true
  });
  
  const schemaReady = await checkRoamlyGenerationSchema(supabase);
  if (!schemaReady.ok) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Roamly] Generation blocked because migrations are missing", schemaReady.missing);
    }
    logGenerationDiagnostic("generation_schema_blocked", {
      requestId,
      route: request.nextUrl.pathname,
      supabaseHost: getPublicSupabaseHost(),
      status: 503,
      errorCode: "ROAMLY_MIGRATIONS_REQUIRED",
      missingCount: schemaReady.missing.length
    });

    return NextResponse.json(
      {
        ok: false,
        code: "ROAMLY_MIGRATIONS_REQUIRED",
        message: "Roamly database migrations need to be applied before saving itinerary drafts.",
        missing: schemaReady.missing
      },
      { status: 503 }
    );
  }

  const access = getRoamlyAccessForUser(user.email);

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const requestLocale = getRequestLocale(request, getString(body.language));
  const existingTripId = getString(body.tripId);
  logGenerationDiagnostic("generation_route_body_parsed", {
    requestId,
    route: request.nextUrl.pathname,
    supabaseHost: getPublicSupabaseHost(),
    existingTripIdPresent: Boolean(existingTripId)
  });

  try {
    if (existingTripId) {
      const editable = await requireTripEditable(supabase, user.id, existingTripId);
      if (!editable.ok) {
        return NextResponse.json(
          {
            ok: false,
            error: editable.error,
            message: "message" in editable ? editable.message : undefined
          },
          { status: editable.status || 500 }
        );
      }

      const { data: trip, error: tripError } = await supabase
        .from("roamly_trips")
        .select("*")
        .eq("id", existingTripId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (tripError) {
        console.error("[Roamly generate] Existing trip lookup failed", {
          message: tripError.message,
          details: tripError.details,
          hint: tripError.hint,
          code: tripError.code
        });
        return NextResponse.json({ ok: false, error: tripError.message }, { status: 500 });
      }
      if (!trip) return NextResponse.json({ ok: false, error: "Trip not found." }, { status: 404 });

      const payload = payloadFromTrip(trip as Record<string, unknown>, requestLocale);
      const validation = validatePayload(payload);
      if (typeof validation === "object") return invalidTripDatesResponse(validation);
      if (validation) return NextResponse.json({ ok: false, error: validation, message: validation }, { status: 400 });

      return finalizeItinerary({
        supabase,
        userId: user.id,
        userEmail: user.email,
        tripId: existingTripId,
        payload,
        requestId,
        requestOrigin: request.nextUrl.origin,
        gateContext: gateFlowContextFromBody(body)
      });
    }

    const payload = cleanPayload(body, requestLocale);
    const validation = validatePayload(payload);
    if (typeof validation === "object") return invalidTripDatesResponse(validation);
    if (validation) return NextResponse.json({ ok: false, error: validation, message: validation }, { status: 400 });

    const title = `${payload.destination} ${payload.daysCount}-day itinerary`;
    const planningMetadata = buildTripPlanningMetadata(payload);
    const { data: trip, error: insertError } = await supabase
      .from("roamly_trips")
      .insert({
        user_id: user.id,
        title,
        destination_name: payload.destination,
        destination_city: payload.destinationCity || null,
        destination_country: payload.destinationCountry || null,
        destination_region: payload.destinationRegion || null,
        start_date: payload.startDate || null,
        end_date: payload.endDate || null,
        days_count: payload.daysCount,
        status: "draft",
        itinerary_status: "draft",
        itinerary_locked: false,
        itinerary_payment_status: "unpaid",
        tracking_unlocked: false,
        metadata: {
          planning: planningMetadata,
          ...(access.hasQaAccess ? { qa_tester: true, qa_access_role: access.role } : {})
        }
      })
      .select("id")
      .single();

    if (insertError) {
      console.error("[Roamly generate] Draft trip insert failed", {
        message: insertError.message,
        details: insertError.details,
        hint: insertError.hint,
        code: insertError.code
      });

      return NextResponse.json(
        {
          ok: false,
          error: insertError.message,
          details: insertError.details,
          hint: insertError.hint,
          code: insertError.code,
          // The guest sees `message`, never the raw DB text above.
          message: GENERATION_TRIP_SAVE_FAILED_MESSAGE,
          setupHint: "Run the Roamly Supabase migrations before saving itinerary drafts."
        },
        { status: 500 }
      );
    }

    return finalizeItinerary({
      supabase,
      userId: user.id,
      userEmail: user.email,
      tripId: trip.id,
      payload,
      requestId,
      requestOrigin: request.nextUrl.origin,
      gateContext: gateFlowContextFromBody(body)
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Itinerary generation failed.";
    console.error("[Roamly generate] Unhandled generation failure", error);
    await recordAppEvent(supabase, {
      userId: user.id,
      eventType: "itinerary_generation_failed",
      metadata: {
        tripId: existingTripId || null,
        destination: getString(body.destination),
        error: message
      }
    });
    logGenerationDiagnostic("generation_route_unhandled_error_response", {
      requestId,
      route: request.nextUrl.pathname,
      supabaseHost: getPublicSupabaseHost(),
      status: 500,
      errorCode: "ITINERARY_GENERATION_UNHANDLED"
    });
    return NextResponse.json(
      {
        ok: false,
        error: message,
        // The guest sees `message`, never the raw error above.
        message: GENERATION_START_FAILED_MESSAGE,
        setupHint: isMissingTableError(message) ? "Run supabase/migrations/20260705_roamly_itinerary_locking.sql." : undefined
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const requestId = randomUUID();
  logGenerationDiagnostic("generation_route_request_received", {
    requestId,
    route: request.nextUrl.pathname,
    supabaseHost: getPublicSupabaseHost(),
    method: request.method
  });
  const auth = await requireUser();
  if (!auth.ok) {
    logGenerationDiagnostic("generation_route_auth_failed", {
      requestId,
      route: request.nextUrl.pathname,
      supabaseHost: getPublicSupabaseHost(),
      status: auth.response.status,
      errorCode: "AUTH_REQUIRED"
    });
    return auth.response;
  }

  return generateTripForActor(request, auth, requestId);
}
