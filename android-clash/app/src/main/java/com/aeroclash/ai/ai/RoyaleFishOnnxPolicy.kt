package com.aeroclash.ai.ai

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import com.aeroclash.ai.model.BattleSnapshot
import com.aeroclash.ai.model.CardInfo
import com.aeroclash.ai.model.RecommendedPlay
import org.json.JSONObject
import java.nio.FloatBuffer
import java.nio.LongBuffer
import kotlin.math.abs
import kotlin.math.exp

/**
 * Runs the fine-tuned 12.67M RoyaleFish NetB INT8 ONNX transformer locally on Android.
 * Falls back cleanly to heuristic ClashPolicy if any tensor or runtime anomaly occurs.
 */
class RoyaleFishOnnxPolicy(
    context: Context,
    private val env: OrtEnvironment,
    modelPath: String,
    sessionOpts: OrtSession.SessionOptions,
) : AutoCloseable {

    private val session: OrtSession = env.createSession(modelPath, sessionOpts)
    private val tau: Float
    private val kingVid: Int
    private val princessVid: Int
    private val unknownVid: Int
    private val cardToVid: Map<String, Int>
    private val unitToNetb: Map<String, UnitNetb>

    private data class UnitNetb(val vid: Int, val unitId: Int, val flying: Float)
    private data class HistItem(val tick: Int, val team: Int, val vid: Int, val xNorm: Float, val yNorm: Float)
    private data class EnemyTrack(val vid: Int, val tx: Float, val ty: Float)
    private data class RecentSpawn(val tick: Int, val vid: Int, val tx: Float, val ty: Float)

    private val history = ArrayList<HistItem>(MAXH)
    private var prevEnemies = ArrayList<EnemyTrack>()
    private val recentEnemySpawns = ArrayList<RecentSpawn>()
    private var lastOwnPlayMs = 0L
    private var lastOwnKey = ""

    init {
        val vocabJson = context.assets.open("models/royalefish_vocab.json").bufferedReader().use { it.readText() }
        val root = JSONObject(vocabJson)
        tau = root.optDouble("tau", 0.55).toFloat()
        kingVid = root.optInt("king_vid", 1)
        princessVid = root.optInt("princess_vid", 2)
        unknownVid = root.optInt("unknown_vid", 3)

        val cMap = HashMap<String, Int>()
        val cObj = root.getJSONObject("card_to_vid")
        val cKeys = cObj.keys()
        while (cKeys.hasNext()) {
            val k = cKeys.next()
            cMap[k] = cObj.getInt(k)
        }
        cardToVid = cMap

        val uMap = HashMap<String, UnitNetb>()
        val uObj = root.getJSONObject("unit_to_netb")
        val uKeys = uObj.keys()
        while (uKeys.hasNext()) {
            val k = uKeys.next()
            val arr = uObj.getJSONArray(k)
            uMap[k] = UnitNetb(arr.getInt(0), arr.getInt(1), arr.getDouble(2).toFloat())
        }
        unitToNetb = uMap
    }

    fun resetBattle() {
        history.clear()
        prevEnemies.clear()
        recentEnemySpawns.clear()
        lastOwnPlayMs = 0L
        lastOwnKey = ""
    }

    fun decide(state: BattleSnapshot, baseTau: Float = 0.25f): ClashPolicy.PolicyDecision {
        if (!state.inBattle) {
            return ClashPolicy.PolicyDecision(null, "Открой бой в Clash Royale")
        }
        if (state.hand.size < 5) {
            return ClashPolicy.PolicyDecision(null, "Считываю карты в руке...")
        }

        val elapsedSec = if (state.overtime) {
            180 + (120 - state.timeLeftSec).coerceIn(0, 120)
        } else {
            (180 - state.timeLeftSec).coerceIn(0, 180)
        }
        val tick = elapsedSec * 20
        val elixirRate = if (state.overtime || elapsedSec >= 120) 2 else 1
        observeEnemySpawns(state, tick)

        val affordable = ArrayList<Pair<Int, CardInfo>>(4)
        for (i in 0 until 4) {
            val card = state.hand[i + 1] ?: continue
            if (state.elixir >= card.cost && (i in state.readyIndices || state.elixir >= card.cost + 1)) {
                affordable.add(i to card)
            }
        }
        if (affordable.isEmpty()) {
            return ClashPolicy.PolicyDecision(null, "Копи эликсир (${state.elixir}/10)")
        }

        return try {
            runOnnx(state, affordable, tick, elixirRate, baseTau)
        } catch (_: Throwable) {
            ClashPolicy.decide(state)
        }
    }

    private fun runOnnx(
        state: BattleSnapshot,
        affordable: List<Pair<Int, CardInfo>>,
        tick: Int,
        elixirRate: Int,
        baseTau: Float,
    ): ClashPolicy.PolicyDecision {
        val rows = ArrayList<FloatArray>(6 + state.allies.size + state.enemies.size)
        for ((vid, mine, x, y) in STANDARD_TOWERS) {
            val r = FloatArray(ENT_W)
            r[0] = (if (vid == 1f) kingVid else princessVid).toFloat()
            r[3] = mine
            r[4] = x / 18000f
            r[5] = y / 32000f
            r[6] = 1.0f
            r[11] = 1.0f
            rows.add(r)
        }
        for (u in state.allies) {
            val meta = unitToNetb[u.name] ?: UnitNetb(unknownVid, 0, if (u.flying) 1f else 0f)
            val r = FloatArray(ENT_W)
            r[0] = meta.vid.toFloat()
            r[1] = meta.unitId.toFloat()
            r[3] = 1.0f
            r[4] = ((u.tileX + 0.5f) / 18f).coerceIn(0f, 1f)
            r[5] = ((u.tileY + 0.5f) / 32f).coerceIn(0f, 1f)
            r[6] = 1.0f
            r[8] = meta.flying
            rows.add(r)
        }
        for (u in state.enemies) {
            val meta = unitToNetb[u.name] ?: UnitNetb(unknownVid, 0, if (u.flying) 1f else 0f)
            val r = FloatArray(ENT_W)
            r[0] = meta.vid.toFloat()
            r[1] = meta.unitId.toFloat()
            r[3] = 0.0f
            r[4] = ((u.tileX + 0.5f) / 18f).coerceIn(0f, 1f)
            r[5] = ((u.tileY + 0.5f) / 32f).coerceIn(0f, 1f)
            r[6] = 1.0f
            r[8] = meta.flying
            rows.add(r)
        }

        // Towers first, then closest to river (y=16000)
        rows.sortWith(compareBy<FloatArray>({ if (it[11] > 0.5f) 0 else 1 }, { abs(it[5] * 32000f - 16000f) }))
        val nEnt = rows.size.coerceAtMost(MAXE)

        val eArr = FloatArray(MAXE * ENT_W)
        for (i in 0 until nEnt) {
            System.arraycopy(rows[i], 0, eArr, i * ENT_W, ENT_W)
        }
        val nArr = longArrayOf(nEnt.toLong())

        val gArr = FloatArray(G_W)
        gArr[0] = (state.elixir / 10f).coerceIn(0f, 1f)
        gArr[1] = (tick / 7200f).coerceIn(0f, 1.5f)
        gArr[2] = if (state.overtime) 1f else 0f
        for (k in 3..8) gArr[k] = 1.0f
        gArr[9] = elixirRate / 3f

        val hArr = LongArray(8 * 3)
        for (slot in 0 until 4) {
            val card = state.hand[slot + 1]
            if (card != null) {
                hArr[slot * 3] = (cardToVid[card.name] ?: unknownVid).toLong()
            }
        }
        val nextCard = state.hand[0]
        if (nextCard != null) {
            hArr[4 * 3] = (cardToVid[nextCard.name] ?: unknownVid).toLong()
        }

        val mArr = FloatArray(MAXH * 7)
        val histStart = (history.size - MAXH).coerceAtLeast(0)
        for (i in 0 until (history.size - histStart)) {
            val item = history[histStart + i]
            val off = i * 7
            mArr[off] = item.vid.toFloat()
            mArr[off + 1] = 0f
            mArr[off + 2] = if (item.team == 0) 1f else 0f
            mArr[off + 3] = item.xNorm
            mArr[off + 4] = item.yNorm
            mArr[off + 5] = ((tick - item.tick).coerceAtLeast(0)) / 600f
            mArr[off + 6] = 1f
        }
        val readyArr = longArrayOf(0L)

        val actLg: FloatArray
        val posLgAll: FloatArray

        OnnxTensor.createTensor(env, FloatBuffer.wrap(eArr), longArrayOf(1, MAXE.toLong(), ENT_W.toLong())).use { tE ->
            OnnxTensor.createTensor(env, LongBuffer.wrap(nArr), longArrayOf(1)).use { tN ->
                OnnxTensor.createTensor(env, FloatBuffer.wrap(gArr), longArrayOf(1, G_W.toLong())).use { tG ->
                    OnnxTensor.createTensor(env, LongBuffer.wrap(hArr), longArrayOf(1, 8, 3)).use { tH ->
                        OnnxTensor.createTensor(env, FloatBuffer.wrap(mArr), longArrayOf(1, MAXH.toLong(), 7)).use { tM ->
                            OnnxTensor.createTensor(env, LongBuffer.wrap(readyArr), longArrayOf(1)).use { tR ->
                                val inputs = mapOf("E" to tE, "N" to tN, "G" to tG, "H" to tH, "M" to tM, "ready" to tR)
                                session.run(inputs).use { res ->
                                    val aT = res["action_logits"].get() as OnnxTensor
                                    val pT = res["pos_logits_all"].get() as OnnxTensor
                                    actLg = FloatArray(8).also { aT.floatBuffer.get(it) }
                                    posLgAll = FloatArray(4 * 576).also { pT.floatBuffer.get(it) }
                                }
                            }
                        }
                    }
                }
            }
        }

        for (v in actLg) {
            if (!v.isFinite()) return ClashPolicy.decide(state)
        }

        val masked = DoubleArray(5) { -1e9 }
        masked[0] = actLg[0].toDouble()
        for ((slot, _) in affordable) {
            masked[1 + slot] = actLg[1 + slot].toDouble()
        }
        val maxLg = masked.max()
        val expVals = DoubleArray(5) { exp(masked[it] - maxLg) }
        val sumExp = expVals.sum()
        val pPlay = (expVals[1] + expVals[2] + expVals[3] + expVals[4]) / sumExp

        val hasThreat = state.enemies.any { it.tileY <= 15 }
        val effectiveTau = when {
            state.elixir >= 10 -> 0.0f
            hasThreat -> minOf(baseTau, 0.12f)
            state.elixir >= 9 -> minOf(baseTau, 0.16f)
            else -> baseTau
        }

        if (pPlay < effectiveTau) {
            return ClashPolicy.PolicyDecision(null, "Жду (${(pPlay * 100).toInt()}%) · ${state.elixir}/10")
        }

        val bestSlot = affordable.maxByOrNull { masked[1 + it.first] }?.first ?: return ClashPolicy.decide(state)
        val chosenCard = state.hand[bestSlot + 1] ?: return ClashPolicy.decide(state)

        val posOff = bestSlot * 576
        var bestX = 8
        var bestY = 9
        var bestScore = Float.NEGATIVE_INFINITY
        val maxY = if (chosenCard.targetAnywhere) 31 else 14
        for (y in 0..maxY) {
            for (x in 0..17) {
                if (!chosenCard.targetAnywhere && !isLegalOwnTile(x, y)) continue
                val sc = posLgAll[posOff + y * 18 + x]
                if (sc.isFinite() && sc > bestScore) {
                    bestScore = sc
                    bestX = x
                    bestY = y
                }
            }
        }
        if (!bestScore.isFinite()) return ClashPolicy.decide(state)

        val nowMs = System.currentTimeMillis()
        val key = "${chosenCard.name}:$bestX,$bestY"
        if (nowMs - lastOwnPlayMs >= 2000L || key != lastOwnKey) {
            lastOwnPlayMs = nowMs
            lastOwnKey = key
            val vid = cardToVid[chosenCard.name] ?: unknownVid
            history.add(HistItem(tick, 0, vid, (bestX + 0.5f) / 18f, (bestY + 0.5f) / 32f))
            if (history.size > MAXH) history.removeAt(0)
        }

        val play = RecommendedPlay(
            handIndex = bestSlot,
            card = chosenCard,
            tileX = bestX,
            tileY = bestY,
            score = pPlay * 100.0,
            reason = "RoyaleFish 12.7M",
        )
        return ClashPolicy.PolicyDecision(
            play,
            "${chosenCard.displayNameRu} → ($bestX, $bestY) · ${(pPlay * 100).toInt()}%",
        )
    }

    private fun observeEnemySpawns(state: BattleSnapshot, tick: Int) {
        val cur = ArrayList<EnemyTrack>(state.enemies.size)
        for (u in state.enemies) {
            val meta = unitToNetb[u.name] ?: continue
            if (meta.vid <= 0 || meta.vid == unknownVid) continue
            cur.add(EnemyTrack(meta.vid, u.tileX.toFloat(), u.tileY.toFloat()))
        }

        val usedPrev = BooleanArray(prevEnemies.size)
        val unmatched = ArrayList<EnemyTrack>()
        for (c in cur) {
            var bestJ = -1
            var bestD2 = 4.5f * 4.5f
            for (j in prevEnemies.indices) {
                if (usedPrev[j]) continue
                val p = prevEnemies[j]
                if (p.vid != c.vid) continue
                val dx = c.tx - p.tx
                val dy = c.ty - p.ty
                val d2 = dx * dx + dy * dy
                if (d2 <= bestD2) {
                    bestD2 = d2
                    bestJ = j
                }
            }
            if (bestJ >= 0) {
                usedPrev[bestJ] = true
            } else {
                unmatched.add(c)
            }
        }
        prevEnemies = cur
        recentEnemySpawns.removeAll { tick - it.tick > 35 }

        for (u in unmatched) {
            val dup = recentEnemySpawns.any {
                it.vid == u.vid && ((u.tx - it.tx) * (u.tx - it.tx) + (u.ty - it.ty) * (u.ty - it.ty)) <= 16f
            }
            if (dup) continue
            recentEnemySpawns.add(RecentSpawn(tick, u.vid, u.tx, u.ty))
            history.add(
                HistItem(
                    tick = tick,
                    team = 1,
                    vid = u.vid,
                    xNorm = ((u.tx + 0.5f) / 18f).coerceIn(0f, 1f),
                    yNorm = ((u.ty + 0.5f) / 32f).coerceIn(0f, 1f),
                )
            )
            if (history.size > MAXH) history.removeAt(0)
        }
    }

    private fun isLegalOwnTile(x: Int, y: Int): Boolean {
        if (y == 0 && (x < 6 || x >= 12)) return false
        if (x in 7..10 && y in 0..3) return false   // ally king
        if (x in 2..4 && y in 5..7) return false    // left princess
        if (x in 13..15 && y in 5..7) return false  // right princess
        return true
    }

    override fun close() {
        session.close()
    }

    companion object {
        private const val ENT_W = 20
        private const val G_W = 25
        private const val MAXE = 64
        private const val MAXH = 160

        private val STANDARD_TOWERS = arrayOf(
            floatArrayOf(1f, 1f, 9000f, 3000f),
            floatArrayOf(2f, 1f, 3500f, 6500f),
            floatArrayOf(2f, 1f, 14500f, 6500f),
            floatArrayOf(1f, 0f, 9000f, 29000f),
            floatArrayOf(2f, 0f, 3500f, 25500f),
            floatArrayOf(2f, 0f, 14500f, 25500f),
        )
    }
}
