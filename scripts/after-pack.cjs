// electron-builder afterPack hook: keep only Chromium's English locales.
//
// `electronLanguages` in package.json trims the app's own *.lproj folders, but
// Chromium's translations (≈49MB across 220 folders) live inside Electron
// Framework.framework, which electron-builder leaves alone. They only localise
// Chromium's built-in strings — InkFab's UI is English either way.

const fs = require('node:fs');
const path = require('node:path');

const KEEP = /^en(_GB)?(_(FEMININE|MASCULINE|NEUTER))?\.lproj$/;

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = `${context.packager.appInfo.productFilename}.app`;
  const dir = path.join(
    context.appOutDir,
    app,
    'Contents/Frameworks/Electron Framework.framework/Resources'
  );
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.lproj') && !KEEP.test(name)) {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  }
};
