import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const EXT_ENGINE_DIR = path.join(ROOT, 'extension', 'engine');
const EXT_ICONS_DIR = path.join(ROOT, 'extension', 'icons');
const ANDROID_ASSETS_ENGINE = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'engine');
const ANDROID_MIPMAP_XXHDPI = path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'mipmap-xxhdpi');

function copyFileChecked(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing source asset: ${src}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return fs.statSync(dst).size;
}

function main() {
  const jsSize = copyFileChecked(
    path.join(EXT_ENGINE_DIR, 'stockfish-19-lite-single.js'),
    path.join(ANDROID_ASSETS_ENGINE, 'stockfish-19-lite-single.js')
  );
  const wasmSize = copyFileChecked(
    path.join(EXT_ENGINE_DIR, 'stockfish-19-lite-single.wasm'),
    path.join(ANDROID_ASSETS_ENGINE, 'stockfish-19-lite-single.wasm')
  );
  const iconSize = copyFileChecked(
    path.join(EXT_ICONS_DIR, 'icon128.png'),
    path.join(ANDROID_MIPMAP_XXHDPI, 'ic_launcher.png')
  );
  copyFileChecked(
    path.join(EXT_ICONS_DIR, 'icon128.png'),
    path.join(ANDROID_MIPMAP_XXHDPI, 'ic_launcher_round.png')
  );

  console.log(
    `[android:sync] Copied stockfish JS (${jsSize} B), WASM (${wasmSize} B), launcher icon (${iconSize} B)`
  );
}

main();
