# iOS build policy

The checked-in `ios/` project is the release source of truth because the
`PontabiShare` Share Extension target is not created automatically by the Expo
config plugin.

- Keep `ios/` in EAS Build uploads. Do not ignore the directory in a project
  `.easignore` file.
- After changing native fields or plugins in `app.json`, run `npm run sync:ios`
  and review the native diff.
- After changing native dependencies, run `npx pod-install` and commit the
  resulting `ios/Podfile.lock` update.
- The Expo Doctor `appConfigFieldsNotSyncedCheck` is disabled intentionally;
  all other Doctor checks remain enabled.
- Run `npm run testflight` from this app directory for release builds. The
  command fixes the EAS project root here so the parent monorepo and its other
  apps are not included in the upload.
