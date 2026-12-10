import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const path = require('node:path');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
require(path.join(__dirname, 'env.js')).loadEnv();
const { LicenseStore } = require(path.join(__dirname, 'store.js'));
const License = require(path.join(__dirname, '..', 'extension', 'shared', 'license.js'));

function parseArgs(argv) {
  const out = { tier: 'pro', days: 30, devices: 2, note: 'cli', offlineDemo: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tier' && argv[i + 1]) out.tier = argv[++i];
    else if (a === '--days' && argv[i + 1]) out.days = Number(argv[++i]);
    else if (a === '--devices' && argv[i + 1]) out.devices = Number(argv[++i]);
    else if (a === '--note' && argv[i + 1]) out.note = argv[++i];
    else if (a === '--offline-demo') out.offlineDemo = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const store = new LicenseStore(path.join(__dirname, 'data'), process.env.LICENSE_SECRET);
const rec = store.createKey({
  tier: args.tier,
  days: args.days,
  maxDevices: args.devices,
  note: args.note,
  secretOverride: args.offlineDemo ? License.OFFLINE_DEMO_SECRET : null
});

console.log('Key:', rec.key);
console.log('Tier:', rec.tier, '| Days:', args.days, '| Max devices:', rec.maxDevices, '| Offline-demo:', args.offlineDemo);
