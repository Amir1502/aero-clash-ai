package com.aerochess.ai.engine

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.aerochess.ai.chess.ChessIntelligence
import com.aerochess.ai.chess.ChessRules
import com.aerochess.ai.license.LicenseActionResult
import com.aerochess.ai.license.LicenseCrypto
import com.aerochess.ai.license.LicenseRepository
import com.aerochess.ai.model.AnalysisSnapshot
import com.aerochess.ai.model.AppSettings
import com.aerochess.ai.model.ArrowStyle
import com.aerochess.ai.model.BoardBounds
import com.aerochess.ai.model.EngineLine
import com.aerochess.ai.model.EngineRuntimeStatus
import com.aerochess.ai.model.GameMoveRecord
import com.aerochess.ai.model.HumanEloProfile
import com.aerochess.ai.model.LicenseState
import com.aerochess.ai.model.MoveBadge
import com.aerochess.ai.model.SyzygyResult
import com.aerochess.ai.model.TierCapabilities
import com.aerochess.ai.model.TouchStyle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class EngineCoordinator private constructor(private val appContext: Context) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val settingsPrefs = appContext.getSharedPreferences("aerochess_settings_prefs", Context.MODE_PRIVATE)
    val licenseRepo = LicenseRepository(appContext)

    private val _licenseState = MutableStateFlow(licenseRepo.loadState())
    val licenseState: StateFlow<LicenseState> = _licenseState.asStateFlow()

    private val _capabilities = MutableStateFlow(LicenseCrypto.resolveCapabilities(_licenseState.value))
    val capabilities: StateFlow<TierCapabilities> = _capabilities.asStateFlow()

    private val _settings = MutableStateFlow(loadSettings())
    val settings: StateFlow<AppSettings> = _settings.asStateFlow()

    private val _bounds = MutableStateFlow(loadBounds())
    val bounds: StateFlow<BoardBounds> = _bounds.asStateFlow()

    private val _analysis = MutableStateFlow(AnalysisSnapshot(fen = ChessRules.START_FEN))
    val analysis: StateFlow<AnalysisSnapshot> = _analysis.asStateFlow()

    private val _history = MutableStateFlow<List<GameMoveRecord>>(emptyList())
    val history: StateFlow<List<GameMoveRecord>> = _history.asStateFlow()

    private val _stealthHidden = MutableStateFlow(false)
    val stealthHidden: StateFlow<Boolean> = _stealthHidden.asStateFlow()

    private val _overlayRunning = MutableStateFlow(false)
    val overlayRunning: StateFlow<Boolean> = _overlayRunning.asStateFlow()

    private val _captureRunning = MutableStateFlow(false)
    val captureRunning: StateFlow<Boolean> = _captureRunning.asStateFlow()

    private val _calibrating = MutableStateFlow(false)
    val calibrating: StateFlow<Boolean> = _calibrating.asStateFlow()

    private var lastAnalyzedFen: String = ""
    private var prevEvalWinPct: Double = 50.0
    private var prevBestMoveUci: String = ""
    private var syzygyCache: Pair<String, SyzygyResult?>? = null
    private var pendingAutoPlayRunnable: Runnable? = null
    private var lastAutoPlayedFen: String = ""

    var webViewAutoMoveCallback: ((uci: String, style: TouchStyle) -> Unit)? = null
    var externalAutoMoveCallback: ((uci: String, style: TouchStyle) -> Unit)? = null

    val engine = StockfishEngine(appContext) { update ->
        handleEngineEval(update)
    }

    val engineStatus: StateFlow<EngineRuntimeStatus> get() = engine.status

    init {
        engine.start()
        scope.launch {
            if (_licenseState.value.key.isNotBlank()) {
                val res = licenseRepo.verifyCurrent()
                _licenseState.value = res.state
                refreshCapabilities()
            }
        }
    }

    private fun refreshCapabilities() {
        val caps = LicenseCrypto.resolveCapabilities(_licenseState.value)
        _capabilities.value = caps
        val clamped = LicenseCrypto.clampSettings(_settings.value, caps)
        _settings.value = clamped
        saveSettings(clamped)
    }

    fun updateSettings(transform: (AppSettings) -> AppSettings) {
        val raw = transform(_settings.value)
        val clamped = LicenseCrypto.clampSettings(raw, _capabilities.value)
        _settings.value = clamped
        saveSettings(clamped)
    }

    fun updateBounds(newBounds: BoardBounds) {
        _bounds.value = newBounds
        settingsPrefs.edit()
            .putFloat("b_left", newBounds.left)
            .putFloat("b_top", newBounds.top)
            .putFloat("b_right", newBounds.right)
            .putFloat("b_bottom", newBounds.bottom)
            .putBoolean("b_flip", newBounds.flipped)
            .apply()
    }

    fun setOverlayRunning(running: Boolean) {
        _overlayRunning.value = running
    }

    fun setCaptureRunning(running: Boolean) {
        _captureRunning.value = running
    }

    fun setCalibrating(active: Boolean) {
        _calibrating.value = active
    }

    fun toggleStealthHidden(forceHide: Boolean? = null) {
        val next = forceHide ?: !_stealthHidden.value
        _stealthHidden.value = next
        if (next) {
            cancelScheduledAutoPlay()
            updateSettings { it.copy(autoplayEnabled = false) }
        }
    }

    fun panicStop() {
        cancelScheduledAutoPlay()
        updateSettings { it.copy(autoplayEnabled = false) }
        _stealthHidden.value = true
        vibratePattern(longArrayOf(0, 45, 45, 45))
    }

    fun resetGameSession(initialFen: String = ChessRules.START_FEN) {
        cancelScheduledAutoPlay()
        lastAnalyzedFen = ""
        lastAutoPlayedFen = ""
        prevEvalWinPct = 50.0
        prevBestMoveUci = ""
        _history.value = emptyList()
        analyzePosition(initialFen, isWebViewContext = false, clockSec = null)
    }

    suspend fun activateKey(key: String): LicenseActionResult {
        val res = licenseRepo.activateKey(key)
        _licenseState.value = res.state
        refreshCapabilities()
        return res
    }

    suspend fun verifyKey(): LicenseActionResult {
        val res = licenseRepo.verifyCurrent()
        _licenseState.value = res.state
        refreshCapabilities()
        return res
    }

    fun logoutLicense() {
        _licenseState.value = licenseRepo.clearLicense()
        refreshCapabilities()
    }

    fun analyzePosition(
        fen: String,
        isWebViewContext: Boolean,
        clockSec: Double? = null,
        lastPlayedUci: String? = null
    ) {
        if (!ChessRules.validateFen(fen).valid) return
        if (fen == lastAnalyzedFen && _analysis.value.lines.isNotEmpty()) return

        cancelScheduledAutoPlay()
        val oldFen = lastAnalyzedFen
        lastAnalyzedFen = fen
        val cfg = _settings.value
        val caps = _capabilities.value

        if (!lastPlayedUci.isNullOrBlank() && oldFen.isNotBlank() && oldFen != fen) {
            recordPlayedMove(oldFen, lastPlayedUci)
        }

        val opening = if (cfg.openingBook && caps.openingBook) ChessIntelligence.lookupOpening(fen) else null
        _analysis.value = _analysis.value.copy(
            fen = fen,
            openingEco = opening?.eco.orEmpty(),
            openingNameRu = opening?.nameRu.orEmpty(),
            isComputing = true
        )

        if (cfg.syzygyEnabled && caps.syzygyTablebase && ChessRules.countPieces(fen) <= 7) {
            scope.launch {
                val tb = ChessIntelligence.querySyzygy(fen)
                if (tb != null && lastAnalyzedFen == fen) {
                    syzygyCache = fen to tb
                    _analysis.value = _analysis.value.copy(syzygy = tb)
                }
            }
        }

        engine.analyze(fen, cfg.depth.coerceAtMost(caps.maxDepth), cfg.multiPv.coerceAtMost(caps.maxMultiPv))

        if (cfg.autoplayEnabled && caps.liveAutoPlay && !_stealthHidden.value) {
            scheduleAutoPlayCheck(fen, isWebViewContext, clockSec)
        }
    }

    private fun recordPlayedMove(fenBefore: String, uci: String) {
        val stateBefore = ChessRules.parseFen(fenBefore) ?: return
        val san = ChessRules.uciToSan(fenBefore, uci)
        val afterWin = _analysis.value.whiteWinPct
        val moverIsWhite = stateBefore.turn == 'w'
        val moverBefore = if (moverIsWhite) prevEvalWinPct else 100.0 - prevEvalWinPct
        val moverAfter = if (moverIsWhite) afterWin else 100.0 - afterWin
        val acc = ChessIntelligence.computeMoveAccuracy(moverBefore, moverAfter)
        val isBook = ChessIntelligence.isBookMove(fenBefore, uci)
        val badge = ChessIntelligence.classifyMove(
            winBefore = moverBefore,
            winAfter = moverAfter,
            isBestMove = uci == prevBestMoveUci,
            isBook = isBook
        )
        val rec = GameMoveRecord(
            ply = _history.value.size + 1,
            fenBefore = fenBefore,
            uci = uci,
            san = san,
            winBefore = moverBefore,
            winAfter = moverAfter,
            accuracy = acc,
            badge = badge,
            evalLabel = _analysis.value.evalDisplay
        )
        val cap = _capabilities.value.gameReviewMaxPlies
        val updated = (_history.value + rec).takeLast(if (cap == Int.MAX_VALUE) 400 else cap)
        _history.value = updated
    }

    private fun handleEngineEval(update: EngineEvalUpdate) {
        if (update.fen != lastAnalyzedFen) return
        val state = ChessRules.parseFen(update.fen) ?: return
        val cfg = _settings.value
        val caps = _capabilities.value
        val topLine = update.lines.firstOrNull()
        val bestUci = update.bestMoveUci.ifBlank { topLine?.bestUci.orEmpty() }
        val threatUci = if (cfg.showThreatArrow && caps.threatArrow && (topLine?.pv?.size ?: 0) >= 2) {
            topLine!!.pv[1]
        } else ""

        val moverWin = if (topLine != null) {
            ChessIntelligence.evalToWinPercent(topLine.scoreType, topLine.scoreValue)
        } else 50.0
        val whiteWin = if (state.turn == 'w') moverWin else 100.0 - moverWin
        val evalStr = ChessIntelligence.formatEvalDisplay(topLine, state.turn)
        val bestSan = if (bestUci.isNotBlank()) ChessRules.uciToSan(update.fen, bestUci) else ""
        val tb = if (syzygyCache?.first == update.fen) syzygyCache?.second else null
        val coach = if (cfg.moveCoach && caps.moveCoach && bestUci.isNotBlank()) {
            ChessIntelligence.explainMove(update.fen, bestUci, topLine, tb)
        } else null

        val isBook = cfg.openingBook && caps.openingBook && ChessIntelligence.isBookMove(update.fen, bestUci)
        val badge = when {
            !cfg.showBadges || !caps.moveBadges -> null
            tb != null && tb.bestMoveUci == bestUci -> MoveBadge.TABLEBASE
            isBook -> MoveBadge.BOOK
            topLine?.scoreType == "mate" && topLine.scoreValue > 0 -> MoveBadge.BRILLIANT
            topLine != null -> MoveBadge.BEST
            else -> null
        }

        if (update.isFinal) {
            prevEvalWinPct = whiteWin
            prevBestMoveUci = bestUci
            if (cfg.hapticCues && caps.hapticCues) {
                triggerHapticForEval(topLine, badge)
            }
        }

        _analysis.value = _analysis.value.copy(
            fen = update.fen,
            depth = topLine?.depth ?: _analysis.value.depth,
            bestMoveUci = bestUci,
            bestMoveSan = bestSan,
            threatMoveUci = threatUci,
            lines = update.lines,
            evalDisplay = evalStr,
            whiteWinPct = whiteWin,
            coachTag = coach?.shortTag.orEmpty(),
            coachTextRu = coach?.textRu.orEmpty(),
            badge = badge,
            syzygy = tb,
            isComputing = !update.isFinal,
            timestampMs = System.currentTimeMillis()
        )
    }

    private fun scheduleAutoPlayCheck(fen: String, isWebViewContext: Boolean, clockSec: Double?) {
        if (fen == lastAutoPlayedFen) return
        val cfg = _settings.value
        val opening = ChessIntelligence.lookupOpening(fen)
        val snap = _analysis.value
        val lines = snap.lines
        val sharpness = if (lines.size >= 2) {
            kotlin.math.abs(
                ChessIntelligence.evalToWinPercent(lines[0].scoreType, lines[0].scoreValue) -
                    ChessIntelligence.evalToWinPercent(lines[1].scoreType, lines[1].scoreValue)
            )
        } else 0.0

        val thinkMs = ChessIntelligence.computeHumanThinkTimeMs(
            settings = cfg,
            ply = _history.value.size,
            isBook = opening != null && opening.nextMoves.isNotEmpty(),
            isMate = lines.firstOrNull()?.scoreType == "mate",
            sharpnessWinGap = sharpness,
            clockSec = clockSec
        )

        val runnable = Runnable {
            val latest = _analysis.value
            val currentCfg = _settings.value
            if (!currentCfg.autoplayEnabled || _stealthHidden.value) return@Runnable
            if (latest.fen != fen || fen == lastAutoPlayedFen) return@Runnable
            val availLines = latest.lines
            if (availLines.isEmpty()) {
                // Retry briefly if engine has not emitted first depth yet
                scheduleAutoPlayCheck(fen, isWebViewContext, clockSec)
                return@Runnable
            }
            val pick = ChessIntelligence.selectHumanMove(
                lines = availLines,
                profile = currentCfg.humanProfile,
                bookMoves = opening?.nextMoves.orEmpty()
            )
            var chosenUci = availLines.getOrNull(pick.selectedIndex)?.bestUci ?: latest.bestMoveUci
            if (currentCfg.blunderGuard && pick.expectedDropWinPct > 12.0) {
                chosenUci = availLines.firstOrNull()?.bestUci ?: chosenUci
            }
            if (chosenUci.length < 4) return@Runnable
            lastAutoPlayedFen = fen
            if (isWebViewContext) {
                webViewAutoMoveCallback?.invoke(chosenUci, currentCfg.touchStyle)
            } else {
                externalAutoMoveCallback?.invoke(chosenUci, currentCfg.touchStyle)
            }
        }
        pendingAutoPlayRunnable = runnable
        mainHandler.postDelayed(runnable, thinkMs)
    }

    private fun cancelScheduledAutoPlay() {
        pendingAutoPlayRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingAutoPlayRunnable = null
    }

    private fun triggerHapticForEval(line: EngineLine?, badge: MoveBadge?) {
        if (badge == MoveBadge.BRILLIANT || (line?.scoreType == "mate" && line.scoreValue > 0)) {
            vibratePattern(longArrayOf(0, 35, 55, 70))
        } else if (badge == MoveBadge.BLUNDER) {
            vibratePattern(longArrayOf(0, 110))
        } else if (_settings.value.invisibleVibrationMode && _capabilities.value.invisibleVibrationMode) {
            vibratePattern(longArrayOf(0, 22))
        }
    }

    @Suppress("DEPRECATION")
    private fun vibratePattern(timings: LongArray) {
        try {
            val vib = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val mgr = appContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                mgr?.defaultVibrator
            } else {
                appContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            vib?.vibrate(VibrationEffect.createWaveform(timings, -1))
        } catch (_: Exception) {}
    }

    private fun loadBounds(): BoardBounds {
        val dm = appContext.resources.displayMetrics
        val defaultLeft = 36f
        val defaultWidth = (dm.widthPixels - 72f).coerceAtLeast(320f)
        val defaultTop = (dm.heightPixels * 0.25f)
        return BoardBounds(
            left = settingsPrefs.getFloat("b_left", defaultLeft),
            top = settingsPrefs.getFloat("b_top", defaultTop),
            right = settingsPrefs.getFloat("b_right", defaultLeft + defaultWidth),
            bottom = settingsPrefs.getFloat("b_bottom", defaultTop + defaultWidth),
            flipped = settingsPrefs.getBoolean("b_flip", false)
        )
    }

    private fun loadSettings(): AppSettings {
        val base = AppSettings(
            depth = settingsPrefs.getInt("depth", 18),
            multiPv = settingsPrefs.getInt("multi_pv", 3),
            arrowStyle = ArrowStyle.fromWire(settingsPrefs.getString("arrow_style", "neon")),
            showThreatArrow = settingsPrefs.getBoolean("threat_arrow", true),
            showEvalBar = settingsPrefs.getBoolean("eval_bar", true),
            showBadges = settingsPrefs.getBoolean("badges", true),
            openingBook = settingsPrefs.getBoolean("opening_book", true),
            moveCoach = settingsPrefs.getBoolean("move_coach", true),
            syzygyEnabled = settingsPrefs.getBoolean("syzygy", true),
            tiktokMode = settingsPrefs.getBoolean("tiktok", false),
            shakeToHide = settingsPrefs.getBoolean("shake_hide", true),
            hapticCues = settingsPrefs.getBoolean("haptic", true),
            flagSecure = settingsPrefs.getBoolean("flag_secure", false),
            invisibleVibrationMode = settingsPrefs.getBoolean("invis_vib", false),
            autoScanOverlay = settingsPrefs.getBoolean("auto_scan", true),
            autoplayEnabled = false,
            autoplayInstant = settingsPrefs.getBoolean("ap_instant", false),
            humanProfile = HumanEloProfile.fromWire(settingsPrefs.getString("human_profile", "1800")),
            minDelayMs = settingsPrefs.getInt("min_delay", 450),
            maxDelayMs = settingsPrefs.getInt("max_delay", 1700),
            bulletReflex = settingsPrefs.getBoolean("bullet_reflex", true),
            blunderGuard = settingsPrefs.getBoolean("blunder_guard", true),
            touchStyle = TouchStyle.fromWire(settingsPrefs.getString("touch_style", "bezier")),
            targetSiteUrl = settingsPrefs.getString("target_url", "https://lichess.org") ?: "https://lichess.org"
        )
        return LicenseCrypto.clampSettings(base, LicenseCrypto.resolveCapabilities(licenseRepo.loadState()))
    }

    private fun saveSettings(s: AppSettings) {
        settingsPrefs.edit()
            .putInt("depth", s.depth)
            .putInt("multi_pv", s.multiPv)
            .putString("arrow_style", s.arrowStyle.wireName)
            .putBoolean("threat_arrow", s.showThreatArrow)
            .putBoolean("eval_bar", s.showEvalBar)
            .putBoolean("badges", s.showBadges)
            .putBoolean("opening_book", s.openingBook)
            .putBoolean("move_coach", s.moveCoach)
            .putBoolean("syzygy", s.syzygyEnabled)
            .putBoolean("tiktok", s.tiktokMode)
            .putBoolean("shake_hide", s.shakeToHide)
            .putBoolean("haptic", s.hapticCues)
            .putBoolean("flag_secure", s.flagSecure)
            .putBoolean("invis_vib", s.invisibleVibrationMode)
            .putBoolean("auto_scan", s.autoScanOverlay)
            .putBoolean("ap_instant", s.autoplayInstant)
            .putString("human_profile", s.humanProfile.wireName)
            .putInt("min_delay", s.minDelayMs)
            .putInt("max_delay", s.maxDelayMs)
            .putBoolean("bullet_reflex", s.bulletReflex)
            .putBoolean("blunder_guard", s.blunderGuard)
            .putString("touch_style", s.touchStyle.wireName)
            .putString("target_url", s.targetSiteUrl)
            .apply()
    }

    companion object {
        @Volatile
        private var instance: EngineCoordinator? = null

        fun getInstance(context: Context): EngineCoordinator {
            return instance ?: synchronized(this) {
                instance ?: EngineCoordinator(context.applicationContext).also { instance = it }
            }
        }
    }
}
