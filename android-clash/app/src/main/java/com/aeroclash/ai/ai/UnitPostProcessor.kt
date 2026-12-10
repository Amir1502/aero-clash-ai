package com.aeroclash.ai.ai

import com.aeroclash.ai.model.CardInfo
import com.aeroclash.ai.model.DetectedUnit
import com.aeroclash.ai.model.UnitMeta
import kotlin.math.floor
import kotlin.math.hypot

/**
 * Decodes units_tiles.onnx outputs ([1, 220, 64, 36] tile_probs and
 * [1, 2, 64, 36] foot_offsets) into merged ally/enemy unit detections.
 * Exact port of unit_detector.py foot-offset decoding & river/tower masking.
 */
class UnitPostProcessor(
    private val detectorUnits: List<UnitMeta>,
    private val deckCards: List<CardInfo>,
    private val allCards: List<CardInfo>,
) {
    companion object {
        const val ROWS = 32
        const val COLS = 18
        const val OFFSET_CONF = 0.4f
        const val MERGE_RADIUS = 0.6f
        private val RIVER_ROWS = intArrayOf(15, 16)
        private val BRIDGE_COLS = setOf(2, 3, 4, 13, 14, 15)
        private val TOWER_BOXES = listOf(
            intArrayOf(2, 24, 4, 26),
            intArrayOf(13, 24, 15, 26),
            intArrayOf(2, 5, 4, 7),
            intArrayOf(13, 5, 15, 7),
            intArrayOf(7, 27, 10, 30),
            intArrayOf(7, 1, 10, 4),
        )
    }

    private val deckUnitIndices: IntArray
    private val blockedGrid: BooleanArray // [numChannels * ROWS * COLS]
    private val footGroups: IntArray    // [numChannels]
    private val singleCardByUnit: Map<String, CardInfo>
    private val enemySeenFrames = HashMap<String, Int>()
    private val confirmedOpponentCards = ArrayList<String>()

    init {
        val deckUnitNames = deckCards.flatMap { it.units }.toSet()
        deckUnitIndices = detectorUnits.indices.filter { detectorUnits[it].name in deckUnitNames }.toIntArray()

        val nUnits = detectorUnits.size
        val nChannels = nUnits * 2
        blockedGrid = BooleanArray(nChannels * ROWS * COLS)
        footGroups = IntArray(nChannels)

        for (i in 0 until nUnits) {
            val u = detectorUnits[i]
            val towerBlock = u.blockedByTowers
            val riverBlock = towerBlock && !u.jumpsRiver
            for (side in 0..1) {
                val ch = 2 * i + side
                footGroups[ch] = when {
                    towerBlock -> side
                    u.flying -> 2 + side
                    else -> 4 + ch
                }
                if (towerBlock) {
                    for ((x0, y0, x1, y1) in TOWER_BOXES) {
                        for (ty in y0..y1) {
                            val row = ROWS - 1 - ty
                            for (tx in x0..x1) {
                                blockedGrid[(ch * ROWS + row) * COLS + tx] = true
                            }
                        }
                    }
                }
                if (riverBlock) {
                    for (ty in RIVER_ROWS) {
                        val row = ROWS - 1 - ty
                        for (tx in 0 until COLS) {
                            if (tx !in BRIDGE_COLS) {
                                blockedGrid[(ch * ROWS + row) * COLS + tx] = true
                            }
                        }
                    }
                }
            }
        }

        val unitToCards = HashMap<String, MutableList<CardInfo>>()
        for (c in allCards) {
            for (u in c.units) {
                unitToCards.getOrPut(u) { ArrayList() }.add(c)
            }
        }
        val uniqueMap = HashMap<String, CardInfo>()
        for ((u, list) in unitToCards) {
            if (list.size == 1) uniqueMap[u] = list[0]
        }
        singleCardByUnit = uniqueMap
    }

    fun resetBattle() {
        enemySeenFrames.clear()
        confirmedOpponentCards.clear()
    }

    fun opponentCards(): List<String> = confirmedOpponentCards.toList()

    private data class Candidate(
        val channel: Int,
        val group: Int,
        val score: Float,
        val tileRow: Int,
        val tileCol: Int,
        val footRow: Float,
        val footCol: Float,
    )

    fun decode(
        tileProbs: FloatArray,   // [nChannels * gridRows * gridCols]
        footOffsets: FloatArray, // [2 * gridRows * gridCols]
        gridRows: Int,
        gridCols: Int,
    ): Pair<List<DetectedUnit>, List<DetectedUnit>> {
        val sub = gridRows / ROWS
        val cellCount = gridRows * gridCols
        val nChannels = (tileProbs.size / cellCount).coerceAtMost(detectorUnits.size * 2)
        val nUnits = nChannels / 2

        val candidates = ArrayList<Candidate>()

        for (r in 0 until gridRows) {
            val baseTileRow = (r / sub).coerceIn(0, ROWS - 1)
            for (c in 0 until gridCols) {
                val cellIdx = r * gridCols + c
                val offRow = footOffsets[cellIdx]
                val offCol = footOffsets[cellCount + cellIdx]
                val footRow = (r + offRow) / sub
                val footCol = (c + offCol) / sub
                val tileRow = floor(footRow).toInt().coerceIn(0, ROWS - 1)
                val tileCol = floor(footCol).toInt().coerceIn(0, COLS - 1)

                // Ally side: pick best channel constrained to deck units if available
                var bestAllyCh = -1
                var bestAllyScore = OFFSET_CONF
                if (deckUnitIndices.isNotEmpty()) {
                    for (ui in deckUnitIndices) {
                        val ch = 2 * ui
                        if (ch >= nChannels) continue
                        val s = tileProbs[ch * cellCount + cellIdx]
                        if (s >= bestAllyScore && !isBlocked(ch, baseTileRow, c / sub) && !isBlocked(ch, tileRow, tileCol)) {
                            bestAllyScore = s
                            bestAllyCh = ch
                        }
                    }
                } else {
                    for (ui in 0 until nUnits) {
                        val ch = 2 * ui
                        val s = tileProbs[ch * cellCount + cellIdx]
                        if (s >= bestAllyScore && !isBlocked(ch, baseTileRow, c / sub) && !isBlocked(ch, tileRow, tileCol)) {
                            bestAllyScore = s
                            bestAllyCh = ch
                        }
                    }
                }
                if (bestAllyCh >= 0) {
                    candidates.add(Candidate(bestAllyCh, footGroups[bestAllyCh], bestAllyScore, tileRow, tileCol, footRow, footCol))
                }

                // Enemy side: pick strongest non-blocked enemy unit channel
                var bestEnemyCh = -1
                var bestEnemyScore = OFFSET_CONF
                for (ui in 0 until nUnits) {
                    val ch = 2 * ui + 1
                    val s = tileProbs[ch * cellCount + cellIdx]
                    if (s >= bestEnemyScore && !isBlocked(ch, baseTileRow, c / sub) && !isBlocked(ch, tileRow, tileCol)) {
                        bestEnemyScore = s
                        bestEnemyCh = ch
                    }
                }
                if (bestEnemyCh >= 0) {
                    candidates.add(Candidate(bestEnemyCh, footGroups[bestEnemyCh], bestEnemyScore, tileRow, tileCol, footRow, footCol))
                }
            }
        }

        // Sort by group then descending score for NMS merge
        candidates.sortWith(compareBy<Candidate> { it.group }.thenByDescending { it.score })

        val allies = ArrayList<DetectedUnit>()
        val enemies = ArrayList<DetectedUnit>()
        var curGroup = -1
        val keptFeet = ArrayList<Pair<Float, Float>>()

        for (cand in candidates) {
            if (cand.group != curGroup) {
                curGroup = cand.group
                keptFeet.clear()
            }
            var merged = false
            for ((kr, kc) in keptFeet) {
                if (hypot((cand.footRow - kr).toDouble(), (cand.footCol - kc).toDouble()) < MERGE_RADIUS) {
                    merged = true
                    break
                }
            }
            if (merged) continue
            keptFeet.add(cand.footRow to cand.footCol)

            val meta = detectorUnits[cand.channel / 2]
            val isAlly = (cand.channel % 2) == 0
            val det = DetectedUnit(
                name = meta.name,
                ally = isAlly,
                tileX = cand.tileCol,
                tileY = ROWS - 1 - cand.tileRow,
                conf = cand.score,
                flying = meta.flying,
            )
            if (isAlly) allies.add(det) else enemies.add(det)
        }

        // Update confirmed opponent card tracker
        val seenThisFrame = HashSet<String>()
        for (e in enemies) {
            if (seenThisFrame.add(e.name)) {
                val n = (enemySeenFrames[e.name] ?: 0) + 1
                enemySeenFrames[e.name] = n
                if (n == 4) {
                    val card = singleCardByUnit[e.name]
                    if (card != null && card.name !in confirmedOpponentCards && confirmedOpponentCards.size < 8) {
                        confirmedOpponentCards.add(card.name)
                    }
                }
            }
        }

        return allies to enemies
    }

    private fun isBlocked(channel: Int, tileRow: Int, tileCol: Int): Boolean {
        val r = tileRow.coerceIn(0, ROWS - 1)
        val c = tileCol.coerceIn(0, COLS - 1)
        return blockedGrid[(channel * ROWS + r) * COLS + c]
    }
}
