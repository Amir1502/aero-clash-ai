(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroUciController = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function parseInfoLine(line) {
    if (!line || !line.startsWith('info ')) return null;
    const tokens = line.trim().split(/\s+/);
    let depth = 0;
    let seldepth = 0;
    let multipv = 1;
    let scoreType = null;
    let scoreValue = 0;
    let bound = null;
    let nodes = 0;
    let nps = 0;
    let timeMs = 0;
    let wdl = null;
    let pv = [];

    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === 'depth' && i + 1 < tokens.length) {
        depth = Number(tokens[++i]) || 0;
      } else if (t === 'seldepth' && i + 1 < tokens.length) {
        seldepth = Number(tokens[++i]) || 0;
      } else if (t === 'multipv' && i + 1 < tokens.length) {
        multipv = Number(tokens[++i]) || 1;
      } else if (t === 'score' && i + 2 < tokens.length) {
        const kind = tokens[++i];
        const val = Number(tokens[++i]);
        if ((kind === 'cp' || kind === 'mate') && Number.isFinite(val)) {
          scoreType = kind;
          scoreValue = val;
        }
        if (tokens[i + 1] === 'upperbound' || tokens[i + 1] === 'lowerbound') {
          bound = tokens[++i];
        }
      } else if (t === 'nodes' && i + 1 < tokens.length) {
        nodes = Number(tokens[++i]) || 0;
      } else if (t === 'nps' && i + 1 < tokens.length) {
        nps = Number(tokens[++i]) || 0;
      } else if (t === 'time' && i + 1 < tokens.length) {
        timeMs = Number(tokens[++i]) || 0;
      } else if (t === 'wdl' && i + 3 < tokens.length) {
        const w = Number(tokens[++i]) || 0;
        const d = Number(tokens[++i]) || 0;
        const l = Number(tokens[++i]) || 0;
        wdl = { w, d, l };
      } else if (t === 'pv') {
        pv = tokens.slice(i + 1).filter(Boolean);
        break;
      }
    }

    if (!scoreType || pv.length === 0) return null;
    return { depth, seldepth, multipv, scoreType, scoreValue, bound, nodes, nps, timeMs, wdl, pv };
  }

  class UciController {
    constructor(adapter, callbacks) {
      this.adapter = adapter;
      this.callbacks = callbacks || {};
      this.state = 'BOOTING'; // BOOTING | READY | SEARCHING | STOPPING
      this.supportedOptions = new Set();
      this.appliedOptions = {};
      this.engineName = 'Stockfish 19';
      this.searchId = 0;
      this.currentJob = null;
      this.pendingJob = null;
      this.waitingReadyForJob = false;
      this.linesByMultiPv = new Map();
      this.lastEmitTs = 0;
      this.emittedMinDepth = false;
      this.logRing = [];
      this.maxLogLines = 40;
      this.emitThrottleMs = 75;
      this.throttleTimer = null;

      this.adapter.onMessage((line) => this._handleLine(String(line || '').trim()));
      this._send('uci');
    }

    _log(dir, msg) {
      this.logRing.push(`${dir} ${msg}`);
      if (this.logRing.length > this.maxLogLines) {
        this.logRing.shift();
      }
    }

    _send(cmd) {
      this._log('>', cmd);
      this.adapter.postMessage(cmd);
    }

    _emitStatus() {
      if (typeof this.callbacks.onStatus === 'function') {
        this.callbacks.onStatus(this.getStatus());
      }
    }

    getStatus() {
      return {
        state: this.state,
        engineName: this.engineName,
        supportedOptions: Array.from(this.supportedOptions),
        activeFen: this.currentJob ? this.currentJob.fen : null,
        searchId: this.searchId,
        logs: this.logRing.slice()
      };
    }

    _handleLine(line) {
      if (!line) return;
      this._log('<', line);

      if (line.startsWith('id name ')) {
        this.engineName = line.slice(8).trim();
        return;
      }

      if (line.startsWith('option name ')) {
        const rest = line.slice(12);
        const typeIdx = rest.indexOf(' type ');
        const optName = (typeIdx >= 0 ? rest.slice(0, typeIdx) : rest).trim();
        if (optName) this.supportedOptions.add(optName);
        return;
      }

      if (line === 'uciok') {
        if (this.state === 'BOOTING') {
          this.state = 'READY';
          this._send('isready');
          this._emitStatus();
        }
        return;
      }

      if (line === 'readyok') {
        if (this.waitingReadyForJob && this.pendingJob) {
          this.waitingReadyForJob = false;
          const job = this.pendingJob;
          this.pendingJob = null;
          this._startJob(job);
        } else if (this.state === 'READY' && this.pendingJob) {
          const job = this.pendingJob;
          this.pendingJob = null;
          this._startJob(job);
        }
        return;
      }

      if (line.startsWith('info ')) {
        if (this.state !== 'SEARCHING' || !this.currentJob) return;
        const parsed = parseInfoLine(line);
        if (!parsed) return;

        const existing = this.linesByMultiPv.get(parsed.multipv);
        // Prefer exact score over bound at same depth; always accept deeper depth
        if (
          existing &&
          existing.depth === parsed.depth &&
          !existing.bound &&
          parsed.bound
        ) {
          return;
        }
        this.linesByMultiPv.set(parsed.multipv, parsed);

        const minDepth = Number(this.currentJob.engineConfig.minDisplayDepth) || 1;
        if (!this.emittedMinDepth && parsed.depth >= minDepth) {
          this.emittedMinDepth = true;
          this._emitUpdate(false);
          return;
        }

        const now = Date.now();
        if (now - this.lastEmitTs >= this.emitThrottleMs) {
          this._emitUpdate(false);
        } else if (!this.throttleTimer) {
          this.throttleTimer = setTimeout(() => {
            this.throttleTimer = null;
            if (this.state === 'SEARCHING' && this.currentJob) {
              this._emitUpdate(false);
            }
          }, this.emitThrottleMs);
        }
        return;
      }

      if (line.startsWith('bestmove ')) {
        if (this.throttleTimer) {
          clearTimeout(this.throttleTimer);
          this.throttleTimer = null;
        }
        const parts = line.split(/\s+/);
        const bestMove = parts[1] && parts[1] !== '(none)' ? parts[1] : null;
        const ponderMove = parts[3] && parts[3] !== '(none)' ? parts[3] : null;

        if (this.state === 'STOPPING') {
          this.state = 'READY';
          this.currentJob = null;
          this.linesByMultiPv.clear();
          if (this.pendingJob) {
            this.waitingReadyForJob = true;
            this._send('isready');
          } else {
            this._emitStatus();
          }
          return;
        }

        if (this.state === 'SEARCHING' && this.currentJob) {
          this._emitUpdate(true, bestMove, ponderMove);
          this.state = 'READY';
          this.currentJob = null;
          this._emitStatus();
          if (this.pendingJob) {
            this.waitingReadyForJob = true;
            this._send('isready');
          }
        }
      }
    }

    _setOptionIfSupported(name, value) {
      if (!this.supportedOptions.has(name)) return;
      const strVal = String(value);
      if (this.appliedOptions[name] === strVal) return;
      this.appliedOptions[name] = strVal;
      this._send(`setoption name ${name} value ${strVal}`);
    }

    _applyEngineOptions(cfg) {
      this._setOptionIfSupported('Hash', cfg.hashMb || 64);
      this._setOptionIfSupported('MultiPV', cfg.multiPv || 1);
      this._setOptionIfSupported('Move Overhead', cfg.moveOverhead ?? 10);
      this._setOptionIfSupported('UCI_ShowWDL', Boolean(cfg.showWdl));

      if (cfg.strengthMode === 'elo') {
        this._setOptionIfSupported('UCI_LimitStrength', true);
        this._setOptionIfSupported('UCI_Elo', cfg.elo || 2200);
        this._setOptionIfSupported('Skill Level', 20);
      } else if (cfg.strengthMode === 'skill') {
        this._setOptionIfSupported('UCI_LimitStrength', false);
        this._setOptionIfSupported('Skill Level', cfg.skillLevel ?? 20);
      } else {
        this._setOptionIfSupported('UCI_LimitStrength', false);
        this._setOptionIfSupported('Skill Level', 20);
      }
    }

    _buildGoCommand(cfg) {
      const mode = cfg.searchMode || 'hybrid';
      const depth = Math.max(1, Number(cfg.depth) || 16);
      const movetime = Math.max(50, Number(cfg.movetimeMs) || 800);
      if (mode === 'depth') return `go depth ${depth}`;
      if (mode === 'movetime') return `go movetime ${movetime}`;
      if (mode === 'infinite') return 'go infinite';
      return `go depth ${depth} movetime ${movetime}`;
    }

    _startJob(job) {
      this.searchId += 1;
      this.currentJob = { ...job, searchId: this.searchId };
      this.linesByMultiPv.clear();
      this.emittedMinDepth = false;
      this.state = 'SEARCHING';

      this._applyEngineOptions(job.engineConfig);
      this._send(`position fen ${job.fen}`);
      this._send(this._buildGoCommand(job.engineConfig));
      this._emitStatus();
    }

    _emitUpdate(isFinal, bestMove, ponderMove) {
      if (!this.currentJob) return;
      this.lastEmitTs = Date.now();
      const sortedLines = Array.from(this.linesByMultiPv.values())
        .sort((a, b) => a.multipv - b.multipv);

      const topDepth = sortedLines.length > 0 ? sortedLines[0].depth : 0;
      const topNps = sortedLines.length > 0 ? sortedLines[0].nps : 0;

      if (typeof this.callbacks.onUpdate === 'function') {
        this.callbacks.onUpdate({
          searchId: this.currentJob.searchId,
          tabId: this.currentJob.tabId,
          fen: this.currentJob.fen,
          coreFen: this.currentJob.coreFen,
          isFinal: Boolean(isFinal),
          bestMove: bestMove || (sortedLines[0] ? sortedLines[0].pv[0] : null),
          ponderMove: ponderMove || (sortedLines[0] && sortedLines[0].pv[1] ? sortedLines[0].pv[1] : null),
          depth: topDepth,
          nps: topNps,
          lines: sortedLines
        });
      }
    }

    analyze(fen, coreFen, engineConfig, tabId) {
      const job = { fen, coreFen, engineConfig: engineConfig || {}, tabId: tabId ?? null };
      if (this.state === 'BOOTING') {
        this.pendingJob = job;
        return;
      }
      if (this.state === 'SEARCHING') {
        this.pendingJob = job;
        this.state = 'STOPPING';
        if (this.throttleTimer) {
          clearTimeout(this.throttleTimer);
          this.throttleTimer = null;
        }
        this._send('stop');
        this._emitStatus();
        return;
      }
      if (this.state === 'STOPPING') {
        this.pendingJob = job;
        return;
      }
      this._startJob(job);
    }

    stop() {
      this.pendingJob = null;
      this.waitingReadyForJob = false;
      if (this.throttleTimer) {
        clearTimeout(this.throttleTimer);
        this.throttleTimer = null;
      }
      if (this.state === 'SEARCHING') {
        this.state = 'STOPPING';
        this._send('stop');
        this._emitStatus();
      }
    }

    clearHash() {
      if (this.supportedOptions.has('Clear Hash')) {
        this._send('setoption name Clear Hash value true');
      }
    }

    dispose() {
      if (this.throttleTimer) {
        clearTimeout(this.throttleTimer);
        this.throttleTimer = null;
      }
      try {
        this._send('quit');
      } catch (_) {}
      try {
        this.adapter.terminate();
      } catch (_) {}
    }
  }

  return {
    UciController,
    parseInfoLine
  };
});
