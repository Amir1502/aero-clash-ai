package com.aeroclash.ai.ai

import com.aeroclash.ai.model.CardInfo
import kotlin.math.sqrt

/**
 * Matches the 5 card embedder vectors (next + 4 hand slots) to the configured
 * 8-card deck with temporal memory bonus and colour-vs-grey readiness check.
 */
class CardMatcher(
    private val deckCards: List<CardInfo>,
    artNames: List<String>,
    flatVectors: FloatArray, // [artNames.size * 128]
) {
    companion object {
        const val EMBED_DIM = 128
        const val HAND_SLOTS = 5
        const val MEMORY_BONUS = 0.1f
        const val GREY_STD_THRESHOLD = 4.0f
        const val EMPTY_ART = "blank"
    }

    private val artVectors: Array<FloatArray>
    private val artOwners: IntArray
    private val deckSize = deckCards.size
    private val candidateCards: List<CardInfo?>
    private var lastMatch: List<CardInfo?>? = null

    init {
        val byName = HashMap<String, FloatArray>(artNames.size)
        for (i in artNames.indices) {
            val vec = FloatArray(EMBED_DIM)
            System.arraycopy(flatVectors, i * EMBED_DIM, vec, 0, EMBED_DIM)
            byName[artNames[i]] = vec
        }
        val vecs = ArrayList<FloatArray>()
        val owners = ArrayList<Int>()
        for (i in deckCards.indices) {
            val card = deckCards[i]
            val baseVec = byName[card.name]
            if (baseVec != null) {
                vecs.add(baseVec)
                owners.add(i)
            }
            val evVec = byName["${card.name}_ev1"]
            if (evVec != null) {
                vecs.add(evVec)
                owners.add(i)
            }
        }
        val blankVec = byName[EMPTY_ART] ?: FloatArray(EMBED_DIM)
        vecs.add(blankVec)
        artVectors = vecs.toTypedArray()
        artOwners = owners.toIntArray()
        candidateCards = buildList {
            addAll(deckCards)
            repeat(HAND_SLOTS) { add(null) }
        }
    }

    fun reset() {
        lastMatch = null
    }

    fun match(embeddings5x128: FloatArray, handRgbCrops: List<ByteArray>, cropW: Int, cropH: Int): Pair<List<CardInfo?>, Set<Int>> {
        val totalCands = candidateCards.size
        val costs = Array(HAND_SLOTS) { FloatArray(totalCands) { Float.POSITIVE_INFINITY } }

        for (pos in 0 until HAND_SLOTS) {
            val posOff = pos * EMBED_DIM
            val blankDot = dot(embeddings5x128, posOff, artVectors[artVectors.lastIndex])
            val blankCost = 1.0f - blankDot
            for (c in deckSize until totalCands) {
                costs[pos][c] = blankCost
            }
            for (a in artOwners.indices) {
                val owner = artOwners[a]
                val cost = 1.0f - dot(embeddings5x128, posOff, artVectors[a])
                if (cost < costs[pos][owner]) {
                    costs[pos][owner] = cost
                }
            }
        }

        val prev = lastMatch
        if (prev != null) {
            for (pos in 1 until HAND_SLOTS) {
                val keptA = prev[pos]
                val keptB = prev[0]
                for (j in candidateCards.indices) {
                    val cand = candidateCards[j]
                    if (cand != null && (cand == keptA || cand == keptB)) {
                        costs[pos][j] -= MEMORY_BONUS
                    }
                }
            }
        }

        val assigned = solveMinCostAssignment(costs)
        val matched = List(HAND_SLOTS) { pos -> candidateCards[assigned[pos]] }
        lastMatch = matched

        val ready = LinkedHashSet<Int>()
        for (i in 0 until 4) {
            val card = matched[i + 1]
            if (card != null && isColored(handRgbCrops[i + 1], cropW, cropH)) {
                ready.add(i)
            }
        }
        return matched to ready
    }

    private fun dot(a: FloatArray, offset: Int, b: FloatArray): Float {
        var s = 0f
        for (i in 0 until EMBED_DIM) s += a[offset + i] * b[i]
        return s
    }

    fun isColored(rgb: ByteArray, w: Int, h: Int): Boolean {
        val x0 = (0.2f * w).toInt()
        val x1 = (0.8f * w).toInt().coerceAtLeast(x0 + 1)
        val y0 = (0.1f * h).toInt()
        val y1 = (0.7f * h).toInt().coerceAtLeast(y0 + 1)
        var sumStd = 0f
        var count = 0
        for (y in y0 until y1) {
            for (x in x0 until x1) {
                val idx = (y * w + x) * 3
                val r = (rgb[idx].toInt() and 0xFF).toFloat()
                val g = (rgb[idx + 1].toInt() and 0xFF).toFloat()
                val b = (rgb[idx + 2].toInt() and 0xFF).toFloat()
                val mean = (r + g + b) / 3f
                val variance = ((r - mean) * (r - mean) + (g - mean) * (g - mean) + (b - mean) * (b - mean)) / 3f
                sumStd += sqrt(variance)
                count++
            }
        }
        return count > 0 && (sumStd / count) > GREY_STD_THRESHOLD
    }

    /**
     * Exact Hungarian (Jonker-Volgenant style) assignment for 5 rows x M cols.
     */
    private fun solveMinCostAssignment(cost: Array<FloatArray>): IntArray {
        val n = cost.size
        val m = cost[0].size
        val u = FloatArray(n + 1)
        val v = FloatArray(m + 1)
        val p = IntArray(m + 1)
        val way = IntArray(m + 1)

        for (i in 1..n) {
            p[0] = i
            var j0 = 0
            val minv = FloatArray(m + 1) { Float.POSITIVE_INFINITY }
            val used = BooleanArray(m + 1)
            do {
                used[j0] = true
                val i0 = p[j0]
                var delta = Float.POSITIVE_INFINITY
                var j1 = 0
                for (j in 1..m) {
                    if (!used[j]) {
                        val cur = cost[i0 - 1][j - 1] - u[i0] - v[j]
                        if (cur < minv[j]) {
                            minv[j] = cur
                            way[j] = j0
                        }
                        if (minv[j] < delta) {
                            delta = minv[j]
                            j1 = j
                        }
                    }
                }
                for (j in 0..m) {
                    if (used[j]) {
                        u[p[j]] += delta
                        v[j] -= delta
                    } else {
                        minv[j] -= delta
                    }
                }
                j0 = j1
            } while (p[j0] != 0)
            do {
                val j1 = way[j0]
                p[j0] = p[j1]
                j0 = j1
            } while (j0 != 0)
        }

        val result = IntArray(n)
        for (j in 1..m) {
            if (p[j] > 0) result[p[j] - 1] = j - 1
        }
        return result
    }
}
