package com.aerochess.ai.chess

import com.aerochess.ai.model.AppSettings
import com.aerochess.ai.model.EngineLine
import com.aerochess.ai.model.GameMoveRecord
import com.aerochess.ai.model.HumanEloProfile
import com.aerochess.ai.model.MoveBadge
import com.aerochess.ai.model.SyzygyResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import kotlin.random.Random

data class OpeningEntry(
    val eco: String,
    val nameRu: String,
    val nextMoves: List<String> = emptyList()
)

data class MoveExplanation(
    val shortTag: String,
    val textRu: String
)

data class HumanSelectionResult(
    val selectedIndex: Int,
    val expectedDropWinPct: Double,
    val reason: String
)

data class EloProfileSpec(
    val softmaxTempWinPct: Double,
    val maxDropWinPct: Double,
    val inaccuracyChance: Double,
    val baseThinkMs: Int,
    val thinkSpread: Double
)

object ChessIntelligence {

    private val ELO_SPECS: Map<HumanEloProfile, EloProfileSpec> = mapOf(
        HumanEloProfile.ELO_200 to EloProfileSpec(18.0, 45.0, 0.65, 1600, 0.68),
        HumanEloProfile.ELO_400 to EloProfileSpec(13.0, 34.0, 0.52, 1500, 0.65),
        HumanEloProfile.ELO_600 to EloProfileSpec(9.5, 25.0, 0.42, 1400, 0.62),
        HumanEloProfile.ELO_800 to EloProfileSpec(6.8, 18.0, 0.32, 1320, 0.58),
        HumanEloProfile.ELO_1200 to EloProfileSpec(4.5, 12.0, 0.24, 1250, 0.55),
        HumanEloProfile.ELO_1500 to EloProfileSpec(3.1, 8.5, 0.16, 1150, 0.50),
        HumanEloProfile.ELO_1800 to EloProfileSpec(2.0, 5.5, 0.10, 1050, 0.45),
        HumanEloProfile.ELO_2100 to EloProfileSpec(1.2, 3.2, 0.05, 950, 0.42),
        HumanEloProfile.ELO_2400 to EloProfileSpec(0.65, 1.6, 0.02, 850, 0.38),
        HumanEloProfile.MAX to EloProfileSpec(0.0, 0.0, 0.0, 550, 0.25)
    )

    private data class RawOpening(val moves: List<String>, val eco: String, val nameRu: String)

    private val RAW_OPENINGS = listOf(
        RawOpening(listOf("e2e4"), "B00", "Дебют королевской пешки"),
        RawOpening(listOf("e2e4", "e7e5"), "C20", "Открытый дебют"),
        RawOpening(listOf("e2e4", "e7e5", "g1f3", "b8c6", "f1b5"), "C60", "Испанская партия"),
        RawOpening(listOf("e2e4", "e7e5", "g1f3", "b8c6", "f1c4"), "C50", "Итальянская партия"),
        RawOpening(listOf("e2e4", "e7e5", "g1f3", "b8c6", "d2d4"), "C44", "Шотландская партия"),
        RawOpening(listOf("e2e4", "e7e5", "g1f3", "g8f6"), "C42", "Русская партия"),
        RawOpening(listOf("e2e4", "c7c5"), "B20", "Сицилианская защита"),
        RawOpening(listOf("e2e4", "c7c5", "g1f3", "d7d6", "d2d4", "c5d4", "f3d4", "g8f6", "b1c3", "a7a6"), "B90", "Сицилианская: Найдорф"),
        RawOpening(listOf("e2e4", "c7c5", "g1f3", "b8c6", "d2d4", "c5d4", "f3d4", "g7g6"), "B35", "Сицилианская: Дракон"),
        RawOpening(listOf("e2e4", "e7e6"), "C00", "Французская защита"),
        RawOpening(listOf("e2e4", "c7c6"), "B10", "Защита Каро-Канн"),
        RawOpening(listOf("e2e4", "d7d5"), "B01", "Скандинавская защита"),
        RawOpening(listOf("e2e4", "d7d6"), "B07", "Защита Пирца-Уфимцева"),
        RawOpening(listOf("d2d4"), "A40", "Дебют ферзевой пешки"),
        RawOpening(listOf("d2d4", "d7d5", "c2c4"), "D06", "Ферзевый гамбит"),
        RawOpening(listOf("d2d4", "d7d5", "c2c4", "e7e6"), "D30", "Отказанный ферзевый гамбит"),
        RawOpening(listOf("d2d4", "d7d5", "c2c4", "c7c6"), "D10", "Славянская защита"),
        RawOpening(listOf("d2d4", "d7d5", "c1f4"), "D02", "Лондонская система"),
        RawOpening(listOf("d2d4", "g8f6", "c2c4", "g7g6"), "E60", "Староиндийская защита"),
        RawOpening(listOf("d2d4", "g8f6", "c2c4", "e7e6", "b1c3", "f8b4"), "E20", "Защита Нимцовича"),
        RawOpening(listOf("c2c4"), "A10", "Английское начало"),
        RawOpening(listOf("g1f3"), "A04", "Дебют Рети")
    )

    private val openingMap: Map<String, OpeningEntry> by lazy {
        val fenBuckets = LinkedHashMap<String, MutableList<String>>()
        val exactMeta = HashMap<String, Pair<String, String>>()

        for (op in RAW_OPENINGS) {
            var fen = ChessRules.START_FEN
            for (i in op.moves.indices) {
                val move = op.moves[i]
                val boardKey = fen.substringBefore(' ') + " " + fen.split(' ')[1]
                fenBuckets.getOrPut(boardKey) { mutableListOf() }.let { list ->
                    if (move !in list) list.add(move)
                }
                fen = ChessRules.applyUciMove(fen, move) ?: break
                if (i == op.moves.lastIndex) {
                    val nextKey = fen.substringBefore(' ') + " " + fen.split(' ')[1]
                    exactMeta[nextKey] = op.eco to op.nameRu
                }
            }
        }

        val result = HashMap<String, OpeningEntry>()
        val allKeys = (fenBuckets.keys + exactMeta.keys).toSet()
        for (k in allKeys) {
            val meta = exactMeta[k]
            result[k] = OpeningEntry(
                eco = meta?.first ?: "",
                nameRu = meta?.second ?: "",
                nextMoves = fenBuckets[k].orEmpty()
            )
        }
        result
    }

    fun lookupOpening(fen: String): OpeningEntry? {
        val parts = fen.trim().split(Regex("\\s+"))
        if (parts.size < 2) return null
        val key = "${parts[0]} ${parts[1]}"
        return openingMap[key]
    }

    fun isBookMove(fenBefore: String, uci: String): Boolean {
        val entry = lookupOpening(fenBefore) ?: return false
        return uci in entry.nextMoves
    }

    fun evalToWinPercent(scoreType: String, scoreValue: Int): Double {
        if (scoreType == "mate") {
            return if (scoreValue > 0) 100.0 else 0.0
        }
        val clamped = scoreValue.coerceIn(-4000, 4000)
        return 50.0 + 50.0 * (2.0 / (1.0 + exp(-0.00368208 * clamped)) - 1.0)
    }

    fun formatEvalDisplay(line: EngineLine?, turn: Char): String {
        if (line == null) return "0.0"
        val sign = if (turn == 'w') 1 else -1
        if (line.scoreType == "mate") {
            val v = line.scoreValue * sign
            return if (v > 0) "+M$v" else "-M${kotlin.math.abs(v)}"
        }
        val pawns = (line.scoreValue * sign) / 100.0
        return if (pawns >= 0) "+%.1f".format(pawns) else "%.1f".format(pawns)
    }

    fun computeMoveAccuracy(winBefore: Double, winAfter: Double): Double {
        val delta = max(0.0, winBefore - winAfter)
        val raw = 103.1668 * exp(-0.04354 * delta) - 3.1669
        return raw.coerceIn(0.0, 100.0)
    }

    fun classifyMove(
        winBefore: Double,
        winAfter: Double,
        isBestMove: Boolean,
        isSacrifice: Boolean = false,
        isBook: Boolean = false,
        isTablebase: Boolean = false
    ): MoveBadge {
        if (isBook) return MoveBadge.BOOK
        if (isTablebase && isBestMove) return MoveBadge.TABLEBASE
        val loss = max(0.0, winBefore - winAfter)
        if (isBestMove && isSacrifice && loss <= 2.0) return MoveBadge.BRILLIANT
        if (isBestMove && loss <= 1.2) return MoveBadge.BEST
        if (loss <= 2.5) return MoveBadge.GREAT
        if (loss <= 5.5) return MoveBadge.GOOD
        if (loss <= 10.5) return MoveBadge.INACCURACY
        if (loss <= 20.0) return MoveBadge.MISTAKE
        return MoveBadge.BLUNDER
    }

    fun explainMove(
        fen: String,
        uci: String,
        line: EngineLine?,
        syzygy: SyzygyResult? = null
    ): MoveExplanation {
        val state = ChessRules.parseFen(fen) ?: return MoveExplanation("Ход", "Лучший ход по позиции")
        if (uci.length < 4) return MoveExplanation("Ход", "Позиционное улучшение")
        val fromIdx = ChessRules.squareToIndex(uci.substring(0, 2))
        val toIdx = ChessRules.squareToIndex(uci.substring(2, 4))
        if (fromIdx < 0 || toIdx < 0) return MoveExplanation("Ход", "Лучший ход")

        val piece = state.board[fromIdx]
        val captured = state.board[toIdx]
        val next = ChessRules.applyUciMoveUnchecked(state, uci)

        if (syzygy != null && syzygy.bestMoveUci == uci) {
            val catRu = when (syzygy.category) {
                "win" -> "выигрыш по эндшпильной базе"
                "draw" -> "точная ничья по базе"
                else -> "упорная защита по базе"
            }
            return MoveExplanation("Syzygy TB", "Точный ход ($catRu)")
        }

        if (line?.scoreType == "mate" && line.scoreValue > 0) {
            return MoveExplanation("Мат в ${line.scoreValue}", "Форсированный мат в ${line.scoreValue} ход(а)")
        }

        if (piece.lowercaseChar() == 'k' && kotlin.math.abs((toIdx % 8) - (fromIdx % 8)) == 2) {
            return MoveExplanation("Рокировка", "Уводим короля в безопасность и подключаем ладью")
        }

        if (uci.length >= 5) {
            return MoveExplanation("Превращение", "Проводим пешку с решающим перевесом")
        }

        if (next != null) {
            val opp = if (state.turn == 'w') 'b' else 'w'
            if (ChessRules.isInCheck(next, opp)) {
                return MoveExplanation("Шах", "Активный ход с шахом и перехватом инициативы")
            }
        }

        if (captured != '.') {
            val gain = ChessRules.pieceMaterialValue(captured) - ChessRules.pieceMaterialValue(piece)
            return if (gain > 0) {
                MoveExplanation("Выигрыш материала", "Забираем фигуру с материальным плюсом")
            } else {
                MoveExplanation("Размен", "Выгодное взятие в зоне напряжения")
            }
        }

        val toSq = uci.substring(2, 4)
        if (toSq in setOf("e4", "d4", "e5", "d5", "c4", "c5", "f4", "f5")) {
            return MoveExplanation("Центр", "Захват и усиление контроля над центром")
        }

        return MoveExplanation("Позиция", "Планомерное улучшение координации фигур")
    }

    fun selectHumanMove(
        lines: List<EngineLine>,
        profile: HumanEloProfile,
        bookMoves: List<String> = emptyList(),
        rng: Random = Random.Default
    ): HumanSelectionResult {
        if (lines.isEmpty()) return HumanSelectionResult(0, 0.0, "empty")
        if (profile == HumanEloProfile.MAX || lines.size == 1) {
            return HumanSelectionResult(0, 0.0, "max-profile")
        }
        val spec = ELO_SPECS[profile] ?: ELO_SPECS[HumanEloProfile.ELO_1800]!!
        val best = lines[0]
        val maxForceMate = if (profile == HumanEloProfile.ELO_200 || profile == HumanEloProfile.ELO_400) 1 else 2
        if (best.scoreType == "mate" && best.scoreValue in 1..maxForceMate) {
            return HumanSelectionResult(0, 0.0, "forced-mate")
        }

        val bestWin = evalToWinPercent(best.scoreType, best.scoreValue)

        if (bookMoves.isNotEmpty()) {
            val bookIndices = lines.indices.filter { idx ->
                val uci = lines[idx].bestUci
                val w = evalToWinPercent(lines[idx].scoreType, lines[idx].scoreValue)
                uci in bookMoves && (bestWin - w) <= spec.maxDropWinPct
            }
            if (bookIndices.isNotEmpty()) {
                val chosen = bookIndices[rng.nextInt(bookIndices.size)]
                val drop = max(0.0, bestWin - evalToWinPercent(lines[chosen].scoreType, lines[chosen].scoreValue))
                return HumanSelectionResult(chosen, drop, "book")
            }
        }

        val candidates = lines.indices.mapNotNull { idx ->
            val l = lines[idx]
            if (l.scoreType == "mate" && l.scoreValue < 0 && !(best.scoreType == "mate" && best.scoreValue < 0)) {
                null
            } else {
                val drop = max(0.0, bestWin - evalToWinPercent(l.scoreType, l.scoreValue))
                if (drop <= spec.maxDropWinPct) idx to drop else null
            }
        }
        if (candidates.size <= 1) return HumanSelectionResult(0, 0.0, "single-candidate")

        val temp = max(0.1, spec.softmaxTempWinPct)
        val weights = candidates.map { (idx, drop) ->
            var w = exp(-drop / temp)
            if (idx > 0 && rng.nextDouble() < spec.inaccuracyChance) {
                w *= 1.4
            }
            w
        }
        val total = weights.sum()
        var r = rng.nextDouble() * total
        for (i in candidates.indices) {
            r -= weights[i]
            if (r <= 0.0) {
                return HumanSelectionResult(candidates[i].first, candidates[i].second, "softmax")
            }
        }
        return HumanSelectionResult(candidates[0].first, candidates[0].second, "fallback")
    }

    fun computeHumanThinkTimeMs(
        settings: AppSettings,
        ply: Int = 10,
        isBook: Boolean = false,
        isMate: Boolean = false,
        sharpnessWinGap: Double = 0.0,
        clockSec: Double? = null,
        rng: Random = Random.Default
    ): Long {
        val minD = settings.minDelayMs.coerceAtLeast(60)
        val maxD = settings.maxDelayMs.coerceAtLeast(minD)
        if (settings.autoplayInstant) {
            return (minD + rng.nextInt(65)).toLong()
        }

        if (settings.bulletReflex && clockSec != null && clockSec < 15.0) {
            return (220 + rng.nextInt(460)).toLong()
        }

        val spec = ELO_SPECS[settings.humanProfile] ?: ELO_SPECS[HumanEloProfile.ELO_1800]!!
        val midBase = ((minD + maxD) * 0.48).coerceIn(minD.toDouble(), maxD.toDouble())
        var median = (midBase + spec.baseThinkMs) * 0.5

        if (isBook) median *= 0.45 else if (isMate) median *= 0.48
        if (!isBook && sharpnessWinGap >= 12.0) median *= 1.55 else if (!isBook && sharpnessWinGap >= 6.0) median *= 1.25

        if (ply in 12..44) median *= 1.22 else if (ply > 50) median *= 0.85
        if (clockSec != null) {
            if (clockSec < 45.0) median *= 0.45 else if (clockSec < 90.0) median *= 0.72
        }

        val u1 = max(1e-7, rng.nextDouble())
        val u2 = rng.nextDouble()
        val z = (sqrt(-2.0 * ln(u1)) * cos(2.0 * PI * u2)).coerceIn(-2.0, 2.4)
        var delay = median * exp(spec.thinkSpread * z)
        val cap = maxD * 2.5
        return delay.coerceIn(minD.toDouble(), cap).toLong()
    }

    suspend fun querySyzygy(fen: String): SyzygyResult? = withContext(Dispatchers.IO) {
        if (ChessRules.countPieces(fen) > 7) return@withContext null
        return@withContext try {
            val encodedFen = URLEncoder.encode(fen.trim(), "UTF-8")
            val url = URL("https://tablebase.lichess.ovh/standard?fen=$encodedFen")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 2500
                readTimeout = 2500
                setRequestProperty("Accept", "application/json")
            }
            if (conn.responseCode !in 200..299) return@withContext null
            val text = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
            val json = JSONObject(text)
            val category = json.optString("category", "")
            val moves = json.optJSONArray("moves")
            val best = if (moves != null && moves.length() > 0) {
                moves.getJSONObject(0).optString("uci", "")
            } else ""
            if (best.isBlank()) return@withContext null
            SyzygyResult(
                category = category,
                bestMoveUci = best,
                dtm = if (json.has("dtm") && !json.isNull("dtm")) json.optInt("dtm") else null,
                dtz = if (json.has("dtz") && !json.isNull("dtz")) json.optInt("dtz") else null
            )
        } catch (_: Exception) {
            null
        }
    }

    fun exportAnnotatedPgn(records: List<GameMoveRecord>, eventName: String = "AeroChess AI Live"): String {
        val sb = StringBuilder()
        val avgAcc = if (records.isEmpty()) 100.0 else records.map { it.accuracy }.average()
        sb.appendLine("[Event \"$eventName\"]")
        sb.appendLine("[Site \"AeroChess Android v2.2.0\"]")
        sb.appendLine("[Accuracy \"${"%.1f".format(avgAcc)}%\"]")
        sb.appendLine()
        for (i in records.indices) {
            val rec = records[i]
            if (rec.ply % 2 == 1) {
                sb.append("${(rec.ply + 1) / 2}. ")
            }
            sb.append("${rec.san} {${rec.badge.symbol} ${rec.evalLabel}, ${rec.accuracy.toInt()}%} ")
            if ((i + 1) % 4 == 0) sb.appendLine()
        }
        sb.appendLine("*")
        return sb.toString().trim()
    }
}
