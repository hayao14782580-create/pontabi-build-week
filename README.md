# Pontabi

Pontabi turns travel inspiration scattered across social posts, screenshots, URLs, and notes into places people can actually use. A traveler can send an Instagram or TikTok post to Pontabi, confirm the extracted destination, save it to a visual map, organize it into a trip, and build a practical itinerary from the places they already care about.

## Why Pontabi

Travel ideas are easy to discover and hard to use. They remain buried in saved posts, screenshots, messages, and browser tabs. Pontabi closes the gap between inspiration and action:

1. Import a social post, URL, screenshot, or note.
2. Extract candidate place names and resolve them against real place data.
3. Save the confirmed places to a personal map.
4. Organize saved places into trips and day plans.
5. Keep the result available as a durable travel collection instead of another forgotten bookmark.

## Product experience

- Native iOS sharing through the Pontabi Share Extension
- Instagram and TikTok import guidance
- Text, URL, and screenshot place extraction
- Google Places resolution with a Supabase-backed cache
- Photo-backed place cards and a personal map
- Lists, trip organization, and itinerary planning
- Japanese and English localization
- Offline-tolerant import and photo recovery behavior

## OpenAI Build Week extension

Pontabi existed before the OpenAI Build Week submission period. The full app is the entrant's original product; the work below describes the meaningful extension completed during the eligible period.

The eligible implementation window began on July 13, 2026 at 9:00 AM Pacific Time (July 14 at 1:00 AM JST). During that window, Pontabi was extended and hardened with Codex through the following work:

- Stabilized the import and subscription experience.
- Hardened trip planning and multi-source import flows.
- Added persistent first-run guidance and contextual action hints.
- Improved the Instagram and TikTok Share Extension onboarding experience.
- Prepared and repeatedly verified production iOS/TestFlight builds.
- Redesigned the place-save and photo pipeline so the place appears immediately while durable photo storage continues independently.
- Added a persisted, resumable photo job so interrupted work can continue after relaunch, authentication refresh, or network recovery.
- Prevented empty database refreshes from erasing a valid temporary photo.
- Added recovery for previously saved places whose durable photo was missing.
- Verified the release on TypeScript, Expo Doctor, production iOS bundles, iPhone simulators, forced relaunch scenarios, and TestFlight.

The repository history and the shared Codex session distinguish this eligible extension from the pre-existing product.

## How Codex was used

This section describes only work that is supported by the shared Codex session and repository history.

Codex was used as an engineering collaborator to:

- Trace race conditions across the React Native store, background import queue, Supabase authentication, Storage upload, and database refresh paths.
- Convert a fragile fire-and-forget photo upload into an idempotent, checkpointed job that can resume after interruption.
- Keep product behavior coherent while changing execution order: place and map pin first, temporary photo immediately, durable photo replacement in the background.
- Test failure paths instead of validating only the happy path, including app termination, expired authentication, upload failure, database update failure, and relaunch recovery.
- Audit iPad compatibility behavior and validate production/TestFlight builds.
- Iterate on the first-run sharing guide with frame-level media checks, localization checks, and native-device verification.

Key product decisions remained human-directed: the social-to-map workflow, the decision to show a saved place immediately, the requirement that background failures never erase visible user value, the removal of a non-actionable retry banner, and the final UX tradeoffs.

### Codex evidence

- Primary Codex task: `旅アプリの続き、今どうか教えて`
- Local task identifier: `019f600e-2d53-7292-8a7f-2f99f4a396b6`
- Supporting Codex tasks:
  - `019f5c26-9996-79a2-b6d3-be51cf95aa8e`
  - `019f5b57-9cbf-7281-bfa3-bd9e838cf892`
- Devpost `/feedback` session ID: `019f600e-2d53-7292-8a7f-2f99f4a396b6`
- GPT-5.6 model confirmation: verified in the shared session metadata (`gpt-5.6-sol` and `gpt-5.6-terra`)

## Technology

- Expo SDK 56 / React Native / Expo Router / TypeScript
- Native iOS Share Extension
- Supabase Auth, Postgres, Storage, and Edge Functions
- Google Places API and MapLibre
- Server-side AI extraction and itinerary services
- RevenueCat and Google Mobile Ads
- Sentry

## Run locally

Requirements:

- Node.js and npm
- Xcode for the native iOS build
- A configured Supabase project
- Authorized Google Places/Maps credentials
- The environment secrets listed in `supabase/functions/DEPLOY.md`

Install and start:

```bash
npm install
npm start
```

Run the native iOS project:

```bash
npm run ios
```

The Share Extension requires the native iOS target and App Group already included in this repository. See `docs/IOS_BUILD.md` and `supabase/functions/DEPLOY.md` for platform setup.

## Judge testing

The preferred judge build is Pontabi 1.0.0 (Build 14) through TestFlight:

- TestFlight public link: https://testflight.apple.com/join/8uCUHVYG
- Availability: Build 14 is assigned to the external `OpenAI Build Week Judges` group and is pending Apple Beta App Review.
- Supported platform: iPhone / iOS
- Test account: Not required. Pontabi creates an anonymous guest session automatically; Apple and Google sign-in are optional.
- Suggested demo flow: share a travel post to Pontabi, confirm the extracted place, return to the map, and add saved places to a trip.

No paid subscription should be required for the judging flow.

## Verification

```bash
npx tsc --noEmit
npx expo-doctor
npm run test:spot-sync
```

Production iOS/TestFlight verification additionally requires the configured Apple and EAS credentials.

## Repository notes

Do not commit API keys, Apple credentials, Supabase service-role keys, or judge credentials. Private judging credentials should be provided only through the protected Devpost testing instructions.
