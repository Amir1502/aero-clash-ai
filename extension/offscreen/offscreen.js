(function () {
  'use strict';

  const { UciController } = globalThis.AeroUciController;
  const { validateFen } = globalThis.AeroChessUtils;

  let controller = null;
  let worker = null;
  let restartAttempts = 0;
  const MAX_RESTARTS = 3;
  let lastError = null;

  function sendRuntime(payload) {
    try {
      chrome.runtime.sendMessage(payload).catch(() => {});
    } catch (_) {}
  }

  function createEngine() {
    if (controller) {
      controller.dispose();
      controller = null;
    }
    lastError = null;

    const engineUrl = chrome.runtime.getURL('engine/stockfish-19-lite-single.js');
    worker = new Worker(engineUrl);

    const listeners = new Set();
    worker.onmessage = (ev) => {
      const line = typeof ev.data === 'string' ? ev.data : String(ev.data || '');
      for (const fn of listeners) fn(line);
    };

    worker.onerror = (err) => {
      lastError = err && err.message ? err.message : 'Stockfish worker error';
      sendRuntime({
        type: 'ENGINE_STATUS',
        status: {
          state: 'ERROR',
          error: lastError,
          engineName: 'Stockfish 19',
          supportedOptions: [],
          logs: []
        }
      });

      if (restartAttempts < MAX_RESTARTS) {
        restartAttempts += 1;
        setTimeout(() => createEngine(), 350 * restartAttempts);
      }
    };

    const adapter = {
      postMessage: (cmd) => worker.postMessage(cmd),
      onMessage: (fn) => listeners.add(fn),
      terminate: () => worker.terminate()
    };

    controller = new UciController(adapter, {
      onUpdate: (update) => {
        restartAttempts = 0;
        sendRuntime({ type: 'ENGINE_UPDATE', update });
      },
      onStatus: (status) => {
        sendRuntime({
          type: 'ENGINE_STATUS',
          status: { ...status, error: lastError }
        });
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen') return false;

    if (msg.type === 'ENGINE_ANALYZE') {
      if (!controller) createEngine();
      const check = validateFen(msg.fen);
      if (!check.valid) {
        sendResponse({ ok: false, error: check.error });
        return false;
      }
      controller.analyze(check.normalizedFen, check.coreFen, msg.engineConfig || {}, msg.tabId);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'ENGINE_STOP') {
      if (controller) controller.stop();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'ENGINE_CLEAR_HASH') {
      if (controller) controller.clearHash();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'ENGINE_RESTART') {
      restartAttempts = 0;
      createEngine();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'ENGINE_GET_STATUS') {
      const status = controller
        ? { ...controller.getStatus(), error: lastError }
        : { state: 'BOOTING', engineName: 'Stockfish 19', supportedOptions: [], logs: [], error: lastError };
      sendResponse({ ok: true, status });
      return false;
    }

    return false;
  });

  createEngine();
})();
