package com.aeroclash.ai.ai

import ai.onnxruntime.OnnxJavaType
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import android.content.Context
import android.graphics.Bitmap
import com.aeroclash.ai.model.BattleSnapshot
import com.aeroclash.ai.model.CardInfo
import com.aeroclash.ai.model.CardsMetaCatalog
import com.aeroclash.ai.model.ClashConstants
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

/**
 * Runs all 4 Clash Royale ONNX models locally on the phone using Direct
 * ByteBuffers and extracted model files (safe for Android 8..15 memory limits).
 */
class OnnxClashDetector(
    context: Context,
    initialDeckNames: List<String>,
) : AutoCloseable {

    val catalog: CardsMetaCatalog
    private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
    private val timerSession: OrtSession
    private val elixirSession: OrtSession
    private val cardSession: OrtSession
    private val unitsSession: OrtSession
    private val royaleFishPolicy: RoyaleFishOnnxPolicy

    private val artNames: List<String>
    private val artVectorsFlat: FloatArray

    // Reusable Direct ByteBuffers for JNI OnnxTensor.createTensor
    private val timerBuf: ByteBuffer = ByteBuffer.allocateDirect(40 * 64 * 3)
    private val elixirBuf: ByteBuffer = ByteBuffer.allocateDirect(32 * 32 * 3)
    private val cardsBuf: ByteBuffer = ByteBuffer.allocateDirect(5 * 72 * 56 * 3)
    private val unitsBuf: ByteBuffer = ByteBuffer.allocateDirect(480 * 352 * 3)

    @Volatile
    private var cardMatcher: CardMatcher

    @Volatile
    private var unitProcessor: UnitPostProcessor

    private var lastTimerSec = 180
    private var lastOvertime = false
    private var wasInBattle = false

    init {
        val assets = context.assets
        val metaJson = assets.open("models/cards_meta.json").bufferedReader().use { it.readText() }
        catalog = CardsMetaCatalog.fromJson(metaJson)

        artNames = assets.open("models/card_names.txt").bufferedReader().use { it.readLines() }
        val embBytes = assets.open("models/card_embeddings.bin").use { it.readBytes() }
        val fb = ByteBuffer.wrap(embBytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        artVectorsFlat = FloatArray(fb.remaining()).also { fb.get(it) }

        val modelDir = File(context.filesDir, "models").apply { mkdirs() }
        val opts = OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(4)
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        }
        timerSession = env.createSession(ensureModelFile(context, modelDir, "timer_digits.onnx"), opts)
        elixirSession = env.createSession(ensureModelFile(context, modelDir, "elixir_digits.onnx"), opts)
        cardSession = env.createSession(ensureModelFile(context, modelDir, "card_embedder.onnx"), opts)
        unitsSession = env.createSession(ensureModelFile(context, modelDir, "units_tiles.onnx"), opts)
        royaleFishPolicy = RoyaleFishOnnxPolicy(
            context,
            env,
            ensureModelFile(context, modelDir, "royalefish_vision_int8.onnx"),
            opts,
        )

        val deck = resolveDeck(initialDeckNames)
        cardMatcher = CardMatcher(deck, artNames, artVectorsFlat)
        unitProcessor = UnitPostProcessor(catalog.detectorUnits, deck, catalog.allCards)
    }

    private fun ensureModelFile(context: Context, dir: File, name: String): String {
        val outFile = File(dir, name)
        val expectedSize = try {
            context.assets.openFd("models/$name").use { it.length }
        } catch (_: Exception) {
            -1L
        }
        if (outFile.exists() && outFile.length() > 0 && (expectedSize < 0 || outFile.length() == expectedSize)) {
            return outFile.absolutePath
        }
        context.assets.open("models/$name").use { input ->
            outFile.outputStream().use { output ->
                input.copyTo(output)
            }
        }
        return outFile.absolutePath
    }

    fun updateDeck(deckNames: List<String>) {
        val deck = resolveDeck(deckNames)
        cardMatcher = CardMatcher(deck, artNames, artVectorsFlat)
        unitProcessor = UnitPostProcessor(catalog.detectorUnits, deck, catalog.allCards)
    }

    private fun resolveDeck(names: List<String>): List<CardInfo> {
        val resolved = names.mapNotNull { catalog.cardsByName[it.trim().lowercase()] }
        if (resolved.size == 8) return resolved
        return ClashConstants.DEFAULT_DECK.mapNotNull { catalog.cardsByName[it] }
    }

    fun analyzeBitmap(
        bitmap368x652: Bitmap,
        playThreshold: Float = 0.25f,
        useNeuralPolicy: Boolean = true,
    ): BattleSnapshot {
        val t0 = System.currentTimeMillis()
        val rgb = bitmapToRgbBytes(bitmap368x652)

        // 1. Dynamic pink elixir bar check (resilient across phone aspect ratios)
        val bar = ElixirBarParser.detect(rgb)

        // 2. Timer check (with slight vertical shift retry if elixir bar was found)
        var parsedTimer = readTimerAt(rgb, 0)
        if (parsedTimer == null && bar.found) {
            parsedTimer = readTimerAt(rgb, -10) ?: readTimerAt(rgb, 10)
        }
        if (parsedTimer != null) {
            lastTimerSec = parsedTimer.timeLeftSec
            lastOvertime = parsedTimer.overtime
        }

        // 3. Elixir digit CNN
        val elBox = ClashConstants.ELIXIR_NUMBER_BOX
        val elShift = if (bar.found) (bar.barRowY - 635).coerceIn(-24, 14) else 0
        val elShifted = intArrayOf(
            elBox[0],
            (elBox[1] + elShift).coerceIn(0, ClashConstants.SCREENSHOT_HEIGHT - 28),
            elBox[2],
            (elBox[3] + elShift).coerceIn(28, ClashConstants.SCREENSHOT_HEIGHT),
        )
        val elCrop = cropRgb(rgb, elShifted)
        val elCanvas = padCropTopLeft(elCrop, elShifted[2] - elShifted[0], elShifted[3] - elShifted[1], 32, 32)
        val elProbs = runUint8Single(elixirSession, "images", elixirBuf, elCanvas, longArrayOf(1, 32, 32, 3))
        val cnnElixir = DigitCtcDecoder.decodeNumber(elProbs, 8, 11)

        val timerValid = parsedTimer != null
        val inBattle = (timerValid && (cnnElixir != null || bar.found)) || (bar.found && bar.pinkWidth >= 24)
        if (!inBattle) {
            if (wasInBattle) {
                wasInBattle = false
                cardMatcher.reset()
                unitProcessor.resetBattle()
                royaleFishPolicy.resetBattle()
            }
            return BattleSnapshot(
                inBattle = false,
                statusText = "Жду бой",
                hintText = "Открой бой в Clash Royale",
                elixirBarDetected = false,
                inferenceMs = System.currentTimeMillis() - t0,
            )
        }
        wasInBattle = true

        val elixir = when {
            cnnElixir != null && cnnElixir <= 10 -> cnnElixir
            bar.found -> bar.elixir
            else -> 0
        }

        // 4. Card embedder (5 slots resized to 56x72, shifted with bottom bar if needed)
        val rawCrops = ArrayList<ByteArray>(5)
        val batchCards = ByteArray(5 * 72 * 56 * 3)
        for (i in 0 until 5) {
            val base = ClashConstants.CARD_BOXES[i]
            val h = base[3] - base[1]
            val top = (base[1] + elShift).coerceIn(0, ClashConstants.SCREENSHOT_HEIGHT - h)
            val shiftedBox = intArrayOf(base[0], top, base[2], top + h)
            val cw = shiftedBox[2] - shiftedBox[0]
            val ch = shiftedBox[3] - shiftedBox[1]
            val crop = cropRgb(rgb, shiftedBox)
            rawCrops.add(crop)
            val resized = resizeRgbNearest(crop, cw, ch, 56, 72)
            System.arraycopy(resized, 0, batchCards, i * resized.size, resized.size)
        }
        val embeddings = runUint8Single(cardSession, "images", cardsBuf, batchCards, longArrayOf(5, 72, 56, 3))
        val (hand, ready) = cardMatcher.match(
            embeddings,
            rawCrops,
            ClashConstants.CARD_BOXES[1][2] - ClashConstants.CARD_BOXES[1][0],
            ClashConstants.CARD_BOXES[1][3] - ClashConstants.CARD_BOXES[1][1],
        )

        // 5. Units detector (352x480 arena crop)
        val unitCrop = cropRgb(rgb, ClashConstants.UNIT_VIEW_BOX)
        val (tileProbs, footOffsets, gridRows, gridCols) = runUnits(unitCrop)
        val (allies, enemies) = unitProcessor.decode(tileProbs, footOffsets, gridRows, gridCols)

        val baseSnap = BattleSnapshot(
            inBattle = true,
            elixir = elixir,
            timeLeftSec = lastTimerSec,
            overtime = lastOvertime,
            hand = hand,
            readyIndices = ready,
            allies = allies,
            enemies = enemies,
            opponentSeenCards = unitProcessor.opponentCards(),
            statusText = "В бою",
            elixirBarDetected = bar.found,
            inferenceMs = System.currentTimeMillis() - t0,
        )
        val decision = if (useNeuralPolicy) {
            royaleFishPolicy.decide(baseSnap, playThreshold)
        } else {
            ClashPolicy.decide(baseSnap)
        }
        return baseSnap.copy(
            recommended = decision.play,
            hintText = decision.hintText,
            inferenceMs = System.currentTimeMillis() - t0,
        )
    }

    private fun readTimerAt(rgb: ByteArray, dy: Int): DigitCtcDecoder.ParsedTimer? {
        val tb = ClashConstants.TIMER_BOX
        val h = tb[3] - tb[1]
        val top = (tb[1] + dy).coerceIn(0, ClashConstants.SCREENSHOT_HEIGHT - h)
        val box = intArrayOf(tb[0], top, tb[2], top + h)
        val crop = cropRgb(rgb, box)
        val canvas = padCropTopLeft(crop, box[2] - box[0], box[3] - box[1], 64, 40)
        val probs = runUint8Single(timerSession, "images", timerBuf, canvas, longArrayOf(1, 40, 64, 3))
        val res = DigitCtcDecoder.decode(probs, 16, 13, DigitCtcDecoder.TIMER_CHARS)
        if (res.confidence < 0.85f) return null
        return DigitCtcDecoder.parseTimer(res.text)
    }

    private fun runUint8Single(
        session: OrtSession,
        inputName: String,
        directBuf: ByteBuffer,
        bytes: ByteArray,
        shape: LongArray,
    ): FloatArray {
        directBuf.clear()
        directBuf.put(bytes)
        directBuf.rewind()
        OnnxTensor.createTensor(env, directBuf, shape, OnnxJavaType.UINT8).use { tensor ->
            session.run(mapOf(inputName to tensor)).use { results ->
                val out = results[0] as OnnxTensor
                val fb = out.floatBuffer
                val arr = FloatArray(fb.remaining())
                fb.get(arr)
                return arr
            }
        }
    }

    private data class UnitsOutput(
        val tileProbs: FloatArray,
        val footOffsets: FloatArray,
        val gridRows: Int,
        val gridCols: Int,
    )

    private fun runUnits(unitCrop352x480: ByteArray): UnitsOutput {
        unitsBuf.clear()
        unitsBuf.put(unitCrop352x480)
        unitsBuf.rewind()
        OnnxTensor.createTensor(env, unitsBuf, longArrayOf(1, 480, 352, 3), OnnxJavaType.UINT8).use { tensor ->
            unitsSession.run(mapOf("images" to tensor)).use { results ->
                val probsTensor = results["tile_probs"].get() as OnnxTensor
                val offTensor = results["foot_offsets"].get() as OnnxTensor
                val pShape = (probsTensor.info as TensorInfo).shape
                val pBuf = probsTensor.floatBuffer
                val pArr = FloatArray(pBuf.remaining()).also { pBuf.get(it) }
                val oBuf = offTensor.floatBuffer
                val oArr = FloatArray(oBuf.remaining()).also { oBuf.get(it) }
                return UnitsOutput(pArr, oArr, pShape[2].toInt(), pShape[3].toInt())
            }
        }
    }

    private fun bitmapToRgbBytes(bmp: Bitmap): ByteArray {
        val w = bmp.width
        val h = bmp.height
        val pixels = IntArray(w * h)
        bmp.getPixels(pixels, 0, w, 0, 0, w, h)
        val rgb = ByteArray(w * h * 3)
        var j = 0
        for (px in pixels) {
            rgb[j++] = ((px shr 16) and 0xFF).toByte()
            rgb[j++] = ((px shr 8) and 0xFF).toByte()
            rgb[j++] = (px and 0xFF).toByte()
        }
        return rgb
    }

    private fun cropRgb(rgb: ByteArray, box: IntArray): ByteArray {
        val left = box[0]
        val top = box[1]
        val right = box[2]
        val bottom = box[3]
        val cw = right - left
        val ch = bottom - top
        val out = ByteArray(cw * ch * 3)
        val srcStride = ClashConstants.SCREENSHOT_WIDTH * 3
        val dstStride = cw * 3
        for (y in 0 until ch) {
            System.arraycopy(rgb, (top + y) * srcStride + left * 3, out, y * dstStride, dstStride)
        }
        return out
    }

    private fun padCropTopLeft(crop: ByteArray, cw: Int, ch: Int, dstW: Int, dstH: Int): ByteArray {
        val out = ByteArray(dstW * dstH * 3)
        val copyW = cw.coerceAtMost(dstW)
        val copyH = ch.coerceAtMost(dstH)
        for (y in 0 until copyH) {
            System.arraycopy(crop, y * cw * 3, out, y * dstW * 3, copyW * 3)
        }
        return out
    }

    private fun resizeRgbNearest(src: ByteArray, sw: Int, sh: Int, dw: Int, dh: Int): ByteArray {
        val out = ByteArray(dw * dh * 3)
        for (y in 0 until dh) {
            val sy = ((y + 0.5f) * sh / dh).roundToInt().coerceIn(0, sh - 1)
            for (x in 0 until dw) {
                val sx = ((x + 0.5f) * sw / dw).roundToInt().coerceIn(0, sw - 1)
                val si = (sy * sw + sx) * 3
                val di = (y * dw + x) * 3
                out[di] = src[si]
                out[di + 1] = src[si + 1]
                out[di + 2] = src[si + 2]
            }
        }
        return out
    }

    override fun close() {
        timerSession.close()
        elixirSession.close()
        cardSession.close()
        unitsSession.close()
        royaleFishPolicy.close()
    }
}
