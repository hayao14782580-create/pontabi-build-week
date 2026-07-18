import type { Spot } from '../data/spots';

export type PendingSpotOverlay = {
  placeId: string;
  spot?: Spot;
  photoUrl?: string;
};

/** Never lets a fresh server snapshot downgrade a photo already shown locally. */
export function mergeSpotSnapshots(
  previous: Spot[],
  fresh: Spot[],
  pending: PendingSpotOverlay[] = [],
): Spot[] {
  const previousById = new Map(previous.map((spot) => [spot.id, spot]));
  const pendingById = new Map(pending.map((item) => [item.placeId, item]));
  const freshIds = new Set(fresh.map((spot) => spot.id));

  const pendingOnly = pending
    .filter((item) => !freshIds.has(item.placeId) && item.spot)
    .map((item) => item.spot!);

  const mergedFresh = fresh.map((serverSpot) => {
    const local = previousById.get(serverSpot.id);
    const overlay = pendingById.get(serverSpot.id);
    return {
      ...(overlay?.spot ?? {}),
      ...(local ?? {}),
      ...serverSpot,
      photoUrl: serverSpot.photoUrl ?? local?.photoUrl ?? overlay?.photoUrl ?? overlay?.spot?.photoUrl,
    };
  });

  return [...pendingOnly, ...mergedFresh];
}

export function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 10));
  return Math.min(30_000 * 2 ** exponent, 6 * 60 * 60 * 1000);
}
