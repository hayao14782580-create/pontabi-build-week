import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import * as Sentry from '@sentry/react-native';

// ---------------------------------------------------------------------------
// ShareProgressContext — high-frequency UI state for the global progress pills
// and toast. Separated from AppDataContext to avoid re-rendering the entire
// data tree on every progress tick.
// ---------------------------------------------------------------------------
export type QueueProgress = { done: number; total: number; lastName?: string } | null;

type ShareProgressValue = {
  queueProgress: QueueProgress;
  queueRemaining: number;
  toastMessage: string | null;
  setQueueProgress: (v: QueueProgress) => void;
  setQueueRemaining: (v: number) => void;
  showToast: (message: string) => void;
};

const ShareProgressContext = createContext<ShareProgressValue | null>(null);

export function useShareProgress(): ShareProgressValue {
  const ctx = useContext(ShareProgressContext);
  if (!ctx) throw new Error('useShareProgress must be used within AppProvider');
  return ctx;
}

// Module-level callback for the "Continue" button in the progress overlay.
// index.tsx registers processQueue here so the overlay can trigger it without
// a context dependency on the tab screen.
let _continueCallback: (() => void) | null = null;
export function registerContinueCallback(cb: () => void) { _continueCallback = cb; }
export function clearContinueCallback() { _continueCallback = null; }
export function triggerContinue() { _continueCallback?.(); }

import { fetchSpots, fetchSpotsByIds, insertSpot, patchSpotPhoto, recordSave, translateSpotNames, type SaveSource, type Spot, type SpotInsertMeta } from '../data/spots';
import { SEED_LISTS, type List } from '../data/lists';
import { SEED_TRIPS, type Trip, type TripConstraints, type DropReason, type EngineAssumptions, type TripTransport } from '../data/trips';
import { pushUserState, pullUserState, fetchMySavedPlaceIds } from '../data/userState';
import { planTrip } from '../lib/tripEngine';
import { fetchPlaceDetails, getPhotoUrl } from '../lib/googlePlaces';
import { advancePhotoJob, PhotoJobFailure } from '../lib/photoJob';
import { mergeSpotSnapshots, retryDelayMs, type PendingSpotOverlay } from '../lib/spotSync';
import { PhotoPersistenceError, spotPhotoUrl, uploadSpotPhoto } from '../lib/supabase';
import {
  clearPostLoginSyncCallback,
  clearResetCallback,
  registerPostLoginSync,
  registerResetCallback,
} from './appStoreBridge';

const STORAGE_KEY = 'pontabi:v1';
const OUTBOX_KEY = 'pontabi.outbox';
const PHOTO_REPAIR_KEY = 'pontabi.photoRepairAttempts';
const OUTBOX_FLUSH_THROTTLE_MS = 15_000;
const PHOTO_REPAIR_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const PHOTO_REPAIR_BATCH_SIZE = 5;

function updateGeneratedTripTitleDayCount(title: string, dayCount: number): string {
  if (/\s\d+日間$/.test(title)) {
    return title.replace(/\s\d+日間$/, ` ${dayCount}日間`);
  }
  if (/\s\d+\s+days?$/i.test(title)) {
    return title.replace(/\s\d+\s+days?$/i, ` ${dayCount} days`);
  }
  return title;
}

// ---------------------------------------------------------------------------
// Persistent write outbox — survives app kill. Failed background writes are
// serialized here so they can be replayed on next launch or foreground.
// ---------------------------------------------------------------------------

type OutboxRecordSave = {
  id: string; at: number; attempts: number; nextAttemptAt?: number;
  kind: 'recordSave';
  placeId: string; source: string; sourceUrl?: string; sourceTitle?: string;
};

type OutboxPhotoUpload = {
  id: string; at: number; attempts: number; nextAttemptAt?: number;
  kind: 'photoUpload';
  placeId: string; photoSourceUrl: string;
  uploadedPath?: string;
  // New saves include their row payload so photo PATCH can first guarantee
  // that the independently-written spot row exists. Legacy jobs omit it.
  spotPayload?: OutboxInsertSpotPayload;
};

// Serializable subset of Spot + address + photoPath + meta needed by insertSpot.
type OutboxInsertSpotPayload = {
  spot: Spot;
  address?: string;
  photoPath?: string;
  meta: SpotInsertMeta;
};

type OutboxInsertSpot = {
  id: string; at: number; attempts: number; nextAttemptAt?: number;
  kind: 'insertSpot';
  payload: OutboxInsertSpotPayload;
};

export type OutboxEntry = OutboxRecordSave | OutboxPhotoUpload | OutboxInsertSpot;

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
type OutboxEntryInit = DistributiveOmit<OutboxEntry, 'id' | 'at' | 'attempts' | 'nextAttemptAt'>;

// --- AsyncStorage helpers (best-effort, never throw) -----------------------
// All outbox mutations are serialized through a promise chain: load→modify→save
// is not atomic, so concurrent failures could otherwise clobber each other.
let outboxChain: Promise<unknown> = Promise.resolve();
function withOutboxLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = outboxChain.then(fn, fn);
  outboxChain = next.catch(() => {});
  return next;
}

async function loadOutbox(): Promise<OutboxEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(OUTBOX_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as OutboxEntry[];
  } catch {
    return [];
  }
}

async function saveOutbox(entries: OutboxEntry[]): Promise<void> {
  await AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(entries));
}

function persistOutboxEntry(entry: OutboxEntry): Promise<void> {
  return withOutboxLock(async () => {
    const entries = await loadOutbox();
    // Dedupe guard: replace existing entry with same kind+placeId
    const placeId = outboxPlaceId(entry);
    const filtered = entries.filter((e) => !(e.kind === entry.kind && outboxPlaceId(e) === placeId));
    filtered.push(entry);
    await saveOutbox(filtered);
  });
}

function createOutboxEntry(entry: OutboxEntryInit): OutboxEntry {
  return {
    ...entry,
    id: genId('obx'),
    at: Date.now(),
    attempts: 0,
  } as OutboxEntry;
}

function outboxPlaceId(entry: OutboxEntry): string {
  if (entry.kind === 'insertSpot') return entry.payload.spot.id;
  return entry.placeId;
}

async function clearOutbox(): Promise<void> {
  try {
    await AsyncStorage.removeItem(OUTBOX_KEY);
  } catch {
    // best-effort
  }
}

function pendingOverlays(entries: OutboxEntry[]): PendingSpotOverlay[] {
  const byId = new Map<string, PendingSpotOverlay>();
  for (const entry of entries) {
    const placeId = outboxPlaceId(entry);
    const current = byId.get(placeId) ?? { placeId };
    if (entry.kind === 'insertSpot') current.spot = entry.payload.spot;
    if (entry.kind === 'photoUpload') {
      current.photoUrl = entry.uploadedPath ? spotPhotoUrl(entry.uploadedPath) : entry.photoSourceUrl;
      current.spot ??= entry.spotPayload?.spot;
    }
    byId.set(placeId, current);
  }
  return [...byId.values()];
}
const DEFAULT_COVER = require('../../assets/cities/tokyo.png');

type Persisted = {
  savedSpotIds: string[];
  bookmarked: Record<string, boolean>;
  notes: Record<string, string>;
  lists: List[];
  trips: Trip[];
  // Whether the user has completed onboarding. Persisted because anonymous
  // sign-in means "has a session" can no longer gate the onboarding screen
  // (every user always has a session now).
  hasOnboarded: boolean;
};

type DayTarget = number | 'unplanned';

// The frequently-changing data slice. Components that render this data must
// subscribe to it (via useApp or useAppData) and re-render when it changes.
type AppData = Persisted & {
  ready: boolean;
  spotsLoaded: boolean;
  spots: Spot[];
};

// The action / read-helper slice. Every member has a *stable identity* for the
// lifetime of the provider (built once, reads live data through refs), so a
// component that only dispatches actions never re-renders when AppState
// changes. Read helpers (getSpot/isSaved/isBookmarked) are included here for
// backward compatibility: they read the latest data via refs, so callers that
// subscribe through useApp always see fresh results. A component that consumes
// ONLY the actions slice (useAppActions) will not re-render on data changes —
// so only migrate a screen to useAppActions if it does not render derived data
// reactively.
type AppActions = {
  setHasOnboarded: (value: boolean) => void;
  getSpot: (id: string) => Spot | undefined;
  addSpot: (spot: Spot, address?: string, source?: SaveSource, sourceUrl?: string, sourceTitle?: string) => Promise<void>;
  isSaved: (id: string) => boolean;
  toggleSave: (id: string) => void;
  isBookmarked: (id: string) => boolean;
  toggleBookmark: (id: string) => void;
  setNote: (id: string, text: string) => void;
  createList: (name: string, emoji: string) => string;
  deleteList: (id: string) => void;
  addSpotToList: (listId: string, spotId: string) => void;
  removeSpotFromList: (listId: string, spotId: string) => void;
  createTrip: (title: string, spotIds: string[], numDays: number, constraints?: TripConstraints) => Promise<string>;
  regenerateTrip: (tripId: string, overrides: Partial<TripConstraints> & { numDays?: number }) => Promise<boolean>;
  deleteTrip: (id: string) => void;
  moveSpotToDay: (tripId: string, spotId: string, target: DayTarget) => void;
  swapTripSpot: (tripId: string, candidateId: string, dayIndex: number, replacedId: string) => void;
  reorderDay: (tripId: string, dayIndex: number, spotIds: string[]) => void;
  setDayTransport: (tripId: string, dayIndex: number, transport: TripTransport) => void;
  setDayStart: (tripId: string, dayIndex: number, minutes: number) => void;
};

// The full store surface returned by useApp() — unchanged from before the
// context split, so every existing `const { ... } = useApp()` keeps working.
type Store = AppData & AppActions;

const initial: Persisted = {
  savedSpotIds: [],
  bookmarked: {},
  notes: {},
  lists: SEED_LISTS,
  trips: SEED_TRIPS,
  hasOnboarded: false,
};

// Serialize all writes to the main local state. addSpot uses the same chain to
// durably add savedSpotIds before it lets the UI announce completion.
let stateWriteChain: Promise<unknown> = Promise.resolve();
function queueStateWrite(value: Persisted): Promise<void> {
  const next = stateWriteChain.then(() =>
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(value)),
  );
  stateWriteChain = next.catch(() => {});
  return next;
}

function persistSavedSpotIdBeforeUI(placeId: string, fallback: Persisted): Promise<void> {
  const next = stateWriteChain.then(async () => {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    let disk = fallback;
    if (raw) {
      try {
        disk = { ...initial, ...JSON.parse(raw) };
      } catch {
        disk = fallback;
      }
    }
    if (disk.savedSpotIds.includes(placeId)) return;
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...disk,
      savedSpotIds: [placeId, ...disk.savedSpotIds],
    }));
  });
  stateWriteChain = next.catch(() => {});
  return next;
}

// Two contexts, one store. Splitting the changing data (AppDataContext) from
// the stable actions (AppActionsContext) lets action-only consumers avoid
// re-rendering on every data change. useApp() composes both to preserve the
// original single-object API.
const AppDataContext = createContext<AppData | null>(null);
const AppActionsContext = createContext<AppActions | null>(null);

let nextId = 0;
const genId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}_${(nextId++).toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

function expandDayTransports(dayCount: number, assumptions: EngineAssumptions): TripTransport[] {
  const transports = assumptions.regions.flatMap((region) =>
    Array.from({ length: region.days }, () => region.transport),
  );
  return Array.from({ length: dayCount }, (_, index) => transports[index] ?? 'walk+transit');
}

// ---------------------------------------------------------------------------
// Cloud state sync helpers
// ---------------------------------------------------------------------------
const CLOUD_PUSH_DEBOUNCE_MS = 3_000;

// Extract only the known Persisted keys from an arbitrary object, validating
// shape defensively so a corrupt/stale server payload never crashes the app.
function validatePersistedPayload(raw: Record<string, unknown>): Partial<Persisted> {
  const result: Partial<Persisted> = {};
  if (Array.isArray(raw.savedSpotIds) && raw.savedSpotIds.every((x: unknown) => typeof x === 'string')) {
    result.savedSpotIds = raw.savedSpotIds as string[];
  }
  if (raw.bookmarked && typeof raw.bookmarked === 'object' && !Array.isArray(raw.bookmarked)) {
    result.bookmarked = raw.bookmarked as Record<string, boolean>;
  }
  // PRIVACY: notes are stored in the user's own RLS-protected row.
  // No other user can read them. This is a deliberate product decision.
  if (raw.notes && typeof raw.notes === 'object' && !Array.isArray(raw.notes)) {
    result.notes = raw.notes as Record<string, string>;
  }
  if (Array.isArray(raw.lists)) {
    const validLists = (raw.lists as unknown[]).filter(
      (l): l is List =>
        !!l && typeof l === 'object' && typeof (l as List).id === 'string' &&
        typeof (l as List).name === 'string' && Array.isArray((l as List).spotIds),
    );
    result.lists = validLists;
  }
  if (Array.isArray(raw.trips)) {
    const validTrips = (raw.trips as unknown[]).filter(
      (t): t is Trip =>
        !!t && typeof t === 'object' && typeof (t as Trip).id === 'string' &&
        typeof (t as Trip).title === 'string' && Array.isArray((t as Trip).days),
    );
    result.trips = validTrips;
  }
  if (typeof raw.hasOnboarded === 'boolean') {
    result.hasOnboarded = raw.hasOnboarded;
  }
  return result;
}

// Merge server payload with current local state. Local wins for notes/bookmarks;
// lists/trips are concat-deduped by id (local first); savedSpotIds are unioned.
function mergePersistedStates(local: Persisted, server: Partial<Persisted>): Persisted {
  // savedSpotIds: union (local order first, then server-only additions)
  const localSavedSet = new Set(local.savedSpotIds);
  const mergedSavedSpotIds = [
    ...local.savedSpotIds,
    ...(server.savedSpotIds ?? []).filter((id) => !localSavedSet.has(id)),
  ];

  // lists: concat deduped by id (local first)
  const localListIds = new Set(local.lists.map((l) => l.id));
  const mergedLists = [
    ...local.lists,
    ...(server.lists ?? []).filter((l) => !localListIds.has(l.id)),
  ];

  // trips: concat deduped by id (local first)
  const localTripIds = new Set(local.trips.map((t) => t.id));
  const mergedTrips = [
    ...local.trips,
    ...(server.trips ?? []).filter((t) => !localTripIds.has(t.id)),
  ];

  // notes/bookmarked: server first, local overwrites (local wins)
  const mergedNotes = { ...(server.notes ?? {}), ...local.notes };
  const mergedBookmarked = { ...(server.bookmarked ?? {}), ...local.bookmarked };

  return {
    savedSpotIds: mergedSavedSpotIds,
    bookmarked: mergedBookmarked,
    notes: mergedNotes,
    lists: mergedLists,
    trips: mergedTrips,
    hasOnboarded: local.hasOnboarded || server.hasOnboarded || false,
  };
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<Persisted>(initial);
  const [spots, setSpots] = useState<Spot[]>([]);
  const [ready, setReady] = useState(false);
  const [spotsLoaded, setSpotsLoaded] = useState(false);
  const hydrated = useRef(false);
  // Guard: don't push to cloud until initial load/restore has completed,
  // to avoid overwriting a good server copy with empty/seed state on cold start.
  const cloudSyncReady = useRef(false);
  const cloudPushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addingSpots = useRef(new Set<string>());
  const outboxFlushing = useRef(false);
  const outboxLastFlush = useRef(0);

  const flushOutbox = useCallback(async (force = false) => {
    if (outboxFlushing.current) return;
    if (!force && Date.now() - outboxLastFlush.current < OUTBOX_FLUSH_THROTTLE_MS) return;
    outboxFlushing.current = true;
    outboxLastFlush.current = Date.now();
    try {
      const entries = await loadOutbox();
      if (entries.length === 0) return;
      const now = Date.now();
      const processedIds = new Set(entries.map((e) => e.id));
      const kept: OutboxEntry[] = [];
      for (const entry of entries) {
        if (!force && entry.nextAttemptAt && entry.nextAttemptAt > now) {
          kept.push(entry);
          continue;
        }
        try {
          let photoPath: string | undefined;
          if (entry.kind === 'recordSave') {
            await recordSave(entry.placeId, entry.source as SaveSource, entry.sourceUrl, entry.sourceTitle);
          } else if (entry.kind === 'insertSpot') {
            const { spot, address, photoPath: initialPhotoPath, meta } = entry.payload;
            await insertSpot(spot, address, initialPhotoPath, meta);
            addingSpots.current.delete(spot.id);
          } else {
            const result = await advancePhotoJob(entry, {
              upload: uploadSpotPhoto,
              checkpoint: (job) => persistOutboxEntry({ ...entry, ...job }),
              ensureSpot: entry.spotPayload
                ? () => insertSpot(
                    entry.spotPayload!.spot,
                    entry.spotPayload!.address,
                    entry.spotPayload!.photoPath,
                    entry.spotPayload!.meta,
                  )
                : undefined,
              patchPhoto: patchSpotPhoto,
            });
            photoPath = result.path;
            setSpots((list) => list.map((spot) =>
              spot.id === entry.placeId ? { ...spot, photoUrl: spotPhotoUrl(result.path) } : spot,
            ));
          }
          console.log(`[outbox] flushed ${entry.kind} ${entry.id}`);
          if (photoPath) console.log(`[outbox] permanent photo ready for ${entry.kind === 'photoUpload' ? entry.placeId : ''}`);
        } catch (error) {
          const attempts = entry.attempts + 1;
          let failedEntry: OutboxEntry = error instanceof PhotoJobFailure && entry.kind === 'photoUpload'
            ? { ...entry, ...error.job, attempts }
            : { ...entry, attempts };

          // Re-acquire the photo resource name only after repeated source
          // download failures. Place ID is known, so search is never repeated.
          const rootError = error instanceof PhotoJobFailure ? error.cause : error;
          if (
            failedEntry.kind === 'photoUpload' &&
            !failedEntry.uploadedPath &&
            attempts >= 3 &&
            rootError instanceof PhotoPersistenceError &&
            rootError.stage === 'download'
          ) {
            const details = await fetchPlaceDetails(failedEntry.placeId, { refreshPhoto: true }).catch(() => null);
            if (details?.photoName) {
              failedEntry = {
                ...failedEntry,
                photoSourceUrl: getPhotoUrl(details.photoName),
                attempts: 0,
              };
            }
          }

          failedEntry = {
            ...failedEntry,
            nextAttemptAt: Date.now() + retryDelayMs(Math.max(1, failedEntry.attempts)),
          };
          kept.push(failedEntry);
          const message = rootError instanceof Error ? rootError.message : String(rootError);
          console.warn(`[outbox] ${entry.kind} failed for ${outboxPlaceId(entry)}: ${message}`);
          Sentry.captureMessage(`outbox ${entry.kind} failed`, {
            level: 'warning',
            tags: { syncKind: entry.kind },
            extra: { placeId: outboxPlaceId(entry), attempts, message },
          });
        }
      }
      // Merge under the lock: entries persisted WHILE this flush ran must not
      // be clobbered by the final write.
      await withOutboxLock(async () => {
        const current = await loadOutbox();
        const addedDuringFlush = current.filter((e) => !processedIds.has(e.id));
        await saveOutbox([...kept, ...addedDuringFlush]);
      });
    } finally {
      outboxFlushing.current = false;
    }
  }, []);

  const repairMissingPhotos = useCallback(async (
    snapshot: Spot[],
    savedSpotIds: string[],
    existingEntries: OutboxEntry[],
  ) => {
    const pendingPhotoIds = new Set(
      existingEntries.filter((entry) => entry.kind === 'photoUpload').map(outboxPlaceId),
    );
    const spotById = new Map(snapshot.map((spot) => [spot.id, spot]));
    const rawAttempts = await AsyncStorage.getItem(PHOTO_REPAIR_KEY).catch(() => null);
    let attempts: Record<string, number> = {};
    if (rawAttempts) {
      try { attempts = JSON.parse(rawAttempts); } catch { attempts = {}; }
    }
    const now = Date.now();
    const candidates = savedSpotIds
      .map((id) => spotById.get(id))
      .filter((spot): spot is Spot => !!spot && !spot.photoUrl && !pendingPhotoIds.has(spot.id))
      .filter((spot) => now - (attempts[spot.id] ?? 0) >= PHOTO_REPAIR_COOLDOWN_MS)
      .slice(0, PHOTO_REPAIR_BATCH_SIZE);

    let queuedAny = false;
    for (const spot of candidates) {
      attempts[spot.id] = Date.now();
      const details = await fetchPlaceDetails(spot.id, { refreshPhoto: true }).catch(() => null);
      if (!details?.photoName) continue;
      const photoSourceUrl = getPhotoUrl(details.photoName);
      const entry = createOutboxEntry({
        kind: 'photoUpload',
        placeId: spot.id,
        photoSourceUrl,
      });
      // Persist before exposing the recovered temporary URL in the UI.
      await persistOutboxEntry(entry);
      queuedAny = true;
      setSpots((list) => list.map((item) =>
        item.id === spot.id && !item.photoUrl ? { ...item, photoUrl: photoSourceUrl } : item,
      ));
    }
    await AsyncStorage.setItem(PHOTO_REPAIR_KEY, JSON.stringify(attempts)).catch(() => {});
    if (queuedAny) flushOutbox(true);
  }, [flushOutbox]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      flushOutbox(true);
    });
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') flushOutbox();
    }, 30_000);
    return () => {
      sub.remove();
      clearInterval(interval);
    };
  }, [flushOutbox]);

  // Register reset callback so sign-out can clear user-scoped persisted state.
  useEffect(() => {
    registerResetCallback(() => {
      setState(initial);
      setSpots([]);
      requestedSpotIds.current.clear();
      addingSpots.current.clear();
      AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
      AsyncStorage.removeItem(PHOTO_REPAIR_KEY).catch(() => {});
      clearOutbox();
    });
    return clearResetCallback;
  }, []);

  // Register post-login sync callback. After Apple/Google sign-in succeeds,
  // pull the server payload and merge with current local state so that a user
  // who saved spots while anonymous keeps them alongside their cloud backup.
  useEffect(() => {
    registerPostLoginSync(() => {
      (async () => {
        try {
          const serverPayload = await pullUserState();
          if (serverPayload) {
            const validated = validatePersistedPayload(serverPayload);
            setState((s) => {
              const merged = mergePersistedStates(s, validated);
              // Push the merged result back to the server so both sides converge.
              pushUserState(merged).catch((e) =>
                console.warn('[cloudSync] post-login push failed:', e),
              );
              return merged;
            });
            console.log('[cloudSync] merged server state after sign-in');
          } else {
            // No server state yet — push current local state as the first backup.
            const current = stateRef.current;
            pushUserState({
              savedSpotIds: current.savedSpotIds,
              bookmarked: current.bookmarked,
              notes: current.notes,
              lists: current.lists,
              trips: current.trips,
              hasOnboarded: current.hasOnboarded,
            }).catch((e) => console.warn('[cloudSync] initial push failed:', e));
          }
        } catch (e) {
          console.warn('[cloudSync] post-login sync failed:', e);
        }
      })();
    });
    return clearPostLoginSyncCallback;
  }, []);

  // Load persisted state, then the spots from Supabase (single source of truth).
  useEffect(() => {
    (async () => {
      let restoredState = initial;
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw) {
          restoredState = { ...initial, ...JSON.parse(raw) };
          setState(restoredState);
        }
      } catch {
        // Corrupt store — fall back to seed and warn the user
        const wasCorrupt = await AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
        if (wasCorrupt !== null) {
          // Data existed but couldn't be parsed — notify user
          Alert.alert(
            'Data Recovery',
            'Your local data was corrupted and has been reset. Your saved spots will reload from the server.',
          );
        }
      }
      hydrated.current = true;
      setReady(true);

      const startupOutbox = await loadOutbox();
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10_000);
        const loaded = await Promise.race([
          fetchSpots(),
          new Promise<never>((_, reject) => {
            controller.signal.addEventListener('abort', () =>
              reject(new Error('fetchSpots timeout')),
            );
          }),
        ]);
        clearTimeout(timeout);
        const merged = mergeSpotSnapshots([], loaded, pendingOverlays(startupOutbox));
        // A fresh DB row with photo_path=null must never erase a temporary URL
        // restored from the durable outbox.
        setSpots((prev) => mergeSpotSnapshots(prev, loaded, pendingOverlays(startupOutbox)));
        repairMissingPhotos(merged, restoredState.savedSpotIds, startupOutbox);
        // NOTE: Previously, first-run auto-populated savedSpotIds with ALL fetched
        // spots. Removed: new users now start with an empty saved list (the home
        // empty state with the share CTA shows). Onboarding uses demo data directly.
      } catch {
        // Offline startup still restores pending spots and their temporary
        // photos from the durable outbox, then resumes writes when connectivity
        // returns.
        setSpots((prev) => mergeSpotSnapshots(prev, [], pendingOverlays(startupOutbox)));
      } finally {
        setSpotsLoaded(true);
        // Fire-and-forget: flush the persistent outbox after startup completes.
        flushOutbox(true);
      }

      // Cloud restore: if local state is "empty" (fresh install or cleared),
      // try to pull from the server. This runs after both local hydration and
      // spots fetch so we know whether local data exists.
      try {
        const currentState = stateRef.current;
        const isEmpty =
          currentState.savedSpotIds.length === 0 &&
          currentState.lists.length === 0 &&
          currentState.trips.length === 0;
        if (isEmpty) {
          const serverPayload = await pullUserState();
          if (serverPayload) {
            const validated = validatePersistedPayload(serverPayload);
            setState((s) => ({ ...s, ...validated }));
            console.log('[cloudSync] restored state from server');
          } else {
            // Fallback for pre-sync users: rebuild savedSpotIds from spot_saves
            const placeIds = await fetchMySavedPlaceIds();
            if (placeIds.length > 0) {
              setState((s) => ({ ...s, savedSpotIds: placeIds }));
              console.log(`[cloudSync] rebuilt savedSpotIds from ${placeIds.length} spot_saves rows`);
            }
          }
        }
      } catch (e) {
        console.warn('[cloudSync] startup restore failed:', e);
      }

      // All load/restore done — enable cloud push.
      cloudSyncReady.current = true;
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist on change (after hydration so we never overwrite with seed).
  useEffect(() => {
    if (!hydrated.current) return;
    queueStateWrite(state).catch(() => {});
  }, [state]);

  // Cloud push: debounce 3s after any persisted-state change. Skip until
  // initial load/restore completes (cloudSyncReady) so we never push
  // empty state over a good server copy on cold start.
  useEffect(() => {
    if (!hydrated.current || !cloudSyncReady.current) return;
    if (cloudPushTimer.current) clearTimeout(cloudPushTimer.current);
    cloudPushTimer.current = setTimeout(() => {
      const { savedSpotIds, bookmarked, notes, lists, trips, hasOnboarded } = state;
      pushUserState({ savedSpotIds, bookmarked, notes, lists, trips, hasOnboarded }).catch((e) =>
        console.warn('[cloudSync] push failed:', e),
      );
    }, CLOUD_PUSH_DEBOUNCE_MS);
    return () => {
      if (cloudPushTimer.current) clearTimeout(cloudPushTimer.current);
    };
  }, [state]);

  // Live views of the changing data, kept in refs so the stable action closures
  // (built once, below) always read the latest values instead of a stale copy
  // captured at creation time. Rebuilt only when their source changes, then
  // mirrored into refs during render — equivalent cost to the previous
  // per-render Map/Set construction inside the old api useMemo.
  const spotMap = useMemo(() => new Map(spots.map((s) => [s.id, s])), [spots]);
  const savedSet = useMemo(() => new Set(state.savedSpotIds), [state.savedSpotIds]);

  // The startup fetch can leave places the user refers to unloaded: it is capped
  // at 1000 rows, it may have failed, and signing in restores IDs after it ran.
  // Fetch exactly those. Each ID is requested once unless the request fails, in
  // which case it is retried on the next foreground.
  const requestedSpotIds = useRef(new Set<string>());
  const [spotRetry, setSpotRetry] = useState(0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') setSpotRetry((n) => n + 1);
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!spotsLoaded) return;
    const referenced = [
      ...state.savedSpotIds,
      ...state.lists.flatMap((l) => l.spotIds),
      ...state.trips.flatMap((trip) => [
        ...(trip.sourceSpotIds ?? []), ...trip.days.flatMap((d) => d.spotIds), ...trip.unplanned,
      ]),
    ];
    const missing = [...new Set(referenced)].filter(
      (id) => !spotMap.has(id) && !requestedSpotIds.current.has(id),
    );
    if (missing.length === 0) return;
    missing.forEach((id) => requestedSpotIds.current.add(id));
    fetchSpotsByIds(missing)
      .then((fetched) => {
        if (fetched.length === 0) return;
        setSpots((list) => {
          const have = new Set(list.map((spot) => spot.id));
          return [...list, ...fetched.filter((spot) => !have.has(spot.id))];
        });
      })
      .catch((error) => {
        missing.forEach((id) => requestedSpotIds.current.delete(id));
        console.warn('[spots] failed to load referenced places:', error);
      });
  }, [spotsLoaded, spotMap, state.savedSpotIds, state.lists, state.trips, spotRetry]);
  const spotMapRef = useRef(spotMap);
  const savedSetRef = useRef(savedSet);
  const stateRef = useRef(state);
  spotMapRef.current = spotMap;
  savedSetRef.current = savedSet;
  stateRef.current = state;

  // The action slice. Built once (empty deps) so its identity — and every
  // member's identity — is stable for the provider's lifetime. All reads go
  // through refs/functional setState updates, so stability never means
  // staleness.
  const actions = useMemo<AppActions>(() => {
    const patchTrip = (tripId: string, fn: (t: Trip) => Trip) =>
      setState((s) => ({ ...s, trips: s.trips.map((t) => (t.id === tripId ? fn(t) : t)) }));

    return {
      setHasOnboarded: (value) => setState((s) => ({ ...s, hasOnboarded: value })),
      getSpot: (id) => spotMapRef.current.get(id),
      addSpot: async (spot, address, source = 'link', sourceUrl, sourceTitle) => {
        if (addingSpots.current.has(spot.id)) return;
        addingSpots.current.add(spot.id);
        const durableSpot = sourceUrl ? { ...spot, sourceUrl } : spot;
        try {
          const isNew = !spotMapRef.current.has(durableSpot.id);
          const orig = durableSpot as Spot & {
            primaryType?: string | null;
            types?: string[] | null;
            primaryTypeDisplay?: string | null;
            businessStatus?: string | null;
            userRatingCount?: number | null;
            priceLevel?: string | null;
            googleMapsUri?: string | null;
          };
          const meta: SpotInsertMeta = {
            primaryType: orig.primaryType,
            types: orig.types,
            primaryTypeDisplay: orig.primaryTypeDisplay,
            businessStatus: orig.businessStatus,
            userRatingCount: orig.userRatingCount,
            priceLevel: orig.priceLevel,
            googleMapsUri: orig.googleMapsUri,
          };
          const spotPayload: OutboxInsertSpotPayload = { spot: durableSpot, address, meta };
          const entries: OutboxEntry[] = [];
          if (isNew) {
            entries.push(createOutboxEntry({ kind: 'insertSpot', payload: spotPayload }));
          }
          if (durableSpot.photoUrl && !durableSpot.photoUrl.includes('/storage/v1/object/public/spot-photos/')) {
            entries.push(createOutboxEntry({
              kind: 'photoUpload',
              placeId: durableSpot.id,
              photoSourceUrl: durableSpot.photoUrl,
              spotPayload,
            }));
          }
          entries.push(createOutboxEntry({
            kind: 'recordSave',
            placeId: durableSpot.id,
            source,
            sourceUrl: sourceUrl ?? durableSpot.sourceUrl,
            sourceTitle,
          }));

          // This is the durable completion boundary. If iOS kills the app after
          // these awaits, startup restores the spot/photo and resumes every
          // unfinished write. The completion UI is not shown before this point.
          for (const entry of entries) await persistOutboxEntry(entry);
          await persistSavedSpotIdBeforeUI(durableSpot.id, stateRef.current);

          setSpots((list) => {
            const existing = list.find((item) => item.id === durableSpot.id);
            if (!existing) return [durableSpot, ...list];
            if (!existing.photoUrl && durableSpot.photoUrl) {
              return list.map((item) => item.id === durableSpot.id
                ? { ...item, photoUrl: durableSpot.photoUrl, sourceUrl: durableSpot.sourceUrl ?? item.sourceUrl }
                : item);
            }
            return list;
          });
          setState((current) => current.savedSpotIds.includes(durableSpot.id)
            ? current
            : { ...current, savedSpotIds: [durableSpot.id, ...current.savedSpotIds] });

          // Network work starts only after its recovery data is on disk.
          flushOutbox(true);

          if (!durableSpot.nameEn) {
            translateSpotNames([{ id: durableSpot.id, name: durableSpot.name, area: durableSpot.area }])
              .then((patches) => {
                const patch = patches[durableSpot.id];
                if (!patch) return;
                setSpots((list) => list.map((item) => item.id === durableSpot.id
                  ? { ...item, nameEn: patch.name_en ?? item.nameEn, areaEn: patch.area_en ?? item.areaEn }
                  : item));
              })
              .catch(() => {});
          }
        } finally {
          addingSpots.current.delete(spot.id);
        }
      },
      isSaved: (id) => savedSetRef.current.has(id),
      toggleSave: (id) =>
        setState((s) => ({
          ...s,
          savedSpotIds: s.savedSpotIds.includes(id)
            ? s.savedSpotIds.filter((x) => x !== id)
            : [...s.savedSpotIds, id],
        })),
      isBookmarked: (id) => !!stateRef.current.bookmarked[id],
      toggleBookmark: (id) =>
        setState((s) => ({ ...s, bookmarked: { ...s.bookmarked, [id]: !s.bookmarked[id] } })),
      // Notes are private: backed up only to the user's own RLS-protected row
      // (see data/userState.ts), never shown to other users.
      setNote: (id, text) => setState((s) => ({ ...s, notes: { ...s.notes, [id]: text } })),
      createList: (name, emoji) => {
        const id = genId('l');
        setState((s) => ({ ...s, lists: [{ id, name, emoji, spotIds: [] }, ...s.lists] }));
        return id;
      },
      deleteList: (id) => setState((s) => ({ ...s, lists: s.lists.filter((l) => l.id !== id) })),
      addSpotToList: (listId, spotId) =>
        setState((s) => ({
          ...s,
          lists: s.lists.map((l) =>
            l.id === listId && !l.spotIds.includes(spotId)
              ? { ...l, spotIds: [...l.spotIds, spotId] }
              : l,
          ),
        })),
      removeSpotFromList: (listId, spotId) =>
        setState((s) => ({
          ...s,
          lists: s.lists.map((l) =>
            l.id === listId ? { ...l, spotIds: l.spotIds.filter((x) => x !== spotId) } : l,
          ),
        })),
      createTrip: async (title, spotIds, numDays, constraints) => {
        const id = genId('t');
        const tripConstraints: TripConstraints = constraints ?? { mustVisit: [] };
        const tripSpots = spotIds.map((sid) => spotMapRef.current.get(sid)).filter((s): s is Spot => !!s);
        const result = await planTrip(tripSpots, numDays, tripConstraints);
        const dayTransports = expandDayTransports(result.days.length, result.assumptions);
        const days = result.days.map((d, index) => ({ spotIds: d.spotIds, transport: dayTransports[index] }));
        const reasonMap: Record<string, DropReason> = {};
        for (const cr of result.candidateReasons) reasonMap[cr.id] = cr.reason;
        setState((s) => ({
          ...s,
          trips: [{
            id, title,
            cover: tripSpots.find((s) => s.photoUrl)?.photoUrl ?? DEFAULT_COVER,
            days,
            unplanned: result.candidates,
            unplannedReasons: reasonMap,
            constraints: tripConstraints,
            suggestion: result.suggestion,
            usedLlm: result.usedLlm,
            sourceSpotIds: spotIds,
            assumptions: result.assumptions,
            dayLodging: result.dayLodging,
          }, ...s.trips],
        }));
        return id;
      },
      regenerateTrip: async (tripId, overrides) => {
        const trip = stateRef.current.trips.find((t) => t.id === tripId);
        if (!trip) return false;
        const baseConstraints: TripConstraints = trip.constraints ?? { mustVisit: [] };
        // Merge overrides into constraints
        const { numDays: newNumDays, ...constraintOverrides } = overrides;
        const mergedConstraints: TripConstraints = { ...baseConstraints, ...constraintOverrides };
        const spotIds = trip.sourceSpotIds ?? [
          ...trip.days.flatMap((d) => d.spotIds),
          ...trip.unplanned,
        ];
        const tripSpots = spotIds.map((sid) => spotMapRef.current.get(sid)).filter((s): s is Spot => !!s);
        const effectiveNumDays = newNumDays ?? trip.days.length;
        try {
          const result = await planTrip(tripSpots, effectiveNumDays, mergedConstraints);
          const dayTransports = expandDayTransports(result.days.length, result.assumptions);
          const days = result.days.map((d, index) => ({
            spotIds: d.spotIds,
            transport: trip.days[index]?.transport ?? dayTransports[index],
          }));
          const reasonMap: Record<string, DropReason> = {};
          for (const cr of result.candidateReasons) reasonMap[cr.id] = cr.reason;
          setState((s) => ({
            ...s,
            trips: s.trips.map((t) =>
              t.id === tripId
                ? {
                    ...t,
                    title: newNumDays == null
                      ? t.title
                      : updateGeneratedTripTitleDayCount(t.title, days.length),
                    days,
                    unplanned: result.candidates,
                    unplannedReasons: reasonMap,
                    constraints: mergedConstraints,
                    suggestion: result.suggestion,
                    usedLlm: result.usedLlm,
                    assumptions: result.assumptions,
                    dayLodging: result.dayLodging,
                  }
                : t,
            ),
          }));
          return true;
        } catch (err) {
          console.warn('[regenerateTrip] failed:', err);
          return false;
        }
      },
      deleteTrip: (id) =>
        setState((s) => {
          // Cascade: a Trip is self-contained (days/unplanned/constraints all
          // live on the object), and no other persisted store slice keys off a
          // tripId — savedSpotIds/bookmarked/notes are spot-keyed and lists
          // reference spots, not trips — so removing the trip fully cleans up
          // store state. (Navigating away from a deleted trip's detail screen
          // is handled in the app/ layer.)
          if (!s.trips.some((t) => t.id === id)) return s;
          return { ...s, trips: s.trips.filter((t) => t.id !== id) };
        }),
      moveSpotToDay: (tripId, spotId, target) =>
        patchTrip(tripId, (t) => {
          // Only allow moving spots that actually exist in the store
          if (!spotMapRef.current.has(spotId)) return t;
          const days = t.days.map((d) => ({ ...d, spotIds: d.spotIds.filter((x) => x !== spotId) }));
          const unplanned = t.unplanned.filter((x) => x !== spotId);
          if (target === 'unplanned') return { ...t, days, unplanned: [...unplanned, spotId] };
          if (days.length === 0) return { ...t, days, unplanned: [...unplanned, spotId] };
          const di = Math.max(0, Math.min(target, days.length - 1));
          // Prevent duplicate: only add if not already present on the target day
          if (!days[di].spotIds.includes(spotId)) {
            days[di] = { ...days[di], spotIds: [...days[di].spotIds, spotId] };
          }
          return { ...t, days, unplanned };
        }),
      swapTripSpot: (tripId, candidateId, dayIndex, replacedId) =>
        patchTrip(tripId, (t) => {
          if (!spotMapRef.current.has(candidateId) || !spotMapRef.current.has(replacedId)) return t;
          if (!t.unplanned.includes(candidateId) || dayIndex < 0 || dayIndex >= t.days.length) return t;
          const replaceIndex = t.days[dayIndex].spotIds.indexOf(replacedId);
          if (replaceIndex < 0) return t;

          const days = [...t.days];
          const spotIds = [...days[dayIndex].spotIds];
          spotIds[replaceIndex] = candidateId;
          days[dayIndex] = { ...days[dayIndex], spotIds };

          const unplanned = t.unplanned.map((id) => id === candidateId ? replacedId : id);
          const unplannedReasons = { ...(t.unplannedReasons ?? {}) };
          delete unplannedReasons[candidateId];
          unplannedReasons[replacedId] = 'noRoom';
          return { ...t, days, unplanned, unplannedReasons };
        }),
      reorderDay: (tripId, dayIndex, spotIds) =>
        patchTrip(tripId, (t) => {
          if (dayIndex < 0 || dayIndex >= t.days.length) return t;
          // Deduplicate while preserving order
          const seen = new Set<string>();
          const deduped = spotIds.filter((id) => {
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
          });
          const days = [...t.days];
          days[dayIndex] = { ...days[dayIndex], spotIds: deduped };
          return { ...t, days };
        }),
      setDayTransport: (tripId, dayIndex, transport) =>
        patchTrip(tripId, (t) => {
          if (dayIndex < 0 || dayIndex >= t.days.length) return t;
          const days = [...t.days];
          days[dayIndex] = { ...days[dayIndex], transport };
          return { ...t, days };
        }),
      setDayStart: (tripId, dayIndex, minutes) =>
        patchTrip(tripId, (t) => {
          if (dayIndex < 0 || dayIndex >= t.days.length) return t;
          const constraints: TripConstraints = t.constraints ?? { mustVisit: [] };
          const fallback = constraints.dayStartMinutes ?? 540;
          const dayStartMinutesByDay = Array.from(
            { length: t.days.length },
            (_, index) => constraints.dayStartMinutesByDay?.[index] ?? fallback,
          );
          dayStartMinutesByDay[dayIndex] = Math.max(0, Math.min(1410, Math.round(minutes / 30) * 30));
          return {
            ...t,
            constraints: { ...constraints, dayStartMinutesByDay },
          };
        }),
    };
    // Empty deps: actions are intentionally built once and read live data via
    // refs. setState / setSpots are stable from useState.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The data slice value. Changes identity only when the underlying data
  // changes — same trigger set as the old api useMemo — so subscribers
  // re-render exactly as before.
  const stateValue = useMemo<AppData>(
    () => ({ ...state, ready, spotsLoaded, spots }),
    [state, ready, spotsLoaded, spots],
  );

  // ShareProgress state — high-frequency UI updates for the global overlay.
  const [queueProgress, setQueueProgress] = useState<QueueProgress>(null);
  const [queueRemaining, setQueueRemaining] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToastMessage(message);
    toastTimer.current = setTimeout(() => setToastMessage(null), 2500);
  }, []);

  const shareProgressValue = useMemo<ShareProgressValue>(
    () => ({ queueProgress, queueRemaining, toastMessage, setQueueProgress, setQueueRemaining, showToast }),
    [queueProgress, queueRemaining, toastMessage, showToast],
  );

  return (
    <AppActionsContext.Provider value={actions}>
      <AppDataContext.Provider value={stateValue}>
        <ShareProgressContext.Provider value={shareProgressValue}>
          {children}
        </ShareProgressContext.Provider>
      </AppDataContext.Provider>
    </AppActionsContext.Provider>
  );
}

// Backward-compatible composite hook: returns the full store (data + actions)
// as a single object, exactly as before the context split. Subscribes to both
// contexts, so it re-renders on any data change — unchanged semantics.
export function useApp(): Store {
  const state = useContext(AppDataContext);
  const actions = useContext(AppActionsContext);
  if (!state || !actions) throw new Error('useApp must be used within AppProvider');
  return useMemo(() => ({ ...state, ...actions }), [state, actions]);
}

// Actions-only hook. Its value is stable for the provider's lifetime, so a
// component using only this hook never re-renders when app data changes. Use
// for screens that dispatch actions but do not reactively render store data.
export function useAppActions(): AppActions {
  const actions = useContext(AppActionsContext);
  if (!actions) throw new Error('useAppActions must be used within AppProvider');
  return actions;
}

// Data-only hook. Subscribes to the changing data slice. Equivalent to reading
// the data fields off useApp(), but without also pulling in the actions object.
export function useAppData(): AppData {
  const state = useContext(AppDataContext);
  if (!state) throw new Error('useAppData must be used within AppProvider');
  return state;
}
