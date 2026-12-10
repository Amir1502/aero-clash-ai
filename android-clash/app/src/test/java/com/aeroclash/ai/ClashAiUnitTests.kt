package com.aeroclash.ai

import com.aeroclash.ai.ai.CardMatcher
import com.aeroclash.ai.ai.ClashPolicy
import com.aeroclash.ai.ai.DigitCtcDecoder
import com.aeroclash.ai.ai.ElixirBarParser
import com.aeroclash.ai.ai.UnitPostProcessor
import com.aeroclash.ai.model.BattleSnapshot
import com.aeroclash.ai.model.CardInfo
import com.aeroclash.ai.model.CardNamesRu
import com.aeroclash.ai.model.ClashConstants
import com.aeroclash.ai.model.DetectedUnit
import com.aeroclash.ai.model.UnitMeta
import com.aeroclash.ai.model.ViewportMapper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ClashAiUnitTests {

    @Test
    fun digitCtcDecoderParsesTimerAndRejectsLowConfidence() {
        val cols = 6
        val classes = 13
        val probs = FloatArray(cols * classes)
        val chars = DigitCtcDecoder.TIMER_CHARS
        val seq = listOf('2', ':', '4', '5')
        for ((col, ch) in seq.withIndex()) {
            val cls = chars.indexOf(ch) + 1
            probs[col * classes + cls] = 0.99f
        }
        probs[4 * classes + 0] = 0.99f
        probs[5 * classes + 0] = 0.99f

        val res = DigitCtcDecoder.decode(probs, cols, classes, chars)
        assertEquals("2:45", res.text)
        assertTrue(res.confidence >= 0.98f)
        val parsed = DigitCtcDecoder.parseTimer(res.text)
        assertNotNull(parsed)
        assertEquals(165, parsed!!.timeLeftSec)
        assertFalse(parsed.overtime)

        val ot = DigitCtcDecoder.parseTimer("+0:58")
        assertNotNull(ot)
        assertEquals(58, ot!!.timeLeftSec)
        assertTrue(ot.overtime)

        assertNull(DigitCtcDecoder.parseTimer("bad"))
    }

    @Test
    fun elixirBarParserReadsStandardAndShiftedPinkBar() {
        val rgb = ByteArray(ClashConstants.SCREENSHOT_WIDTH * ClashConstants.SCREENSHOT_HEIGHT * 3)
        val left = ClashConstants.ELIXIR_BOX[0]
        val stride = ClashConstants.SCREENSHOT_WIDTH * 3
        // Place pink elixir bar shifted up at y=616..624 (e.g. tall phone bottom nav)
        for (y in 616..624) {
            for (x in left until (left + 128)) {
                val idx = y * stride + x * 3
                rgb[idx] = 220.toByte()
                rgb[idx + 1] = 40.toByte()
                rgb[idx + 2] = 210.toByte()
            }
        }
        val reading = ElixirBarParser.detect(rgb)
        assertTrue(reading.found)
        assertEquals(5, reading.elixir)
        assertTrue(reading.barRowY in 616..624)
        assertTrue(ElixirBarParser.barShows(rgb))
        assertEquals(5, ElixirBarParser.elixirFromBar(rgb))
    }

    @Test
    fun cardMatcherAssignsDistinctCardsAndChecksColor() {
        val deck = listOf(
            CardInfo("knight", 3, "troop", false, false, false, false, listOf("knight")),
            CardInfo("archers", 3, "troop", false, false, true, false, listOf("archer")),
            CardInfo("cannon", 3, "building", false, false, false, true, listOf("cannon")),
            CardInfo("fireball", 4, "spell", true, false, true, false, emptyList()),
            CardInfo("hog_rider", 4, "troop", false, false, false, true, listOf("hog_rider")),
            CardInfo("musketeer", 4, "troop", false, false, true, false, listOf("musketeer")),
            CardInfo("skeletons", 1, "troop", false, false, false, false, listOf("skeleton")),
            CardInfo("zap", 2, "spell", true, false, true, false, emptyList()),
        )
        val artNames = deck.map { it.name } + listOf("blank")
        val vecs = FloatArray(artNames.size * CardMatcher.EMBED_DIM)
        for (i in artNames.indices) {
            vecs[i * CardMatcher.EMBED_DIM + i] = 1.0f
        }
        val matcher = CardMatcher(deck, artNames, vecs)

        val emb = FloatArray(5 * CardMatcher.EMBED_DIM)
        val expected = listOf(7, 0, 1, 2, 3)
        for ((pos, idx) in expected.withIndex()) {
            emb[pos * CardMatcher.EMBED_DIM + idx] = 1.0f
        }
        val coloredCrop = ByteArray(61 * 76 * 3) { p -> if (p % 3 == 0) 200.toByte() else 20.toByte() }
        val greyCrop = ByteArray(61 * 76 * 3) { 100.toByte() }
        val crops = listOf(greyCrop, coloredCrop, coloredCrop, greyCrop, greyCrop)

        val (matched, ready) = matcher.match(emb, crops, 61, 76)
        assertEquals("zap", matched[0]?.name)
        assertEquals("knight", matched[1]?.name)
        assertEquals("archers", matched[2]?.name)
        assertEquals(setOf(0, 1), ready)
    }

    @Test
    fun clashPolicyCountersAirAndGivesRussianHints() {
        val knight = CardInfo("knight", 3, "troop", false, false, false, false, listOf("knight"))
        val musketeer = CardInfo("musketeer", 4, "troop", false, false, true, false, listOf("musketeer"))
        val hog = CardInfo("hog_rider", 4, "troop", false, false, false, true, listOf("hog_rider"))
        val cannon = CardInfo("cannon", 3, "building", false, false, false, true, listOf("cannon"))
        val hand = listOf(hog, knight, musketeer, cannon, hog)

        val airState = BattleSnapshot(
            inBattle = true,
            elixir = 6,
            hand = hand,
            readyIndices = setOf(0, 1, 2, 3),
            enemies = listOf(DetectedUnit("balloon", ally = false, tileX = 3, tileY = 12, conf = 0.9f, flying = true)),
        )
        val airDec = ClashPolicy.decide(airState)
        assertNotNull(airDec.play)
        assertEquals("musketeer", airDec.play!!.card.name)
        assertTrue(airDec.hintText.contains("Мушкетёр"))

        val lowElixirState = BattleSnapshot(
            inBattle = true,
            elixir = 4,
            hand = hand,
            readyIndices = setOf(0, 1),
            enemies = emptyList(),
        )
        val waitDec = ClashPolicy.decide(lowElixirState)
        assertNull(waitDec.play)
        assertTrue(waitDec.hintText.contains("Копи эликсир"))

        val pushState = BattleSnapshot(
            inBattle = true,
            elixir = 9,
            hand = hand,
            readyIndices = setOf(0, 1, 2, 3),
            enemies = emptyList(),
        )
        val pushRec = ClashPolicy.choose(pushState)
        assertNotNull(pushRec)
        assertEquals("hog_rider", pushRec!!.card.name)
        assertEquals(14, pushRec.tileY)
    }

    @Test
    fun unitPostProcessorDecodesAndMerges() {
        val unitMeta = UnitMeta("knight", flying = false, building = false, blockedByTowers = true, jumpsRiver = false, canLandOnTowers = false)
        val knightCard = CardInfo("knight", 3, "troop", false, false, false, false, listOf("knight"))
        val proc = UnitPostProcessor(listOf(unitMeta), listOf(knightCard), listOf(knightCard))

        val rows = 64
        val cols = 36
        val cellCount = rows * cols
        val probs = FloatArray(2 * cellCount)
        val offsets = FloatArray(2 * cellCount)
        probs[1 * cellCount + 40 * cols + 10] = 0.9f
        probs[1 * cellCount + 40 * cols + 11] = 0.7f
        val (allies, enemies) = proc.decode(probs, offsets, rows, cols)
        assertTrue(allies.isEmpty())
        assertEquals(1, enemies.size)
        assertEquals("knight", enemies[0].name)
    }

    @Test
    fun viewportMapperPreservesFullTallScreenAndSupportsTrim() {
        val vp = ViewportMapper.compute(1080, 2400, 0f)
        assertEquals(1080, vp.width)
        assertEquals(2400, vp.height)
        assertEquals(0, vp.top)

        val trimmed = ViewportMapper.compute(1080, 2400, 0f, topTrimPx = 80, bottomTrimPx = 60)
        assertEquals(80, trimmed.top)
        assertEquals(2260, trimmed.height)

        val (cx, cy) = vp.handCardCenterScreen(0)
        assertTrue(cx in 0f..1080f && cy in 1900f..2400f)
    }

    @Test
    fun russianCardNamesTranslateKnownCards() {
        assertEquals("Рыцарь", CardNamesRu.of("knight"))
        assertEquals("Всадник на кабане", CardNamesRu.of("hog_rider"))
        assertEquals("Огненный шар", CardNamesRu.of("fireball"))
    }
}
