package com.aeroclash.ai.engine

import android.content.Context
import com.aeroclash.ai.model.AppSettings
import com.aeroclash.ai.model.BattleSnapshot
import com.aeroclash.ai.model.CardInfo
import com.aeroclash.ai.model.ClashConstants
import com.aeroclash.ai.model.RecommendedPlay
import com.aeroclash.ai.model.ViewportMapper
import com.aeroclash.ai.model.ViewportRect
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class ClashCoordinator private constructor(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("aeroclash_prefs", Context.MODE_PRIVATE)

    private val _settings = MutableStateFlow(loadSettings())
    val settings: StateFlow<AppSettings> = _settings.asStateFlow()

    private val _snapshot = MutableStateFlow(BattleSnapshot())
    val snapshot: StateFlow<BattleSnapshot> = _snapshot.asStateFlow()

    private val _overlayRunning = MutableStateFlow(false)
    val overlayRunning: StateFlow<Boolean> = _overlayRunning.asStateFlow()

    private val _captureRunning = MutableStateFlow(false)
    val captureRunning: StateFlow<Boolean> = _captureRunning.asStateFlow()

    private val _overlayHidden = MutableStateFlow(false)
    val overlayHidden: StateFlow<Boolean> = _overlayHidden.asStateFlow()

    private val _viewport = MutableStateFlow(ViewportRect(0, 0, 1080, 2400))
    val viewport: StateFlow<ViewportRect> = _viewport.asStateFlow()

    @Volatile
    var allCardsCatalog: List<CardInfo> = emptyList()

    @Volatile
    var onDeckChanged: ((List<String>) -> Unit)? = null

    @Volatile
    var onAutoPlayRequested: ((RecommendedPlay, ViewportRect) -> Unit)? = null

    private var lastAutoPlayMs = 0L

    private fun loadSettings(): AppSettings {
        val rawDeck = prefs.getString("deck", null)
        val deck = rawDeck?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }
            ?.takeIf { it.size == 8 } ?: ClashConstants.DEFAULT_DECK
        return AppSettings(
            deck = deck,
            advisorOnly = prefs.getBoolean("advisorOnly", true),
            showOverlay = prefs.getBoolean("showOverlay", true),
            showUnitBoxes = prefs.getBoolean("showUnitBoxes", true),
            showDebugZones = prefs.getBoolean("showDebugZones", false),
            autoDelayMs = prefs.getLong("autoDelayMs", 950L),
            verticalOffsetRatio = prefs.getFloat("verticalOffsetRatio", 0f),
            playThreshold = prefs.getFloat("playThreshold", 0.25f).coerceIn(0.10f, 0.40f),
            useNeuralPolicy = prefs.getBoolean("useNeuralPolicy", true),
        )
    }

    private fun saveSettings(cfg: AppSettings) {
        prefs.edit()
            .putString("deck", cfg.deck.joinToString(","))
            .putBoolean("advisorOnly", cfg.advisorOnly)
            .putBoolean("showOverlay", cfg.showOverlay)
            .putBoolean("showUnitBoxes", cfg.showUnitBoxes)
            .putBoolean("showDebugZones", cfg.showDebugZones)
            .putLong("autoDelayMs", cfg.autoDelayMs)
            .putFloat("verticalOffsetRatio", cfg.verticalOffsetRatio)
            .putFloat("playThreshold", cfg.playThreshold)
            .putBoolean("useNeuralPolicy", cfg.useNeuralPolicy)
            .apply()
    }

    fun updateSettings(transform: (AppSettings) -> AppSettings) {
        val prev = _settings.value
        val next = transform(prev)
        _settings.value = next
        saveSettings(next)
        if (prev.deck != next.deck) {
            onDeckChanged?.invoke(next.deck)
        }
    }

    fun toggleAdvisorMode() {
        updateSettings { it.copy(advisorOnly = !it.advisorOnly) }
    }

    fun toggleDebugZones() {
        updateSettings { it.copy(showDebugZones = !it.showDebugZones) }
    }

    fun toggleOverlayHidden() {
        _overlayHidden.value = !_overlayHidden.value
    }

    fun setOverlayRunning(running: Boolean) {
        _overlayRunning.value = running
        if (!running) _overlayHidden.value = false
    }

    fun setCaptureRunning(running: Boolean) {
        _captureRunning.value = running
        if (!running) {
            _snapshot.value = BattleSnapshot(
                statusText = "Остановлено",
                hintText = "Нажми «Запустить поверх Clash Royale»",
            )
        }
    }

    fun updateScreenSize(screenW: Int, screenH: Int) {
        _viewport.value = ViewportMapper.compute(screenW, screenH, _settings.value.verticalOffsetRatio)
    }

    fun publishStatus(statusText: String, hintText: String, errorText: String? = null) {
        _snapshot.value = _snapshot.value.copy(
            inBattle = false,
            recommended = null,
            statusText = statusText,
            hintText = hintText,
            errorText = errorText,
        )
    }

    fun publishSnapshot(snap: BattleSnapshot, vp: ViewportRect) {
        _viewport.value = vp
        _snapshot.value = snap

        val cfg = _settings.value
        val rec = snap.recommended
        if (!cfg.advisorOnly && snap.inBattle && rec != null) {
            val now = System.currentTimeMillis()
            if (now - lastAutoPlayMs >= cfg.autoDelayMs) {
                lastAutoPlayMs = now
                onAutoPlayRequested?.invoke(rec, vp)
            }
        }
    }

    companion object {
        val DECK_PRESETS: List<Pair<String, List<String>>> = listOf(
            "Valk Логбейт" to listOf("valkyrie", "ice_spirit", "princess", "skeleton_army", "cannon", "goblin_barrel", "dart_goblin", "wall_breakers"),
            "Splashyard Вальк" to listOf("valkyrie", "ice_wizard", "barbarian_barrel", "baby_dragon", "poison", "tornado", "graveyard", "cannon"),
            "Хог Вальк 2.8" to listOf("valkyrie", "ice_spirit", "hog_rider", "cannon", "fireball", "the_log", "musketeer", "skeletons"),
            "Старт" to ClashConstants.DEFAULT_DECK,
            "Хог 2.6" to listOf("hog_rider", "musketeer", "ice_spirit", "skeletons", "cannon", "fireball", "the_log", "ice_golem"),
            "Логбейт" to listOf("goblin_barrel", "princess", "goblin_gang", "knight", "inferno_tower", "rocket", "the_log", "ice_spirit"),
            "Пекка Спам" to listOf("pekka", "battle_ram", "bandit", "royal_ghost", "electro_wizard", "magic_archer", "poison", "zap"),
        )

        @Volatile
        private var instance: ClashCoordinator? = null

        fun getInstance(context: Context): ClashCoordinator {
            return instance ?: synchronized(this) {
                instance ?: ClashCoordinator(context).also { instance = it }
            }
        }
    }
}
