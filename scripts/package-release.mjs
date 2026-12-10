import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const path = require('node:path');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension');
const DIST_DIR = path.join(ROOT, 'dist');
const STAGE_DIR = path.join(DIST_DIR, 'aerochess-pro');
const ZIP_PATH = path.join(DIST_DIR, 'aerochess-pro-v2.1.0.zip');

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function checkJsInDir(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += checkJsInDir(full);
    } else if (entry.name.endsWith('.js') && !entry.name.startsWith('stockfish-')) {
      execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
      count++;
    }
  }
  return count;
}

function main() {
  execFileSync(process.execPath, [path.join(__dirname, 'build.mjs')], { stdio: 'inherit' });

  if (fs.existsSync(STAGE_DIR)) {
    fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(DIST_DIR, { recursive: true });
  copyDirRecursive(EXT_DIR, STAGE_DIR);

  const checked = checkJsInDir(STAGE_DIR);
  if (fs.existsSync(ZIP_PATH)) {
    fs.rmSync(ZIP_PATH, { force: true });
  }

  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${STAGE_DIR}\\*' -DestinationPath '${ZIP_PATH}' -Force`
    ],
    { stdio: 'pipe' }
  );

  const zipBytes = fs.statSync(ZIP_PATH).size;
  console.log(`[release] Staged ${checked} JS files in ${STAGE_DIR}`);
  console.log(`[release] Created ${ZIP_PATH} (${(zipBytes / 1024).toFixed(1)} KB)`);
}

main();
