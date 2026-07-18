import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const screenshotsRoot = join(root, 'app-store', 'screenshots');
const fontFamily = 'Hiragino Sans, Helvetica Neue, Arial, sans-serif';

const sets = {
  ja: [
    ['01-map', 'home.png', 'ja-01.txt'],
    ['02-import', 'import-guide.png', 'ja-02.txt'],
    ['03-trips', 'trips.png', 'ja-03.txt'],
    ['04-ai-route', 'trip-detail-day2.png', 'ja-04.txt'],
    ['05-spot', 'spot-detail.png', 'ja-05.txt'],
  ],
  en: [
    ['01-map', 'home.png', 'en-01.txt'],
    ['02-import', 'import-guide.png', 'en-02.txt'],
    ['03-trips', 'trips.png', 'en-03.txt'],
    ['04-ai-route', 'trip-detail-day2.png', 'en-04.txt'],
    ['05-spot', 'spot-detail.png', 'en-05.txt'],
  ],
};

const escapeXml = (value) => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;');

for (const [locale, items] of Object.entries(sets)) {
  const outputDir = join(screenshotsRoot, 'final', locale);
  mkdirSync(outputDir, { recursive: true });

  for (const [outputName, sourceName, copyName] of items) {
    const sourcePath = join(screenshotsRoot, 'source', locale, sourceName);
    const imageData = readFileSync(sourcePath).toString('base64');
    const lines = readFileSync(join(screenshotsRoot, 'copy', copyName), 'utf8')
      .trim()
      .split('\n')
      .map(escapeXml);
    const fontSize = locale === 'ja' ? 74 : 80;
    const lineHeight = locale === 'ja' ? 100 : 96;
    const headline = lines
      .map((line, index) => `<text x="150" y="${236 + index * lineHeight}" font-family="${fontFamily}" font-size="${fontSize}" font-weight="700" fill="#2B211B">${line}</text>`)
      .join('');
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1320" height="2868" viewBox="0 0 1320 2868">
  <defs>
    <filter id="shadow" x="-20%" y="-10%" width="140%" height="130%">
      <feDropShadow dx="0" dy="28" stdDeviation="30" flood-color="#49382d" flood-opacity="0.20"/>
    </filter>
    <clipPath id="screen"><rect x="150" y="585" width="1020" height="2218" rx="68"/></clipPath>
  </defs>
  <rect width="1320" height="2868" fill="#F7F1EA"/>
  <circle cx="1190" cy="90" r="250" fill="#EBC4B7" opacity="0.46"/>
  <circle cx="45" cy="2770" r="300" fill="#E8D9C7" opacity="0.55"/>
  <text x="150" y="112" font-family="${fontFamily}" font-size="31" font-weight="700" letter-spacing="7" fill="#C65040">PONTABI</text>
  ${headline}
  <rect x="150" y="526" width="112" height="9" rx="5" fill="#C65040"/>
  <rect x="137" y="572" width="1046" height="2244" rx="80" fill="#FFFFFF" filter="url(#shadow)"/>
  <image x="150" y="585" width="1020" height="2218" preserveAspectRatio="xMidYMid slice" clip-path="url(#screen)" xlink:href="data:image/png;base64,${imageData}"/>
  <rect x="150" y="585" width="1020" height="2218" rx="68" fill="none" stroke="#FFFFFF" stroke-width="5" opacity="0.9"/>
</svg>`;
    const svgPath = join(outputDir, `${outputName}.svg`);
    const pngPath = join(outputDir, `${outputName}.png`);
    const flattenedPath = join(outputDir, `${outputName}.flattened.png`);
    writeFileSync(svgPath, svg);
    execFileSync('sips', ['-s', 'format', 'png', svgPath, '--out', pngPath], { stdio: 'ignore' });
    execFileSync('/opt/homebrew/bin/ffmpeg', [
      '-y',
      '-f', 'lavfi',
      '-i', 'color=c=0xF7F1EA:s=1320x2868',
      '-i', pngPath,
      '-filter_complex', '[0:v][1:v]overlay=format=auto,format=rgb24[out]',
      '-map', '[out]',
      '-frames:v', '1',
      flattenedPath,
    ], { stdio: 'ignore' });
    renameSync(flattenedPath, pngPath);
    rmSync(svgPath);
    console.log(`${locale}/${basename(pngPath)}`);
  }
}
