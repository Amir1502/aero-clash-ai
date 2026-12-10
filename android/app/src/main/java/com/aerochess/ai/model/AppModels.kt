package com.aerochess.ai.model

enum class SubscriptionTier(val wireName: String, val displayName: String) {
    FREE("free", "Free"),
    PRO("pro", "Pro"),
    VIP("vip", "VIP");

    companion object {
        fun fromWire(value: String?): SubscriptionTier = when (value?.lowercase()) {
            "vip" -> VIP
            "pro" -> PRO
            else -> FREE
        }
    }
}

data class TierCapabilities(
    val tier: SubscriptionTier,
    val isPaid: Boolean,
    val isVip: Boolean,
    val maxDepth: Int,
    val maxMultiPv: Int,
    val maxArrows: Int,
    val allowedArrowStyles: Set<ArrowStyle>,
    val autoScanOverlay: Boolean,
    val liveAutoPlay: Boolean,
    val threatArrow: Boolean,
    val evalBar: Boolean,
    val openingBook: Boolean,
    val moveCoach: Boolean,
    val moveBadges: Boolean,
    val shakeToHide: Boolean,
    val hapticCues: Boolean,
    val flagSecureShield: Boolean,
    val syzygyTablebase: Boolean,
    val invisibleVibrationMode: Boolean,
    val pgnExport: Boolean,
    val tiktokMode: Boolean,
    val gameReviewMaxPlies: Int,
    val maxDevicesHint: Int
)

data class LicenseState(
    val key: String = "",
    val tier: SubscriptionTier = SubscriptionTier.FREE,
    val active: Boolean = false,
    val revoked: Boolean = false,
    val expiresAtSec: Long = 0L,
    val verifiedAtMs: Long = 0L,
    val maxDevices: Int = 1,
    val source: String = "free",
    val statusText: String = "Free тариф"
)

enum class ArrowStyle(val wireName: String, val labelRu: String) {
    CLASSIC("classic", "Классика"),
    NEON("neon", "Неон"),
    CURVED("curved", "Конь / Дуга"),
    MINIMAL("minimal", "Минимал");

    companion object {
        fun fromWire(value: String?): ArrowStyle =
            entries.firstOrNull { it.wireName == value } ?: CLASSIC
    }
}

enum class TouchStyle(val wireName: String, val labelRu: String) {
    BEZIER_SWIPE("bezier", "Свайп Bezier"),
    DOUBLE_TAP("double_tap", "Два нажатия");

    companion object {
        fun fromWire(value: String?): TouchStyle =
            entries.firstOrNull { it.wireName == value } ?: BEZIER_SWIPE
    }
}

enum class HumanEloProfile(val wireName: String, val labelRu: String) {
    ELO_200("200", "200 (Новичок)"),
    ELO_400("400", "400 (Начинающий)"),
    ELO_600("600", "600 (Любитель)"),
    ELO_800("800", "800 (Клубный старт)"),
    ELO_1200("1200", "1200"),
    ELO_1500("1500", "1500"),
    ELO_1800("1800", "1800"),
    ELO_2100("2100", "2100"),
    ELO_2400("2400", "2400 (Мастер)"),
    MAX("max", "Максимум (Движок)");

    companion object {
        fun fromWire(value: String?): HumanEloProfile =
            entries.firstOrNull { it.wireName == value } ?: ELO_1800
    }
}

enum class MoveBadge(
    val symbol: String,
    val labelRu: String,
    val colorHex: Int
) {
    BRILLIANT("!!", "Блестящий", 0xFF1BB7A6.toInt()),
    GREAT("!", "Отличный", 0xFF5B8DEF.toInt()),
    BEST("★", "Лучший", 0xFF22C55E.toInt()),
    GOOD("✓", "Хороший", 0xFF8E939E.toInt()),
    INACCURACY("?!", "Неточность", 0xFFF59E0B.toInt()),
    MISTAKE("?", "Ошибка", 0xFFF97316.toInt()),
    BLUNDER("??", "Зевок", 0xFFEF4444.toInt()),
    BOOK("📖", "Теория", 0xFFD9A441.toInt()),
    TABLEBASE("TB", "Эндшпиль TB", 0xFF38BDF8.toInt())
}

data class EngineLine(
    val multiPv: Int,
    val depth: Int,
    val scoreType: String, // "cp" or "mate"
    val scoreValue: Int,
    val wdl: Triple<Int, Int, Int>? = null,
    val pv: List<String> = emptyList(),
    val san: String = ""
) {
    val bestUci: String get() = pv.firstOrNull().orEmpty()
}

data class SyzygyResult(
    val category: String,
    val bestMoveUci: String,
    val dtm: Int?,
    val dtz: Int?
)

data class AnalysisSnapshot(
    val fen: String = "",
    val depth: Int = 0,
    val bestMoveUci: String = "",
    val bestMoveSan: String = "",
    val threatMoveUci: String = "",
    val lines: List<EngineLine> = emptyList(),
    val evalDisplay: String = "0.0",
    val whiteWinPct: Double = 50.0,
    val openingEco: String = "",
    val openingNameRu: String = "",
    val coachTag: String = "",
    val coachTextRu: String = "",
    val badge: MoveBadge? = null,
    val syzygy: SyzygyResult? = null,
    val isComputing: Boolean = false,
    val timestampMs: Long = 0L
)

data class BoardBounds(
    val left: Float = 40f,
    val top: Float = 360f,
    val right: Float = 1000f,
    val bottom: Float = 1320f,
    val flipped: Boolean = false
) {
    val width: Float get() = (right - left).coerceAtLeast(120f)
    val height: Float get() = (bottom - top).coerceAtLeast(120f)

    fun squareCenter(square: String): Pair<Float, Float>? {
        if (square.length < 2) return null
        val file = square[0] - 'a'
        val rank = square[1] - '1'
        if (file !in 0..7 || rank !in 0..7) return null
        val col = if (flipped) 7 - file else file
        val row = if (flipped) rank else 7 - rank
        val sqW = width / 8f
        val sqH = height / 8f
        return Pair(left + (col + 0.5f) * sqW, top + (row + 0.5f) * sqH)
    }
}

data class GameMoveRecord(
    val ply: Int,
    val fenBefore: String,
    val uci: String,
    val san: String,
    val winBefore: Double,
    val winAfter: Double,
    val accuracy: Double,
    val badge: MoveBadge,
    val evalLabel: String
)

data class AppSettings(
    val depth: Int = 18,
    val multiPv: Int = 3,
    val arrowStyle: ArrowStyle = ArrowStyle.NEON,
    val showThreatArrow: Boolean = true,
    val showEvalBar: Boolean = true,
    val showBadges: Boolean = true,
    val openingBook: Boolean = true,
    val moveCoach: Boolean = true,
    val syzygyEnabled: Boolean = true,
    val tiktokMode: Boolean = false,
    val shakeToHide: Boolean = true,
    val hapticCues: Boolean = true,
    val flagSecure: Boolean = false,
    val invisibleVibrationMode: Boolean = false,
    val autoScanOverlay: Boolean = true,
    val autoplayEnabled: Boolean = false,
    val autoplayInstant: Boolean = false,
    val humanProfile: HumanEloProfile = HumanEloProfile.ELO_1800,
    val minDelayMs: Int = 450,
    val maxDelayMs: Int = 1700,
    val bulletReflex: Boolean = true,
    val blunderGuard: Boolean = true,
    val touchStyle: TouchStyle = TouchStyle.BEZIER_SWIPE,
    val targetSiteUrl: String = "https://lichess.org"
)

data class EngineRuntimeStatus(
    val ready: Boolean = false,
    val state: String = "IDLE",
    val backend: String = "Stockfish 19 WASM",
    val lastError: String? = null
)
