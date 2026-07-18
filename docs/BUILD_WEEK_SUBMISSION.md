# OpenAI Build Week submission package

## Category

Apps for Your Life

## Project name

Pontabi — Turn travel inspiration into places you can actually visit

## One-line pitch

Share a travel post, screenshot, URL, or note to Pontabi and turn scattered inspiration into a durable personal map and an actionable trip.

## Devpost description

### Inspiration

People discover their next trip on Instagram, TikTok, blogs, screenshots, and messages, but those ideas rarely become a plan. They remain trapped in disconnected apps and are difficult to find when it is time to travel.

### What it does

Pontabi gives travel inspiration a usable destination. A traveler can share an Instagram or TikTok post directly to the native iOS Share Extension, paste a URL or note, or import a screenshot. Pontabi extracts candidate place names, resolves them against real place data, lets the traveler confirm the result, and saves the destination to a photo-backed personal map. Saved places can then be organized into trips and day plans.

The key experience is continuity: a place becomes visible immediately, while durable photo storage and cloud synchronization continue safely in the background. If the app is interrupted, authentication expires, or the network disappears, Pontabi preserves the user's saved value and resumes unfinished work later.

### How we built it

Pontabi is a native Expo/React Native application with an iOS Share Extension. Supabase provides authentication, Postgres, Storage, and Edge Functions. Google Places resolves real-world destinations, while server-side AI services extract place names and assist with itinerary generation.

During OpenAI Build Week, Codex was used to meaningfully extend and harden the existing product. The primary Codex task traced a race condition across the client store, background queue, authentication, Storage upload, and database refresh. Together we redesigned the save pipeline into an idempotent, checkpointed job: save the place and pin first, keep the temporary image visible, persist each background stage, resume after relaunch, and replace the image only after durable storage succeeds.

Codex also helped test forced termination and recovery paths, improve the Instagram/TikTok onboarding guide, validate localization and media assets, audit iPad compatibility behavior, and ship verified TestFlight builds. The human product decisions were explicit throughout: never make a user wait for a photo upload before seeing a saved place, never erase visible value because a background service failed, and keep recovery automatic instead of exposing a retry control that users cannot meaningfully evaluate.

### Challenges we ran into

The hardest problem was not extracting a place; it was making the result durable without slowing down the save experience. Moving photo persistence into the background initially created a race: a database refresh with an empty durable-photo field could overwrite a valid temporary image. An app termination could also occur before failed work reached the retry queue.

The final design records unfinished work before execution, separates image download, Storage upload, and database update into resumable checkpoints, refreshes authentication on demand, and merges remote data without degrading a better local state.

### Accomplishments

- Native share-to-map travel workflow
- Multi-source place import
- Immediate saved-place and map-pin feedback
- Resumable background photo persistence
- Relaunch, authentication, network, and partial-failure recovery
- Bilingual first-run guidance
- Production iOS and TestFlight verification

### What we learned

AI-assisted engineering is most useful when it helps reason across product behavior and failure states, not only when it generates code. The strongest Codex collaboration came from repeatedly turning user-visible problems into explicit invariants, then testing those invariants against real interruption scenarios.

### What's next

Pontabi will make saved travel inspiration more actionable through better itinerary constraints, collaborative trips, and contextual recommendations that respect what the traveler already chose to save.

## Build Week evidence matrix

| Claim | Codex evidence | Repository evidence | Status |
|---|---|---|---|
| Import/subscription stabilization | Primary task and guide tasks | `9312182` | Verified |
| Trip planning/import hardening | Primary task | `6c32018` | Verified |
| Persistent guide playback | Guide tasks | `75e5ed0` | Verified |
| Guide transition fixes | Guide tasks | `93ea9c4`, `66957fc` | Verified |
| First-run action hints | Primary task | `feb6a67` | Verified |
| Production/TestFlight preparation | Primary task | `3a6572f`, `8caa024`, related commits | Verified |
| Resumable photo persistence and recovery | Primary task | Current working-tree implementation; commit required | Needs final commit |
| GPT-5.6 use | Shared session metadata records `gpt-5.6-sol` and `gpt-5.6-terra` | Session `019f600e-2d53-7292-8a7f-2f99f4a396b6` | Verified |
| `/feedback` session ID | `019f600e-2d53-7292-8a7f-2f99f4a396b6` | Shared from the primary Codex task | Verified |
| Judge TestFlight access | Build 14 assigned to `OpenAI Build Week Judges`; public link `https://testflight.apple.com/join/8uCUHVYG` | Apple Beta App Review pending | Configured; awaiting approval |

## Three-minute demo script

Target length: 2:35–2:50. Use English narration and English UI where practical. Do not use copyrighted music.

### 0:00–0:15 — Problem

**Visual:** A travel post in Instagram or TikTok, followed by a cluttered collection of screenshots and saved posts.

**Narration:**

> We discover amazing places every day, but they stay trapped in social posts, screenshots, notes, and browser tabs. When it is time to travel, that inspiration is almost impossible to use.

### 0:15–0:35 — Product promise

**Visual:** Pontabi home map and saved place cards.

**Narration:**

> Pontabi turns scattered travel inspiration into a personal map and an actionable trip. Instead of asking travelers to search for every place again, Pontabi starts from what they already wanted to visit.

### 0:35–1:10 — Share and extract

**Visual:** Share an Instagram or TikTok travel post to Pontabi. Show import progress, extracted place, confirmation, and save.

**Narration:**

> I share this travel post through Pontabi's native iOS Share Extension. Pontabi reads the source, extracts candidate place names, resolves them against real place data, and asks me to confirm the destination. The same flow also accepts URLs, notes, and screenshots.

### 1:10–1:35 — Immediate map value

**Visual:** Close the result sheet. Show the new place card, photo, and focused map pin.

**Narration:**

> The place and map pin appear immediately. Pontabi keeps the temporary image visible while durable storage and cloud synchronization continue in the background, so infrastructure work never blocks the user's moment of intent.

### 1:35–1:58 — Trip planning

**Visual:** Add saved places to a trip and show the itinerary/day-plan experience.

**Narration:**

> Saved places are not just bookmarks. I can organize them into a trip and turn the collection into a practical day plan, keeping discovery, decision, and execution in one workflow.

### 1:58–2:30 — Codex contribution

**Visual:** Brief split-screen or overlays showing the Codex task, a small architecture graphic, and tests. Do not expose secrets or unrelated private prompts.

**Narration:**

> During Build Week, I used Codex to meaningfully extend and harden Pontabi. We traced a race condition across the client store, authentication, Storage, and database refresh. Then we redesigned the save pipeline as an idempotent, checkpointed job that survives app termination, network loss, token refresh, upload failure, and relaunch. Codex helped implement the changes, test failure paths, verify native builds, and ship the result to TestFlight. I made the product decisions: show the place first, preserve visible value, and make recovery automatic.

### 2:30–2:47 — Close

**Visual:** Fast montage of share, map, place details, and trip.

**Narration:**

> Pontabi closes the gap between seeing a place and actually going there. One share becomes a place, a map, and a trip you can use.

## Screenshot plan

Use five landscape-friendly Devpost images or device mockups with English captions:

1. **Save the place, not the post** — Social post beside the Pontabi Share Extension.
2. **From inspiration to a real destination** — Extraction/confirmation result with place data.
3. **Your travel ideas on one map** — Home map with photo-backed place cards.
4. **Built to survive interruption** — Simple three-stage diagram: saved immediately → durable photo job → automatic recovery.
5. **Turn saved places into a trip** — Trip/day-plan screen.

## Required final actions

- Paste the verified `/feedback` session ID `019f600e-2d53-7292-8a7f-2f99f4a396b6` into Devpost.
- Commit the resumable photo-pipeline working-tree changes with an eligible timestamp.
- Confirm Apple Beta App Review approval for Build 14; the public link is already configured: `https://testflight.apple.com/join/8uCUHVYG`.
- Review the completed 2:05 English demo at `build-week/video/pontabi-build-week-demo.mp4`, then publish it as a public or unlisted YouTube video accepted by Devpost requirements.
- Upload the completed English gallery set from `build-week/screenshots/` and add the YouTube URL to Devpost.
- Submit before July 22, 2026 at 9:00 AM JST.
