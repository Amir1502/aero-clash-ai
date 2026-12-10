package com.aeroclash.ai.ai

import com.aeroclash.ai.model.ClashConstants

/**
 * Reads Clash Royale elixir bar fill from 368x652 RGB bytes, scanning rows
 * 605..648 so tall-screen aspect differences never miss the pink elixir bar.
 */
object ElixirBarParser {
    private const val MAX_ELIXIR = 10
    private const val FILL_START = 4
    private const val PIXELS_PER_ELIXIR = 24.3f
    private const val FILL_PROBE = 25
    private const val MAX_GAP = 4
    private const val SCAN_TOP_Y = 605
    private const val SCAN_BOTTOM_Y = 648
    private const val MIN_ROW_PINK_HITS = 16

    data class ElixirBarReading(
        val found: Boolean,
        val elixir: Int,
        val barRowY: Int,
        val pinkWidth: Int,
    )

    private fun isPinkPixel(r: Int, g: Int, b: Int): Boolean {
        val isPink = r > 140 && b > 150 && g < 150 && (r - g) > 50
        val isPale = r > 220 && b > 220 && g in 161..241
        return isPink || isPale
    }

    fun detect(rgb368x652: ByteArray): ElixirBarReading {
        val box = ClashConstants.ELIXIR_BOX
        val left = box[0]
        val right = box[2]
        val bw = right - left
        val stride = ClashConstants.SCREENSHOT_WIDTH * 3

        var bestY = -1
        var bestHits = 0
        for (y in SCAN_TOP_Y..SCAN_BOTTOM_Y.coerceAtMost(ClashConstants.SCREENSHOT_HEIGHT - 1)) {
            var rowHits = 0
            val rowOff = y * stride
            for (x in left until right) {
                val idx = rowOff + x * 3
                val r = rgb368x652[idx].toInt() and 0xFF
                val g = rgb368x652[idx + 1].toInt() and 0xFF
                val b = rgb368x652[idx + 2].toInt() and 0xFF
                if (isPinkPixel(r, g, b)) rowHits++
            }
            if (rowHits > bestHits) {
                bestHits = rowHits
                bestY = y
            }
        }
        if (bestY < 0 || bestHits < MIN_ROW_PINK_HITS) {
            return ElixirBarReading(found = false, elixir = 0, barRowY = -1, pinkWidth = 0)
        }

        val y0 = (bestY - 4).coerceAtLeast(0)
        val y1 = (bestY + 4).coerceAtMost(ClashConstants.SCREENSHOT_HEIGHT - 1)
        val bh = (y1 - y0 + 1).coerceAtLeast(1)
        val pink = BooleanArray(bw)
        for (x in 0 until bw) {
            var hits = 0
            for (y in y0..y1) {
                val idx = y * stride + (left + x) * 3
                val r = rgb368x652[idx].toInt() and 0xFF
                val g = rgb368x652[idx + 1].toInt() and 0xFF
                val b = rgb368x652[idx + 2].toInt() and 0xFF
                if (isPinkPixel(r, g, b)) hits++
            }
            pink[x] = hits.toFloat() / bh > 0.45f
        }

        var startIdx = -1
        val limit = (FILL_PROBE + MAX_GAP + 1).coerceAtMost(pink.size)
        for (i in FILL_PROBE until limit) {
            if (pink[i]) {
                startIdx = i
                break
            }
        }
        if (startIdx < 0) {
            return ElixirBarReading(found = true, elixir = 0, barRowY = bestY, pinkWidth = bestHits)
        }
        var end = startIdx
        for (x in startIdx + 1 until pink.size) {
            if (x - end > MAX_GAP) break
            if (pink[x]) end = x
        }
        val raw = ((end + 1 - FILL_START) / PIXELS_PER_ELIXIR + 0.1f).toInt()
        return ElixirBarReading(
            found = true,
            elixir = raw.coerceIn(0, MAX_ELIXIR),
            barRowY = bestY,
            pinkWidth = (end - FILL_START).coerceAtLeast(bestHits),
        )
    }

    fun barShows(rgb368x652: ByteArray): Boolean = detect(rgb368x652).found

    fun elixirFromBar(rgb368x652: ByteArray): Int = detect(rgb368x652).elixir
}
