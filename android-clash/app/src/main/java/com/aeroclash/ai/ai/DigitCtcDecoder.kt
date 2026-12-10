package com.aeroclash.ai.ai

object DigitCtcDecoder {
    const val ELIXIR_CHARS = "0123456789"
    const val TIMER_CHARS = "0123456789:+"
    const val MIN_CONFIDENCE = 0.8f
    const val BATTLE_TIMER_CONFIDENCE = 0.95f

    private val TIMER_REGEX = Regex("""(\+?)(\d):([0-5]\d)""")

    data class CtcResult(val text: String, val confidence: Float)
    data class ParsedTimer(val timeLeftSec: Int, val overtime: Boolean)

    fun decode(probs: FloatArray, numCols: Int, numClasses: Int, chars: String): CtcResult {
        val sb = StringBuilder()
        var prev = 0
        var conf = 1.0f
        var run = 0.0f

        for (col in 0 until numCols) {
            val offset = col * numClasses
            var bestClass = 0
            var bestProb = probs[offset]
            for (c in 1 until numClasses) {
                val p = probs[offset + c]
                if (p > bestProb) {
                    bestProb = p
                    bestClass = c
                }
            }
            if (bestClass != prev) {
                if (prev != 0 && run < conf) {
                    conf = run
                }
                run = 0.0f
                if (bestClass != 0 && bestClass - 1 < chars.length) {
                    sb.append(chars[bestClass - 1])
                }
            }
            if (bestClass != 0 && bestProb > run) {
                run = bestProb
            }
            prev = bestClass
        }
        if (prev != 0 && run < conf) {
            conf = run
        }
        return CtcResult(sb.toString(), conf)
    }

    fun decodeNumber(probs: FloatArray, numCols: Int, numClasses: Int): Int? {
        val res = decode(probs, numCols, numClasses, ELIXIR_CHARS)
        if (res.text.isEmpty() || res.confidence < MIN_CONFIDENCE) return null
        return res.text.toIntOrNull()
    }

    fun parseTimer(text: String?): ParsedTimer? {
        if (text.isNullOrEmpty()) return null
        val match = TIMER_REGEX.matchEntire(text) ?: return null
        val overtime = match.groupValues[1].isNotEmpty()
        val minutes = match.groupValues[2].toIntOrNull() ?: return null
        val seconds = match.groupValues[3].toIntOrNull() ?: return null
        return ParsedTimer(timeLeftSec = minutes * 60 + seconds, overtime = overtime)
    }
}
