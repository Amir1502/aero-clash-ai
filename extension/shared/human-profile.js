(function (root, factory) {
  const Utils = root.AeroChessUtils || (typeof require === 'function' ? require('./chess-utils.js') : null);
  const api = factory(Utils);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AeroHumanProfile = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Utils) {
  'use strict';

  const PROFILE_PARAMS = {
    '200':  { softmaxTempWinPct: 18.0, maxDropWinPct: 45.0, inaccuracyChance: 0.65, baseThinkMs: 1600, thinkSpread: 0.68, engineDepthCap: 4, skillLevel: 0 },
    '400':  { softmaxTempWinPct: 13.0, maxDropWinPct: 34.0, inaccuracyChance: 0.52, baseThinkMs: 1500, thinkSpread: 0.65, engineDepthCap: 5, skillLevel: 1 },
    '600':  { softmaxTempWinPct: 9.5, maxDropWinPct: 25.0, inaccuracyChance: 0.42, baseThinkMs: 1400, thinkSpread: 0.62, engineDepthCap: 6, skillLevel: 2 },
    '800':  { softmaxTempWinPct: 6.8, maxDropWinPct: 18.0, inaccuracyChance: 0.32, baseThinkMs: 1320, thinkSpread: 0.58, engineDepthCap: 8, skillLevel: 4 },
    '1200': { softmaxTempWinPct: 4.5, maxDropWinPct: 12.0, inaccuracyChance: 0.24, baseThinkMs: 1250, thinkSpread: 0.55 },
    '1500': { softmaxTempWinPct: 3.1, maxDropWinPct: 8.5, inaccuracyChance: 0.16, baseThinkMs: 1150, thinkSpread: 0.50 },
    '1800': { softmaxTempWinPct: 2.0, maxDropWinPct: 5.5, inaccuracyChance: 0.10, baseThinkMs: 1050, thinkSpread: 0.45 },
    '2100': { softmaxTempWinPct: 1.2, maxDropWinPct: 3.2, inaccuracyChance: 0.05, baseThinkMs: 950, thinkSpread: 0.42 },
    '2400': { softmaxTempWinPct: 0.65, maxDropWinPct: 1.6, inaccuracyChance: 0.02, baseThinkMs: 850, thinkSpread: 0.38 },
    'max':  { softmaxTempWinPct: 0.0, maxDropWinPct: 0.0, inaccuracyChance: 0.0, baseThinkMs: 550, thinkSpread: 0.25 }
  };

  function lineMoverWinPct(line) {
    if (!line) return 50;
    if (line.scoreType === 'mate') {
      return line.scoreValue >= 0 ? 100 : 0;
    }
    return Utils ? Utils.evalToWinPercent({ type: 'cp', value: line.scoreValue }) : 50;
  }

  function selectHumanMove(lines, profileName, context, rng) {
    const rand = typeof rng === 'function' ? rng : Math.random;
    if (!Array.isArray(lines) || lines.length === 0) {
      return { selectedIndex: 0, expectedDropWinPct: 0, reason: 'empty' };
    }
    const profile = PROFILE_PARAMS[profileName] || PROFILE_PARAMS['1800'];
    if (profileName === 'max' || lines.length === 1) {
      return { selectedIndex: 0, expectedDropWinPct: 0, reason: 'max-profile' };
    }

    const best = lines[0];
    const maxForceMate = (profileName === '200' || profileName === '400') ? 1 : 2;
    if (best.scoreType === 'mate' && best.scoreValue > 0 && best.scoreValue <= maxForceMate) {
      return { selectedIndex: 0, expectedDropWinPct: 0, reason: 'forced-mate' };
    }

    const bestWin = lineMoverWinPct(best);

    // Book preference if available among MultiPV lines
    if (context && context.isBook && Array.isArray(context.bookMoves) && context.bookMoves.length > 0) {
      const bookCandidates = [];
      for (let i = 0; i < lines.length; i++) {
        const uci = lines[i].pv && lines[i].pv[0];
        if (uci && context.bookMoves.includes(uci) && bestWin - lineMoverWinPct(lines[i]) <= profile.maxDropWinPct) {
          bookCandidates.push(i);
        }
      }
      if (bookCandidates.length > 0) {
        const chosen = bookCandidates[Math.floor(rand() * bookCandidates.length)];
        return {
          selectedIndex: chosen,
          expectedDropWinPct: Math.max(0, bestWin - lineMoverWinPct(lines[chosen])),
          reason: 'book'
        };
      }
    }

    const candidates = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.scoreType === 'mate' && l.scoreValue < 0 && !(best.scoreType === 'mate' && best.scoreValue < 0)) {
        continue;
      }
      const w = lineMoverWinPct(l);
      const drop = Math.max(0, bestWin - w);
      if (drop <= profile.maxDropWinPct) {
        candidates.push({ index: i, drop });
      }
    }

    if (candidates.length <= 1) {
      return { selectedIndex: 0, expectedDropWinPct: 0, reason: 'single-candidate' };
    }

    // Softmax / Boltzmann weighting over win% drop
    const temp = Math.max(0.1, profile.softmaxTempWinPct);
    const weights = candidates.map((c) => {
      let w = Math.exp(-c.drop / temp);
      if (c.index > 0 && rand() < profile.inaccuracyChance) {
        w *= 1.4;
      }
      return w;
    });
    const sumW = weights.reduce((a, b) => a + b, 0);
    let r = rand() * sumW;
    for (let i = 0; i < candidates.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        return {
          selectedIndex: candidates[i].index,
          expectedDropWinPct: candidates[i].drop,
          reason: 'softmax'
        };
      }
    }

    return {
      selectedIndex: candidates[0].index,
      expectedDropWinPct: candidates[0].drop,
      reason: 'softmax-fallback'
    };
  }

  function gaussianSample(rng) {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  }

  function computeHumanThinkTimeMs(autoplayCfg, stealthCfg, context, rng) {
    const rand = typeof rng === 'function' ? rng : Math.random;
    const ap = autoplayCfg || {};
    const st = stealthCfg || {};
    const ctx = context || {};

    const minD = Math.max(50, Number(ap.minDelayMs) || 350);
    const maxD = Math.max(minD, Number(ap.maxDelayMs) || 1600);
    const mode = ap.mode || 'human';

    if (mode === 'instant') {
      return Math.round(minD + rand() * 55);
    }

    const profile = PROFILE_PARAMS[st.humanProfile] || PROFILE_PARAMS['1800'];
    const midBase = Math.max(minD, Math.min(maxD, (minD + maxD) * 0.48));
    let median = (midBase + profile.baseThinkMs) * 0.5;

    // 1. Book / Recapture / Mate-in-1 fast reflex
    if (ctx.isBook) {
      median *= 0.45;
    } else if (ctx.isMate || ctx.isRecapture) {
      median *= 0.48;
    }

    // 2. Position sharpness (critical gap between top-1 and top-2)
    const gap = Number(ctx.sharpnessWinGap) || 0;
    if (!ctx.isBook && gap >= 12) {
      median *= 1.55;
    } else if (!ctx.isBook && gap >= 6) {
      median *= 1.25;
    }

    // 3. Game phase (ply)
    const ply = Number(ctx.ply) || 0;
    if (ply >= 12 && ply <= 44) {
      median *= 1.22;
    } else if (ply > 50) {
      median *= 0.85;
    }

    // 4. Clock pressure
    const clockSec = typeof ctx.clockSec === 'number' && Number.isFinite(ctx.clockSec) ? ctx.clockSec : null;
    if (st.respectClock !== false && clockSec !== null) {
      if (clockSec < 15) {
        return Math.round(220 + rand() * 480);
      }
      if (clockSec < 45) {
        median *= 0.45;
      } else if (clockSec < 90) {
        median *= 0.72;
      }
    }

    // 5. Log-Normal right-skewed sampling
    const z = Math.max(-2.0, Math.min(2.4, gaussianSample(rand)));
    let delay = median * Math.exp(profile.thinkSpread * z);

    // 6. Occasional deep middlegame think
    const longChance = Math.max(0, Math.min(0.25, Number(st.longThinkChance) || 0));
    if (!ctx.isBook && ply >= 10 && (clockSec === null || clockSec > 90) && rand() < longChance) {
      delay *= (1.8 + rand() * 1.1);
    }

    const upperCap = Math.round(maxD * 2.5);
    return Math.round(Math.max(minD, Math.min(upperCap, delay)));
  }

  return {
    PROFILE_PARAMS,
    selectHumanMove,
    computeHumanThinkTimeMs
  };
});
