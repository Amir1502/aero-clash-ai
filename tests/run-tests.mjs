import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const path = require('node:path');
const __dirname = path.dirname(__filename);
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension');
const SERVER_DIR = path.join(ROOT, 'server');
const API_DIR = path.join(ROOT, 'api');

const Defaults = require(path.join(EXT_DIR, 'shared', 'defaults.js'));
const License = require(path.join(EXT_DIR, 'shared', 'license.js'));
const Utils = require(path.join(EXT_DIR, 'shared', 'chess-utils.js'));
const OpeningBook = require(path.join(EXT_DIR, 'shared', 'opening-book.js'));
const Explainer = require(path.join(EXT_DIR, 'shared', 'move-explainer.js'));
const HumanProfile = require(path.join(EXT_DIR, 'shared', 'human-profile.js'));
const DomFallback = require(path.join(EXT_DIR, 'content', 'dom-fallback.js'));
const AutoPlayer = require(path.join(EXT_DIR, 'content', 'autoplay.js'));
const { UciController, parseInfoLine } = require(path.join(EXT_DIR, 'offscreen', 'uci-controller.js'));
const { LicenseStore } = require(path.join(SERVER_DIR, 'store.js'));
const { createLicenseServer } = require(path.join(SERVER_DIR, 'license-server.js'));
const { createInputBridgeServer } = require(path.join(SERVER_DIR, 'input-bridge.js'));
const PostTemplates = require(path.join(SERVER_DIR, 'post-templates.js'));
const { createStudioServer } = require(path.join(SERVER_DIR, 'autopost-studio.js'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

function walkJs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkJs(full));
    } else if ((entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) && !entry.name.startsWith('stockfish-')) {
      out.push(full);
    }
  }
  return out;
}

function testSyntaxAndStealthManifest() {
  const files = [...walkJs(EXT_DIR), ...walkJs(SERVER_DIR), ...walkJs(API_DIR), path.join(ROOT, 'scripts', 'set-webhook.mjs')];
  assert.ok(files.length >= 24, 'Expected extension + server + api JS files');
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }

  execFileSync('python', ['-m', 'py_compile', path.join(SERVER_DIR, 'win_input.py')], { stdio: 'pipe' });

  // Stealth assertions: no MAIN world, no page-bridge, no overlay.css, no web_accessible_resources
  assert.equal(fs.existsSync(path.join(EXT_DIR, 'content', 'page-bridge.js')), false);
  assert.equal(fs.existsSync(path.join(EXT_DIR, 'content', 'overlay.css')), false);

  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '2.1.0');
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.ok(manifest.permissions.includes('sidePanel'));
  assert.ok(manifest.side_panel && manifest.side_panel.default_path === 'sidepanel/sidepanel.html');
  for (const cs of manifest.content_scripts) {
    assert.notEqual(cs.world, 'MAIN');
    assert.equal(cs.css, undefined);
  }

  const engineJs = path.join(EXT_DIR, 'engine', 'stockfish-19-lite-single.js');
  const engineWasm = path.join(EXT_DIR, 'engine', 'stockfish-19-lite-single.wasm');
  assert.ok(fs.existsSync(engineJs) && fs.statSync(engineJs).size > 1000, 'Engine JS missing');
  assert.ok(fs.existsSync(engineWasm) && fs.statSync(engineWasm).size > 100000, 'Engine WASM missing');
}

function testDefaultsAndCrypto() {
  const cfg = Defaults.mergeConfig({
    engine: { depth: 999, elo: 100, multiPv: 10 },
    autoplay: { enabled: true, mode: 'human', minDelayMs: 500, maxDelayMs: 200 },
    stealth: { overlayMode: 'sidepanel-only', humanProfile: '1500', inputMode: 'os-bridge' },
    visuals: { arrowWidth: -5, colors: { primary: 'bad-hex' } }
  });
  assert.equal(cfg.engine.depth, 28);
  assert.equal(cfg.engine.elo, 1320);
  assert.equal(cfg.engine.multiPv, 5);
  assert.equal(cfg.autoplay.maxDelayMs, 500);
  assert.equal(cfg.stealth.overlayMode, 'sidepanel-only');
  assert.equal(cfg.stealth.humanProfile, '1500');
  assert.equal(cfg.visuals.arrowWidth, 4);
  assert.equal(cfg.visuals.colors.primary, Defaults.DEFAULT_CONFIG.visuals.colors.primary);

  const sample = 'aerochess-pro-2026-test-vector';
  assert.equal(License.sha256Hex(sample), crypto.createHash('sha256').update(sample).digest('hex'));
  assert.equal(
    License.hmacSha256Hex('secret-key-123', sample),
    crypto.createHmac('sha256', 'secret-key-123').update(sample).digest('hex')
  );

  const vipCheck = License.enforceTierLimits(cfg, {
    key: 'AERO-VIP-test',
    tier: 'vip',
    active: true,
    source: 'offline-demo'
  });
  assert.equal(vipCheck.isVip, true);
  assert.equal(vipCheck.tierFeatures.syzygyTablebase, true);
  assert.equal(vipCheck.tierFeatures.pgnExport, true);

  const { PLANS } = require(path.join(SERVER_DIR, 'telegram-bot.js'));
  assert.equal(PLANS.vip_life.tier, 'vip');
  assert.equal(PLANS.vip_life.maxDevices, 5);
}

function testChessIntelligence() {
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  assert.equal(Utils.validateFen(startFen).valid, true);
  assert.equal(Utils.validateFen('rnbq1bnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1').valid, false);

  const f1 = Utils.fenAfterUci(startFen, 'e2e4');
  const f2 = Utils.fenAfterUci(f1, 'c7c5');
  const sicilian = OpeningBook.lookupOpening(f2);
  assert.ok(sicilian && sicilian.eco === 'B20');
  assert.equal(OpeningBook.isBookMove(f1, 'c7c5'), true);

  assert.equal(Utils.computeMoveAccuracy(50, 50), 100);
  assert.equal(Utils.classifyMove({ isBook: true }).code, 'book');
  assert.equal(Utils.classifyMove({ winBefore: 55, winAfter: 55, isBestMove: true, isSacrifice: true }).code, 'brilliant');
  assert.equal(Utils.classifyMove({ winBefore: 60, winAfter: 30 }).code, 'blunder');

  const mateExp = Explainer.explainMove(startFen, 'e2e4', { scoreType: 'mate', scoreValue: 2 }, null);
  assert.ok(mateExp.textRu.includes('мат в 2'));
  const forkFen = '4k3/7q/8/8/4N3/8/8/4K3 w - - 0 1';
  assert.equal(Explainer.explainMove(forkFen, 'e4f6', { scoreType: 'cp', scoreValue: 500 }, null).shortTag, 'Вилка');

  assert.equal(DomFallback.parseLichessTransform('translate(0px, 0px)', 50, 50, false).square, 'a8');
  assert.equal(DomFallback.parseLichessTransform('translate(0px, 0px)', 50, 50, true).square, 'h1');
  assert.equal(DomFallback.parseClockText('4:32'), 272);
  assert.equal(DomFallback.parseClockText('0:14.2'), 14.2);
}

function testHumanProfileAndAutoPlayer() {
  const mateLines = [
    { scoreType: 'mate', scoreValue: 1, pv: ['h5f7'] },
    { scoreType: 'cp', scoreValue: 50, pv: ['e2e4'] }
  ];
  assert.equal(HumanProfile.selectHumanMove(mateLines, '1200', {}, () => 0.99).selectedIndex, 0);

  const closeLines = [
    { scoreType: 'cp', scoreValue: 60, pv: ['e2e4'] },
    { scoreType: 'cp', scoreValue: 45, pv: ['d2d4'] },
    { scoreType: 'cp', scoreValue: 30, pv: ['c2c4'] }
  ];
  // High rng value under 1200 profile can pick alternative line; max always picks 0
  assert.equal(HumanProfile.selectHumanMove(closeLines, 'max', {}, () => 0.99).selectedIndex, 0);
  const pick1200 = HumanProfile.selectHumanMove(closeLines, '1200', {}, () => 0.85);
  assert.ok(pick1200.selectedIndex >= 0 && pick1200.selectedIndex <= 2);

  // Clock pressure timing
  const tScramble = HumanProfile.computeHumanThinkTimeMs(
    { mode: 'human', minDelayMs: 350, maxDelayMs: 1800 },
    { humanProfile: '1800', respectClock: true },
    { clockSec: 10 },
    () => 0.5
  );
  assert.ok(tScramble >= 220 && tScramble <= 700);

  for (const eloTag of ['200', '400', '600', '800']) {
    const c = Defaults.mergeConfig({ stealth: { humanProfile: eloTag } });
    assert.equal(c.stealth.humanProfile, eloTag);
    const p = HumanProfile.PROFILE_PARAMS[eloTag];
    assert.ok(p && typeof p.engineDepthCap === 'number' && typeof p.skillLevel === 'number');
  }

  // DPI screen coordinate conversion
  const screenPt = AutoPlayer.clientToScreenPoint(
    { x: 100, y: 200 },
    { screenX: 10, screenY: 20, outerWidth: 1016, innerWidth: 1000, outerHeight: 808, innerHeight: 700, devicePixelRatio: 1.5 }
  );
  // borderLeft = 8, chromeTop = 100 -> (10 + 8 + 100)*1.5 = 177, (20 + 100 + 200)*1.5 = 480
  assert.deepEqual(screenPt, { x: 177, y: 480 });

  // License gating
  const freeGated = License.enforceTierLimits(Defaults.DEFAULT_CONFIG, null);
  assert.equal(freeGated.isPro, false);
  assert.equal(freeGated.autoplayLiveAllowed, false);
}

function testUciControllerMock() {
  const sent = [];
  let listener = null;
  const updates = [];

  const ctrl = new UciController(
    {
      postMessage: (cmd) => sent.push(cmd),
      onMessage: (fn) => { listener = fn; },
      terminate: () => {}
    },
    { onUpdate: (u) => updates.push(u) }
  );

  listener('id name Stockfish 19 Lite WASM');
  listener('option name Hash type spin default 16 min 1 max 33554432');
  listener('option name MultiPV type spin default 1 min 1 max 256');
  listener('uciok');
  listener('readyok');

  const fen1 = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const fen2 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
  ctrl.analyze(fen1, 'core1', { searchMode: 'hybrid', depth: 12, movetimeMs: 500, multiPv: 2, minDisplayDepth: 2 }, 1);
  ctrl.analyze(fen2, 'core2', { searchMode: 'hybrid', depth: 12, movetimeMs: 500, multiPv: 2, minDisplayDepth: 2 }, 1);
  listener('bestmove e2e4');
  listener('readyok');
  listener('info depth 4 multipv 1 score cp -15 pv e7e5');
  listener('bestmove e7e5');
  assert.equal(updates.length, 2);
  assert.equal(updates[1].bestMove, 'e7e5');
  assert.equal(parseInfoLine('info depth 10 multipv 2 score mate -3 pv h5f7').scoreValue, -3);
}

async function testLicenseServerE2E() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aerochess-srv-'));
  const store = new LicenseStore(tmpDir, 'unit-test-secret');
  const server = createLicenseServer({ store, adminApiKey: 'test-admin' });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const createResp = await fetch(`${base}/api/admin/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-key': 'test-admin' },
      body: JSON.stringify({ tier: 'pro', days: 30, maxDevices: 1 })
    });
    assert.equal(createResp.status, 201);
    const { record } = await createResp.json();

    const act1 = await fetch(`${base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: record.key, deviceId: 'dev_1' })
    });
    assert.equal(act1.status, 200);

    const act2 = await fetch(`${base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: record.key, deviceId: 'dev_2' })
    });
    assert.equal(act2.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testInputBridgeDryRunE2E() {
  const server = createInputBridgeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const health = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'win32-sendinput');

    const moveRes = await fetch(`${base}/input/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: { x: 400, y: 600 },
        to: { x: 400, y: 450 },
        style: 'drag',
        dryRun: true
      })
    }).then((r) => r.json());

    assert.equal(moveRes.ok, true);
    assert.equal(moveRes.dryRun, true);
    assert.ok(moveRes.pointCount >= 18);
    assert.deepEqual(moveRes.lastPoint, { x: 400, y: 450 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function testAutopostStudioE2E() {
  const sanitized = PostTemplates.sanitizeTelegramHtml('<p>Привет<br><strong>мир</strong> <script>bad</script></p>');
  assert.equal(sanitized, 'Привет\n<b>мир</b> bad');
  const fallback = PostTemplates.renderFallbackPost('chess_trap', '', 'chess_aibot');
  assert.ok(fallback.includes('@chess_aibot'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aerochess-studio-'));
  const tgCalls = [];
  const server = createStudioServer({
    dataPath: path.join(tmpDir, 'autopost.json'),
    tgCallOverride: async (method, body) => {
      tgCalls.push({ method, body });
      return { message_id: 777 };
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const html = await fetch(`${base}/`).then((r) => r.text());
    assert.ok(html.includes('AeroChess Autopost Studio'));

    await fetch(`${base}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelUsername: 'aerochess_test', ctaLabel: 'В бота', ctaUrl: 'https://t.me/chess_aibot' })
    });

    const gen = await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rubric: 'tiktok_drop', tone: 'tiktok', topic: 'Мат в 3 хода', useAi: false })
    }).then((r) => r.json());
    assert.equal(gen.ok, true);
    assert.equal(gen.source, 'template');

    const qRes = await fetch(`${base}/api/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: gen.text, scheduledAt: Date.now() + 600000 })
    }).then((r) => r.json());
    assert.equal(qRes.ok, true);
    assert.equal(qRes.state.queue.length, 1);

    await fetch(`${base}/api/queue/${qRes.item.id}`, { method: 'DELETE' });

    const pub = await fetch(`${base}/api/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'channel', text: gen.text })
    }).then((r) => r.json());
    assert.equal(pub.ok, true);
    assert.equal(tgCalls.length, 1);
    assert.equal(tgCalls[0].method, 'sendMessage');
    assert.equal(tgCalls[0].body.parse_mode, 'HTML');
    assert.equal(tgCalls[0].body.chat_id, '@aerochess_test');
    assert.ok(tgCalls[0].body.reply_markup.inline_keyboard[0][0].url.includes('t.me/chess_aibot'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testMcpServerE2E() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aerochess-mcp-'));
  const tgCalls = [];
  const studio = createStudioServer({
    dataPath: path.join(tmpDir, 'autopost.json'),
    tgCallOverride: async (method, body) => {
      tgCalls.push({ method, body });
      return { message_id: 42 };
    }
  });
  await new Promise((resolve) => studio.listen(0, '127.0.0.1', resolve));
  const studioUrl = `http://127.0.0.1:${studio.address().port}`;

  const client = new Client({ name: 'aerochess-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(SERVER_DIR, 'mcp-aerochess.js')],
    env: { ...process.env, STUDIO_URL: studioUrl, LICENSE_URL: 'http://127.0.0.1:9', INPUT_BRIDGE_URL: 'http://127.0.0.1:9' }
  });

  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    for (const expected of ['aero_status', 'aero_create_key', 'aero_revoke_key', 'aero_stats', 'aero_generate_post',
      'aero_publish_post', 'aero_schedule_post', 'aero_set_channel', 'aero_check_channel', 'aero_autopilot',
      'tg_me', 'tg_dialogs', 'tg_read_messages', 'tg_send_message', 'tg_create_channel']) {
      assert.ok(names.includes(expected), `missing MCP tool ${expected}`);
    }

    const call = async (name, args) => {
      const res = await client.callTool({ name, arguments: args });
      assert.ok(!res.isError, `${name} failed: ${JSON.stringify(res.content)}`);
      return JSON.parse(res.content[0].text);
    };

    const status = await call('aero_status', {});
    assert.equal(status.services.find((s) => s.name === 'autopost-studio').up, true);
    assert.equal(status.services.find((s) => s.name === 'license-server').up, false);

    assert.equal((await call('aero_set_channel', { channelUsername: 'mcp_test_channel' })).channelUsername, '@mcp_test_channel');
    const gen = await call('aero_generate_post', { rubric: 'promo_trial', tone: 'short', useAi: false });
    assert.equal(gen.source, 'template');
    const pub = await call('aero_publish_post', { text: gen.text, target: 'channel' });
    assert.equal(pub.sent, true);
    assert.equal(tgCalls[0].body.chat_id, '@mcp_test_channel');
    assert.equal(tgCalls[0].body.parse_mode, 'HTML');
    const sched = await call('aero_schedule_post', { text: gen.text, scheduledAt: '2030-01-01T10:00:00+03:00' });
    assert.equal(sched.queued, true);
    assert.equal((await call('aero_autopilot', { enabled: false, intervalHours: 6 })).intervalHours, 6);

    const bad = await client.callTool({ name: 'aero_schedule_post', arguments: { text: 'x', scheduledAt: 'not-a-date' } });
    assert.equal(bad.isError, true);
  } finally {
    await client.close();
    await new Promise((resolve) => studio.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testVercelServerlessHandlers() {
  const healthHandler = require(path.join(API_DIR, 'health.js'));
  const selectorsHandler = require(path.join(API_DIR, 'selectors.js'));
  const activateHandler = require(path.join(API_DIR, 'license', 'activate.js'));
  const verifyHandler = require(path.join(API_DIR, 'license', 'verify.js'));
  const telegramHandler = require(path.join(API_DIR, 'telegram.js'));

  const makeRes = () => {
    const out = { statusCode: 200, headers: {}, body: null };
    out.setHeader = (k, v) => { out.headers[k] = v; };
    out.status = (code) => { out.statusCode = code; return out; };
    out.json = (obj) => { out.body = obj; return out; };
    out.end = () => out;
    return out;
  };

  const tmpVercelData = path.join(os.tmpdir(), 'aerochess-data');
  fs.rmSync(tmpVercelData, { recursive: true, force: true });

  const hRes = makeRes();
  healthHandler({ method: 'GET' }, hRes);
  assert.equal(hRes.statusCode, 200);
  assert.equal(hRes.body.ok, true);
  assert.equal(hRes.body.platform, 'vercel');

  const sRes = makeRes();
  selectorsHandler({ method: 'GET' }, sRes);
  assert.equal(sRes.statusCode, 200);
  assert.ok(sRes.body.selectors.chesscom && sRes.body.selectors.lichess);

  // Test Telegram Webhook (/start + claim_trial) + stateless activation on Vercel
  const prevSecret = process.env.LICENSE_SECRET;
  const prevToken = process.env.TELEGRAM_BOT_TOKEN;
  const prevChannel = process.env.CHANNEL_USERNAME;
  const prevWebhookSec = process.env.TELEGRAM_WEBHOOK_SECRET;
  const prevFetch = globalThis.fetch;

  process.env.LICENSE_SECRET = 'vercel-test-secret-key';
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  process.env.CHANNEL_USERNAME = '@AeroChess';
  process.env.TELEGRAM_WEBHOOK_SECRET = 'wh-test-sec';

  const tgSent = [];
  globalThis.fetch = async (url, init) => {
    tgSent.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { message_id: 1 } })
    };
  };

  try {
    const tGet = makeRes();
    await telegramHandler({ method: 'GET', headers: {} }, tGet);
    assert.equal(tGet.statusCode, 200);
    assert.equal(tGet.body.ok, true);

    const tBadSec = makeRes();
    await telegramHandler({ method: 'POST', headers: {}, body: {} }, tBadSec);
    assert.equal(tBadSec.statusCode, 401);

    const tStart = makeRes();
    await telegramHandler({
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'wh-test-sec' },
      body: { message: { chat: { id: 999 }, from: { id: 999 }, text: '/start from_channel' } }
    }, tStart);
    assert.equal(tStart.statusCode, 200);
    assert.ok(tgSent.some((c) => c.url.endsWith('/sendMessage') && c.body.reply_markup.inline_keyboard.flat().some((b) => b.url === 'https://t.me/AeroChess')));

    const tTrial = makeRes();
    await telegramHandler({
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'wh-test-sec' },
      body: { callback_query: { id: 'cb1', from: { id: 888888 }, message: { chat: { id: 888888 } }, data: 'claim_trial' } }
    }, tTrial);
    assert.equal(tTrial.statusCode, 200);
    const trialMsg = tgSent.find((c) => c.body.chat_id === 888888 && String(c.body.text).includes('AERO-PRO-'));
    assert.ok(trialMsg, 'Expected trial Pro key sent via webhook');
    const keyMatch = /AERO-PRO-[A-Za-z0-9_-]+-[0-9A-F]{12}/.exec(trialMsg.body.text);
    assert.ok(keyMatch, 'Expected valid AERO-PRO key format');

    // Stateless activate + verify using same LICENSE_SECRET
    const aRes = makeRes();
    await activateHandler({ method: 'POST', body: { key: keyMatch[0], deviceId: 'dev_vercel_1' } }, aRes);
    assert.equal(aRes.statusCode, 200);
    assert.equal(aRes.body.ok, true);
    assert.equal(aRes.body.tier, 'pro');

    const vRes = makeRes();
    await verifyHandler({ method: 'POST', body: { key: keyMatch[0], deviceId: 'dev_vercel_1' } }, vRes);
    assert.equal(vRes.statusCode, 200);
    assert.equal(vRes.body.active, true);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevSecret === undefined) delete process.env.LICENSE_SECRET; else process.env.LICENSE_SECRET = prevSecret;
    if (prevToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = prevToken;
    if (prevChannel === undefined) delete process.env.CHANNEL_USERNAME; else process.env.CHANNEL_USERNAME = prevChannel;
    if (prevWebhookSec === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = prevWebhookSec;
  }
}

function testRealStockfish19Wasm() {
  return new Promise((resolve, reject) => {
    const engineJs = path.join(EXT_DIR, 'engine', 'stockfish-19-lite-single.js');
    const stockfishFactory = require('stockfish');
    const lines = [];
    let finished = false;
    let sf = null;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        if (sf) sf.terminate();
        reject(new Error('Stockfish 19 WASM integration test timed out'));
      }
    }, 15000);

    sf = stockfishFactory(engineJs, (rawLine) => {
      const line = String(rawLine || '').trim();
      if (!line) return;
      lines.push(line);

      if (line === 'uciok') {
        setTimeout(() => {
          sf.processCommand('setoption name MultiPV value 2');
          sf.processCommand('setoption name UCI_ShowWDL value true');
          sf.processCommand('isready');
        }, 0);
      } else if (line === 'readyok') {
        sf.processCommand('position fen r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4');
        sf.processCommand('go depth 10 movetime 3000');
      } else if (line.startsWith('bestmove ')) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try {
          assert.ok(line.startsWith('bestmove h5f7'));
          assert.ok(lines.some((l) => l.includes('multipv 1') && l.includes('score mate 1')));
          assert.ok(lines.some((l) => l.includes('multipv 2')));
          sf.terminate();
          resolve();
        } catch (err) {
          sf.terminate();
          reject(err);
        }
      }
    });

    sf.processCommand('uci');
  });
}

async function main() {
  testSyntaxAndStealthManifest();
  console.log('[test] Stealth manifest + JS/Python syntax: PASS');
  testDefaultsAndCrypto();
  console.log('[test] Defaults & SHA-256/HMAC-SHA256: PASS');
  testChessIntelligence();
  console.log('[test] Opening book, classifier, explainer, Lichess & clock parser: PASS');
  testHumanProfileAndAutoPlayer();
  console.log('[test] HumanProfile Softmax/LogNormal, DPI coords & Free/Pro gating: PASS');
  testUciControllerMock();
  console.log('[test] UCI controller state machine: PASS');
  await testLicenseServerE2E();
  console.log('[test] License HTTP Server E2E: PASS');
  await testInputBridgeDryRunE2E();
  console.log('[test] Win32 OS Input Bridge (Bezier dry-run E2E): PASS');
  await testAutopostStudioE2E();
  console.log('[test] Autopost Studio (templates + HTML sanitizer + queue + publish E2E): PASS');
  await testMcpServerE2E();
  console.log('[test] AeroChess MCP server (stdio, 10 tools, studio E2E): PASS');
  await testVercelServerlessHandlers();
  console.log('[test] Vercel serverless endpoints (telegram webhook + stateless license): PASS');
  await testRealStockfish19Wasm();
  console.log('[test] Stockfish 19 WASM live Mate-in-1 + MultiPV + hybrid go: PASS');
}

main().catch((err) => {
  console.error('[test] FAILED:', err);
  process.exit(1);
});
