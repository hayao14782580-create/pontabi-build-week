// Expo config plugin: adds modular_headers for Google dependencies
// that break static library builds (AppCheckCore → GoogleUtilities).
const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

module.exports = (config) => {
  return withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const podfile = path.join(cfg.modRequest.platformProjectRoot, 'Podfile');
      if (!fs.existsSync(podfile)) return cfg;

      let content = fs.readFileSync(podfile, 'utf-8');
      const marker = "pod 'GoogleUtilities', :modular_headers => true";
      if (content.includes(marker)) return cfg;

      // Insert after prepare_react_native_project!
      content = content.replace(
        'prepare_react_native_project!',
        `prepare_react_native_project!\n\n# Fix: AppCheckCore requires modular headers\npod 'GoogleUtilities', :modular_headers => true\npod 'RecaptchaInterop', :modular_headers => true`,
      );
      fs.writeFileSync(podfile, content);
      return cfg;
    },
  ]);
};
