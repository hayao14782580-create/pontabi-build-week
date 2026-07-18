export type TripTransport = 'car' | 'walk+transit';

export type TripDay = {
  // Spots planned for this day, in visiting order.
  spotIds: string[];
  // Day-specific transport. Optional for backwards compatibility with trips
  // created before per-day transport selection was introduced.
  transport?: TripTransport;
};

// Must-visit spot with optional fixed date/time (ticket, reservation).
export type MustVisit = {
  spotId: string;
  dayIndex?: number; // which day (0-based), if known
  timeMinutes?: number; // minutes from midnight, if time-locked
};

// Questionnaire answers that feed the engine.
export type TripConstraints = {
  // Where are you going? (area name — used for context, not engine logic)
  destination?: string;
  // When does the trip start? (enables day-of-week → closed-day checks)
  startDate?: string; // ISO date e.g. "2026-07-01"
  // Lodging: the spot the user is staying at (if decided)
  // Kept for backwards compat — single-lodging trips.
  lodgingSpotId?: string;
  // Multi-lodging: list of lodging spot IDs the user designated.
  // The ENGINE assigns each lodging to the region it geographically belongs to.
  // This avoids exposing region keys to the UI — the UI just passes a flat list.
  // When both lodgingSpotId and lodgingSpotIds are set, lodgingSpotId is merged
  // into lodgingSpotIds internally (union).
  lodgingSpotIds?: string[];
  // Must-visit spots (tickets, reservations)
  mustVisit: MustVisit[];
  // Day time window overrides (minutes from midnight). Defaults: 540 (9:00) / 1260 (21:00).
  // dayStartMinutes is retained for trips created before per-day starts were
  // introduced. New edits are stored in dayStartMinutesByDay.
  dayStartMinutes?: number;
  dayStartMinutesByDay?: number[];
  dayEndMinutes?: number;
  // Force a specific transport mode globally (overrides the engine's per-region
  // urban/rural inference). Set via the assumption chips UI.
  forceTransport?: 'car' | 'walk+transit';
};

export type DropReason =
  | 'noDwell' | 'closedAllDays' | 'categoryDup'
  | 'overBudget' | 'fullDayConflict' | 'noRoom' | 'llmDrop'
  | 'openingHoursConflict' | 'tooFar' | 'reservationConflict';

// Re-export engine assumptions so UI files can import from trips.ts.
export type { EngineAssumptions } from '../lib/tripEngine';

export type Trip = {
  id: string;
  title: string;
  cover: ReturnType<typeof require> | string;
  days: TripDay[];
  // Spots added to the trip but not yet assigned to a day.
  unplanned: string[];
  // Why each unplanned spot was dropped (parallel to unplanned[]).
  unplannedReasons?: Record<string, DropReason>;
  // Questionnaire-derived constraints (persisted for re-planning).
  constraints?: TripConstraints;
  // Engine suggestion, e.g. "あと1日あれば全スポット回れます"
  suggestion?: string;
  // false when the LLM planner failed and algorithmic fallback was used.
  usedLlm?: boolean;
  // The spot IDs that were fed into the engine (for regeneration).
  sourceSpotIds?: string[];
  // Engine assumptions (transport, regions, flights) — drives the chips UI.
  assumptions?: import('../lib/tripEngine').EngineAssumptions;
  // Per-day lodging anchor, aligned with days[]. null = no lodging that day.
  dayLodging?: (string | null)[];
};

// Trips start empty — the user builds them from their saved spots.
export const SEED_TRIPS: Trip[] = [];

// Pre-made guides: empty until real itineraries are authored against saved spots.
export const GUIDE_TRIPS: Trip[] = [];

export function getGuide(id: string): Trip | undefined {
  return GUIDE_TRIPS.find((g) => g.id === id);
}
