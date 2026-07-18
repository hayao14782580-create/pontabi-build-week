export type DurablePhotoJob = {
  placeId: string;
  photoSourceUrl: string;
  uploadedPath?: string;
};

export type PhotoJobDependencies = {
  upload: (placeId: string, sourceUrl: string) => Promise<string>;
  checkpoint: (job: DurablePhotoJob) => Promise<void>;
  ensureSpot?: () => Promise<void>;
  patchPhoto: (placeId: string, path: string) => Promise<void>;
};

/** Carries the latest durable stage so a caller can retry without re-uploading. */
export class PhotoJobFailure extends Error {
  constructor(
    public readonly job: DurablePhotoJob,
    public readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'PhotoJobFailure';
  }
}

/**
 * Advances a photo job through upload -> row existence -> DB patch.
 * The uploaded path is checkpointed before PATCH, so a kill or PATCH failure
 * resumes at PATCH and never downloads/uploads the same image unnecessarily.
 */
export async function advancePhotoJob(
  job: DurablePhotoJob,
  deps: PhotoJobDependencies,
): Promise<{ job: DurablePhotoJob; path: string }> {
  let current = job;
  try {
    if (!current.uploadedPath) {
      const uploadedPath = await deps.upload(current.placeId, current.photoSourceUrl);
      current = { ...current, uploadedPath };
      await deps.checkpoint(current);
    }
    const path = current.uploadedPath;
    if (!path) throw new Error('photo upload completed without a storage path');
    if (deps.ensureSpot) await deps.ensureSpot();
    await deps.patchPhoto(current.placeId, path);
    return { job: current, path };
  } catch (error) {
    throw new PhotoJobFailure(current, error);
  }
}
