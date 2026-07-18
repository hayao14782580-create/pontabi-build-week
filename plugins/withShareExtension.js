// Expo config plugin: copies Share Extension files + SharedDefaults module
// into ios/ during prebuild, and adds App Group entitlement.
//
// NOTE: The PontabiShare target must be added manually in Xcode once:
//   1. Open ios/Pontabi.xcworkspace
//   2. File → New → Target → Share Extension → "PontabiShare"
//   3. Set Bundle ID to com.pontabi.app.share
//   4. Add App Group "group.com.pontabi.app" to both targets
//   5. Build settings: SWIFT_VERSION=5.0, deployment target 16.0
//
// After that, `npx expo run:ios` will rebuild with the extension included.

const { withEntitlementsPlist, withDangerousMod } = require('@expo/config-plugins');
const path = require('path');
const fs = require('fs');

const APP_GROUP = 'group.com.pontabi.app';
const EXT_NAME = 'PontabiShare';

// Add App Group entitlement to main app
function withAppGroup(config) {
  return withEntitlementsPlist(config, (cfg) => {
    cfg.modResults['com.apple.security.application-groups'] = [APP_GROUP];
    return cfg;
  });
}

// Copy native source files into ios/
function withCopyNativeFiles(config) {
  return withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const projectRoot = cfg.modRequest.projectRoot;
      const iosDir = path.join(projectRoot, 'ios');
      const nativeDir = path.join(projectRoot, 'native');
      const appName = cfg.modRequest.projectName || 'Pontabi';

      // Copy Share Extension files
      const extDest = path.join(iosDir, EXT_NAME);
      if (!fs.existsSync(extDest)) fs.mkdirSync(extDest, { recursive: true });
      for (const file of ['ShareViewController.swift', 'Info.plist', 'PontabiShare.entitlements']) {
        const src = path.join(nativeDir, EXT_NAME, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(extDest, file));
        }
      }

      // Copy SharedDefaults native module into the main app target
      const appDir = path.join(iosDir, appName);
      if (fs.existsSync(appDir)) {
        for (const file of ['SharedDefaults.swift', 'SharedDefaults.m']) {
          const src = path.join(nativeDir, 'modules', file);
          if (fs.existsSync(src)) {
            fs.copyFileSync(src, path.join(appDir, file));
          }
        }
      }

      return cfg;
    },
  ]);
}

module.exports = (config) => {
  config = withAppGroup(config);
  config = withCopyNativeFiles(config);
  return config;
};
