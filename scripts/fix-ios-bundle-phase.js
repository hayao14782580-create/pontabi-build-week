const fs = require('fs');
const path = require('path');

const projectPath = path.join(
  __dirname,
  '..',
  'ios',
  'Pontabi.xcodeproj',
  'project.pbxproj',
);

if (!fs.existsSync(projectPath)) process.exit(0);

const broken = "sentry-xcode.sh'\\\"` /bin/sh `\\\"$NODE_BINARY";
const fixed = "sentry-xcode.sh'\\\"` `\\\"$NODE_BINARY";
const project = fs.readFileSync(projectPath, 'utf8');

if (project.includes(broken)) {
  fs.writeFileSync(projectPath, project.replace(broken, fixed));
  console.log('Fixed the iOS React Native bundle phase.');
} else if (!project.includes(fixed)) {
  throw new Error('Could not find the iOS React Native bundle phase.');
}
