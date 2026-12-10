'use strict';

const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 32768) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(JSON.stringify(obj));
}

function createInputBridgeServer(opts) {
  const pythonPath = (opts && opts.pythonPath) || process.env.PYTHON_PATH || 'python';
  const scriptPath = (opts && opts.scriptPath) || path.join(__dirname, 'win_input.py');

  let worker = null;
  let reqSeq = 0;
  let stdoutBuf = '';
  const pending = new Map();
  let disposed = false;

  function spawnWorker() {
    if (disposed) return;
    worker = spawn(pythonPath, [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'] });

    worker.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          const resolver = pending.get(msg.id);
          if (resolver) {
            pending.delete(msg.id);
            resolver(msg);
          }
        } catch (_) {}
      }
    });

    worker.on('exit', () => {
      for (const [id, fn] of pending.entries()) {
        pending.delete(id);
        fn({ ok: false, error: 'win_input worker exited' });
      }
      worker = null;
    });
  }

  function runWorkerCommand(payload) {
    if (!worker) spawnWorker();
    return new Promise((resolve) => {
      const id = `w_${++reqSeq}`;
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve({ ok: false, error: 'win_input timeout' });
        }
      }, 6000);

      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });

      try {
        worker.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    });
  }

  spawnWorker();

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    const urlPath = (req.url || '/').split('?')[0];
    try {
      if (req.method === 'GET' && urlPath === '/health') {
        sendJson(res, 200, { ok: true, mode: 'win32-sendinput', workerAlive: Boolean(worker) });
        return;
      }

      if (req.method === 'POST' && urlPath === '/input/move') {
        const body = await readJsonBody(req);
        if (!body.from || !body.to) {
          sendJson(res, 400, { ok: false, error: 'from and to coordinates required' });
          return;
        }
        const result = await runWorkerCommand(body);
        sendJson(res, result.ok ? 200 : 409, result);
        return;
      }

      if (req.method === 'POST' && urlPath === '/input/abort') {
        if (worker) {
          worker.kill();
          worker = null;
        }
        sendJson(res, 200, { ok: true, aborted: true });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err && err.message ? err.message : 'Bad request' });
    }
  });

  server.on('close', () => {
    disposed = true;
    if (worker) {
      worker.kill();
      worker = null;
    }
  });

  return server;
}

if (require.main === module) {
  const port = Number(process.env.INPUT_BRIDGE_PORT) || 8788;
  const server = createInputBridgeServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`[input-bridge] Win32 SendInput bridge listening on http://127.0.0.1:${port}`);
  });
}

module.exports = { createInputBridgeServer };
