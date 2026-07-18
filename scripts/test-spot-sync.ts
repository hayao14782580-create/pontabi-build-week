import assert from 'node:assert/strict';

import { advancePhotoJob, PhotoJobFailure } from '../src/lib/photoJob';
import { mergeSpotSnapshots, retryDelayMs } from '../src/lib/spotSync';
import type { Spot } from '../src/data/spots';

function spot(id: string, photoUrl?: string): Spot {
  return {
    id,
    name: id,
    category: 'Sight',
    emoji: '📸',
    rating: 0,
    area: 'Test',
    latitude: 35,
    longitude: 139,
    savedFrom: 'link',
    dwell: 30,
    photoUrl,
    saveCount: 0,
    userRatingCount: 0,
  };
}

async function main() {
  const temporary = 'https://example.supabase.co/functions/v1/places-photo?name=temporary';
  const permanent = 'https://example.supabase.co/storage/v1/object/public/spot-photos/a.jpg';

  assert.equal(
    mergeSpotSnapshots([spot('a', temporary)], [spot('a')])[0].photoUrl,
    temporary,
    'a DB snapshot without photo_path must not erase a shown temporary photo',
  );
  assert.equal(
    mergeSpotSnapshots([spot('a', temporary)], [spot('a', permanent)])[0].photoUrl,
    permanent,
    'a permanent server photo must replace the temporary photo',
  );
  assert.equal(
    mergeSpotSnapshots([], [], [{ placeId: 'a', spot: spot('a', temporary), photoUrl: temporary }])[0].photoUrl,
    temporary,
    'an app-kill restart must restore a pending spot from the durable overlay',
  );

  const calls: string[] = [];
  const checkpoints: string[] = [];
  const first = await advancePhotoJob(
    { placeId: 'a', photoSourceUrl: temporary },
    {
      upload: async () => { calls.push('upload'); return 'a.jpg'; },
      checkpoint: async (job) => { calls.push('checkpoint'); checkpoints.push(job.uploadedPath ?? ''); },
      ensureSpot: async () => { calls.push('ensure'); },
      patchPhoto: async () => { calls.push('patch'); },
    },
  );
  assert.deepEqual(calls, ['upload', 'checkpoint', 'ensure', 'patch']);
  assert.equal(first.path, 'a.jpg');
  assert.deepEqual(checkpoints, ['a.jpg']);

  let uploadCount = 0;
  let failedJob;
  try {
    await advancePhotoJob(
      { placeId: 'b', photoSourceUrl: temporary },
      {
        upload: async () => { uploadCount++; return 'b.jpg'; },
        checkpoint: async () => {},
        patchPhoto: async () => { throw new Error('DB offline'); },
      },
    );
    assert.fail('PATCH failure should keep the job pending');
  } catch (error) {
    assert.ok(error instanceof PhotoJobFailure);
    failedJob = (error as PhotoJobFailure).job;
    assert.equal(failedJob.uploadedPath, 'b.jpg');
  }

  await advancePhotoJob(failedJob!, {
    upload: async () => { uploadCount++; return 'should-not-run.jpg'; },
    checkpoint: async () => {},
    patchPhoto: async () => {},
  });
  assert.equal(uploadCount, 1, 'a PATCH retry must not re-download or re-upload');

  try {
    await advancePhotoJob(
      { placeId: 'c', photoSourceUrl: temporary },
      {
        upload: async () => { throw new Error('offline'); },
        checkpoint: async () => assert.fail('a failed download must not advance the checkpoint'),
        patchPhoto: async () => assert.fail('a failed download must not PATCH'),
      },
    );
    assert.fail('download failure should keep the job pending');
  } catch (error) {
    assert.ok(error instanceof PhotoJobFailure);
    assert.equal((error as PhotoJobFailure).job.photoSourceUrl, temporary);
    assert.equal((error as PhotoJobFailure).job.uploadedPath, undefined);
  }

  let ensureUploadCount = 0;
  let ensureFailedJob;
  try {
    await advancePhotoJob(
      { placeId: 'd', photoSourceUrl: temporary },
      {
        upload: async () => { ensureUploadCount++; return 'd.jpg'; },
        checkpoint: async () => {},
        ensureSpot: async () => { throw new Error('spot row unavailable'); },
        patchPhoto: async () => assert.fail('PATCH must wait for the spot row'),
      },
    );
    assert.fail('row failure should keep the uploaded photo checkpoint');
  } catch (error) {
    assert.ok(error instanceof PhotoJobFailure);
    ensureFailedJob = (error as PhotoJobFailure).job;
    assert.equal(ensureFailedJob.uploadedPath, 'd.jpg');
  }
  await advancePhotoJob(ensureFailedJob!, {
    upload: async () => { ensureUploadCount++; return 'should-not-run.jpg'; },
    checkpoint: async () => {},
    ensureSpot: async () => {},
    patchPhoto: async () => {},
  });
  assert.equal(ensureUploadCount, 1, 'row recovery must resume after the completed upload');

  assert.equal(retryDelayMs(1), 30_000);
  assert.equal(retryDelayMs(2), 60_000);
  assert.equal(retryDelayMs(20), 6 * 60 * 60 * 1000);

  console.log('spot sync failure-injection tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
