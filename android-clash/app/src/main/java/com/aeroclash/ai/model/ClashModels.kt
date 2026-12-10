package com.aeroclash.ai.model

import org.json.JSONObject
import kotlin.math.roundToInt

object ClashConstants {
    const val SCREENSHOT_WIDTH = 368
    const val SCREENSHOT_HEIGHT = 652
    const val DISPLAY_WIDTH = 720f
    const val DISPLAY_HEIGHT = 1280f

    const val TILE_HEIGHT = 26.23f
    const val TILE_WIDTH = 32.56f
    const val TILE_INIT_X = 65.5f
    const val TILE_INIT_Y = 284.9f
    const val N_HEIGHT_TILES = 15
    const val N_WIDE_TILES = 18

    // [left, top, right, bottom] in 368x652 coordinates
    val NEXT_CARD_BOX = intArrayOf(27, 610, 55, 645)
    val CARD_BOXES: Array<IntArray> = arrayOf(
        NEXT_CARD_BOX,
        intArrayOf(87, 546, 148, 622),
        intArrayOf(153, 546, 214, 622),
        intArrayOf(219, 546, 280, 622),
        intArrayOf(285, 546, 346, 622),
    )

    val ELIXIR_BOX = intArrayOf(100, 630, 360, 641)
    val ELIXIR_NUMBER_BOX = intArrayOf(100, 618, 132, 646)
    val TIMER_BOX = intArrayOf(304, 31, 368, 68)
    val UNIT_VIEW_BOX = intArrayOf(8, 33, 360, 513)

    val DEFAULT_DECK = listOf(
        "archers",
        "goblin_barrel",
        "baby_dragon",
        "cannon",
        "knight",
        "minipekka",
        "musketeer",
        "witch",
    )
}

data class CardInfo(
    val name: String,
    val cost: Int,
    val type: String, // troop, building, spell
    val targetAnywhere: Boolean,
    val flying: Boolean,
    val attacksAir: Boolean,
    val buildingsOnly: Boolean,
    val units: List<String>,
) {
    val displayName: String
        get() = name.split('_').joinToString(" ") { w ->
            w.replaceFirstChar { if (it.isLowerCase()) it.titlecase() else it.toString() }
        }

    val displayNameRu: String
        get() = CardNamesRu.of(name)
}

data class UnitMeta(
    val name: String,
    val flying: Boolean,
    val building: Boolean,
    val blockedByTowers: Boolean,
    val jumpsRiver: Boolean,
    val canLandOnTowers: Boolean,
)

data class CardsMetaCatalog(
    val cardsByName: Map<String, CardInfo>,
    val allCards: List<CardInfo>,
    val detectorUnits: List<UnitMeta>,
) {
    companion object {
        fun fromJson(jsonText: String): CardsMetaCatalog {
            val root = JSONObject(jsonText)
            val cardsArr = root.getJSONArray("cards")
            val cards = ArrayList<CardInfo>(cardsArr.length())
            val byName = HashMap<String, CardInfo>(cardsArr.length())
            for (i in 0 until cardsArr.length()) {
                val o = cardsArr.getJSONObject(i)
                val uArr = o.getJSONArray("units")
                val units = ArrayList<String>(uArr.length())
                for (j in 0 until uArr.length()) {
                    units.add(uArr.getString(j))
                }
                val c = CardInfo(
                    name = o.getString("name"),
                    cost = o.getInt("cost"),
                    type = o.getString("type"),
                    targetAnywhere = o.getBoolean("target_anywhere"),
                    flying = o.getBoolean("flying"),
                    attacksAir = o.getBoolean("attacks_air"),
                    buildingsOnly = o.getBoolean("buildings_only"),
                    units = units,
                )
                cards.add(c)
                byName[c.name] = c
            }

            val detArr = root.getJSONArray("detector_units")
            val detUnits = ArrayList<UnitMeta>(detArr.length())
            for (i in 0 until detArr.length()) {
                val o = detArr.getJSONObject(i)
                detUnits.add(
                    UnitMeta(
                        name = o.getString("name"),
                        flying = o.getBoolean("flying"),
                        building = o.getBoolean("building"),
                        blockedByTowers = o.getBoolean("blocked_by_towers"),
                        jumpsRiver = o.getBoolean("jumps_river"),
                        canLandOnTowers = o.getBoolean("can_land_on_towers"),
                    )
                )
            }
            return CardsMetaCatalog(byName, cards, detUnits)
        }
    }
}

data class DetectedUnit(
    val name: String,
    val ally: Boolean,
    val tileX: Int,
    val tileY: Int,
    val conf: Float,
    val flying: Boolean,
)

data class RecommendedPlay(
    val handIndex: Int,
    val card: CardInfo,
    val tileX: Int,
    val tileY: Int,
    val score: Double,
    val reason: String,
)

data class BattleSnapshot(
    val inBattle: Boolean = false,
    val elixir: Int = 0,
    val timeLeftSec: Int = 180,
    val overtime: Boolean = false,
    val hand: List<CardInfo?> = emptyList(),
    val readyIndices: Set<Int> = emptySet(),
    val allies: List<DetectedUnit> = emptyList(),
    val enemies: List<DetectedUnit> = emptyList(),
    val opponentSeenCards: List<String> = emptyList(),
    val recommended: RecommendedPlay? = null,
    val statusText: String = "Ожидание запуска",
    val hintText: String = "Открой бой в Clash Royale",
    val errorText: String? = null,
    val elixirBarDetected: Boolean = false,
    val inferenceMs: Long = 0L,
)

data class AppSettings(
    val deck: List<String> = ClashConstants.DEFAULT_DECK,
    val advisorOnly: Boolean = true,
    val showOverlay: Boolean = true,
    val showUnitBoxes: Boolean = true,
    val showDebugZones: Boolean = false,
    val autoDelayMs: Long = 950L,
    val verticalOffsetRatio: Float = 0f, // -0.08..+0.08 of screen height
    val playThreshold: Float = 0.25f,    // 0.10..0.40 wait gate threshold
    val useNeuralPolicy: Boolean = true, // true = RoyaleFish 12.7M, false = heuristic
)

data class ViewportRect(
    val left: Int,
    val top: Int,
    val width: Int,
    val height: Int,
) {
    fun screenshotBoxToScreen(box: IntArray): FloatArray {
        val sx = width.toFloat() / ClashConstants.SCREENSHOT_WIDTH
        val sy = height.toFloat() / ClashConstants.SCREENSHOT_HEIGHT
        return floatArrayOf(
            left + box[0] * sx,
            top + box[1] * sy,
            left + box[2] * sx,
            top + box[3] * sy,
        )
    }

    fun handCardCenterScreen(handIndex: Int): Pair<Float, Float> {
        val box = ClashConstants.CARD_BOXES[handIndex + 1]
        val rect = screenshotBoxToScreen(box)
        return ((rect[0] + rect[2]) / 2f) to ((rect[1] + rect[3]) / 2f)
    }

    fun tileRectScreen(tileX: Int, tileY: Int): FloatArray {
        val sx = width.toFloat() / ClashConstants.DISPLAY_WIDTH
        val sy = height.toFloat() / ClashConstants.DISPLAY_HEIGHT
        val tileLeft = (ClashConstants.TILE_INIT_X + tileX * ClashConstants.TILE_WIDTH) * sx
        val tileBottom = (ClashConstants.DISPLAY_HEIGHT - ClashConstants.TILE_INIT_Y - tileY * ClashConstants.TILE_HEIGHT) * sy
        val tileTop = tileBottom - ClashConstants.TILE_HEIGHT * sy
        val tileRight = tileLeft + ClashConstants.TILE_WIDTH * sx
        return floatArrayOf(left + tileLeft, top + tileTop, left + tileRight, top + tileBottom)
    }

    fun tileCenterScreen(tileX: Int, tileY: Int): Pair<Float, Float> {
        val r = tileRectScreen(tileX, tileY)
        return ((r[0] + r[2]) / 2f) to ((r[1] + r[3]) / 2f)
    }
}

object ViewportMapper {
    private const val TARGET_ASPECT = 368f / 652f

    fun compute(
        screenW: Int,
        screenH: Int,
        verticalOffsetRatio: Float = 0f,
        topTrimPx: Int = 0,
        bottomTrimPx: Int = 0,
    ): ViewportRect {
        if (screenW <= 0 || screenH <= 0) return ViewportRect(0, 0, 368, 652)
        if (screenW <= screenH) {
            // Portrait phone: Clash Royale renders full-screen from top timer to bottom cards.
            // Trimming pure-black letterbox/cutout bars preserves all HUD elements on 20:9 screens.
            val safeTop = topTrimPx.coerceIn(0, (screenH / 4).coerceAtLeast(0))
            val safeBottom = bottomTrimPx.coerceIn(0, (screenH / 4).coerceAtLeast(0))
            val availH = (screenH - safeTop - safeBottom).coerceAtLeast(1)
            val shift = (screenH * verticalOffsetRatio).roundToInt()
            val maxTop = (screenH - availH).coerceAtLeast(0)
            val top = (safeTop + shift).coerceIn(0, maxTop)
            return ViewportRect(0, top, screenW, availH)
        }
        // Landscape / tablet: center 9:16 playfield horizontally.
        val vw = (screenH * TARGET_ASPECT).roundToInt().coerceAtLeast(1).coerceAtMost(screenW)
        return ViewportRect((screenW - vw) / 2, 0, vw, screenH)
    }
}
