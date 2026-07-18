# Pontabi Build Week production package

## Strategy brief

- Audience: OpenAI Build Week judges.
- Goal: demonstrate a working path from saved travel inspiration to an actionable trip.
- Primary proof: native iOS share flow, real app screens, map/place/trip output, tested recovery design, and TestFlight access.
- Required attribution: Codex and GPT-5.6 were used during Build Week to extend and harden the existing product.
- Guardrail: describe only verified work; do not claim that OpenAI models power the production runtime.

## Evidence used

- English app screens under `app-store/screenshots/source/en/`.
- English marketing screens under `app-store/screenshots/final-v2/en/`.
- Working share-flow guide under `assets/guide/import-guide-all.mp4`.
- Verification results: TypeScript, spot-sync tests, Expo Doctor, native/TestFlight build.
- Shared Codex task: `019f600e-2d53-7292-8a7f-2f99f4a396b6`.
- Judge link: `https://testflight.apple.com/join/8uCUHVYG` (Beta App Review pending at production time).

## Deliverables

- `screenshots/01-map.png` through `screenshots/05-spot.png`: English Devpost gallery set.
- `video/pontabi-build-week-demo.mp4`: English-narrated, captioned demo under three minutes.
- `video/narration.txt`: final narration copy.
- `QA.md`: render and content checks.

## Editorial decisions

- Open with the user problem, then show the full share-to-trip arc.
- Mix working UI footage with unmodified app screenshots and restrained marketing frames.
- Give the Build Week engineering contribution its own proof section.
- Use generated narration and no background music, avoiding music-rights ambiguity.

