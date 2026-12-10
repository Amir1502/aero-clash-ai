package com.aerochess.ai

import com.aerochess.ai.chess.ChessIntelligence
import com.aerochess.ai.chess.ChessRules
import com.aerochess.ai.engine.UciParser
import com.aerochess.ai.license.LicenseCrypto
import com.aerochess.ai.model.AppSettings
import com.aerochess.ai.model.ArrowStyle
import com.aerochess.ai.model.BoardBounds
import com.aerochess.ai.model.EngineLine
import com.aerochess.ai.model.GameMoveRecord
import com.aerochess.ai.model.HumanEloProfile
import com.aerochess.ai.model.LicenseState
import com.aerochess.ai.model.MoveBadge
import com.aerochess.ai.model.SubscriptionTier
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class AeroChessUnitTests {

    @Test
    fun chessRules_fenMoveAndSan_workCorrectly() {
        assertTrue(ChessRules.validateFen(ChessRules.START_FEN).valid)
        assertFalse(ChessRules.validateFen("8/8/8/8/8/8/8/8 w - - 0 1").valid)

        val f1 = ChessRules.applyUciMove(ChessRules.START_FEN, "e2e4")
        assertNotNull(f1)
        val f2 = ChessRules.applyUciMove(f1!!, "c7c5")
        assertNotNull(f2)

        assertEquals("e4", ChessRules.uciToSan(ChessRules.START_FEN, "e2e4"))
        assertEquals("Nf3", ChessRules.uciToSan(f2!!, "g1f3"))

        // Changed squares matcher for normal move & castling
        val matched = ChessRules.matchMoveFromChangedSquares(ChessRules.START_FEN, setOf("e2", "e4"))
        assertEquals("e2e4", matched)

        val castleFen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"
        val castleMatch = ChessRules.matchMoveFromChangedSquares(castleFen, setOf("e1", "g1", "h1", "f1"))
        assertEquals("e1g1", castleMatch)
    }

    @Test
    fun chessIntelligence_openingsHumanProfileAndPgn_workCorrectly() {
        val f1 = ChessRules.applyUciMove(ChessRules.START_FEN, "e2e4")!!
        val f2 = ChessRules.applyUciMove(f1, "c7c5")!!
        val sicilian = ChessIntelligence.lookupOpening(f2)
        assertNotNull(sicilian)
        assertEquals("B20", sicilian!!.eco)

        val lines = listOf(
            EngineLine(1, 14, "cp", 65, pv = listOf("e2e4")),
            EngineLine(2, 14, "cp", 42, pv = listOf("d2d4")),
            EngineLine(3, 14, "cp", 25, pv = listOf("c2c4"))
        )
        val maxPick = ChessIntelligence.selectHumanMove(lines, HumanEloProfile.MAX, rng = Random(42))
        assertEquals(0, maxPick.selectedIndex)

        val elo200Pick = ChessIntelligence.selectHumanMove(lines, HumanEloProfile.ELO_200, rng = Random(7))
        assertTrue(elo200Pick.selectedIndex in 0..2)

        val scrambleMs = ChessIntelligence.computeHumanThinkTimeMs(
            settings = AppSettings(bulletReflex = true),
            clockSec = 10.0,
            rng = Random(1)
        )
        assertTrue(scrambleMs in 220L..700L)

        val pgn = ChessIntelligence.exportAnnotatedPgn(
            listOf(
                GameMoveRecord(1, ChessRules.START_FEN, "e2e4", "e4", 50.0, 50.0, 100.0, MoveBadge.BOOK, "+0.2")
            )
        )
        assertTrue(pgn.contains("1. e4"))
    }

    @Test
    fun uciParser_parsesMultiPvAndWdl() {
        val line = "info depth 18 seldepth 24 multipv 2 score cp 42 wdl 310 540 150 pv g1f3 d7d5"
        val parsed = UciParser.parseInfoLine(line)
        assertNotNull(parsed)
        assertEquals(2, parsed!!.multiPv)
        assertEquals(18, parsed.depth)
        assertEquals("cp", parsed.scoreType)
        assertEquals(42, parsed.scoreValue)
        assertEquals(Triple(310, 540, 150), parsed.wdl)
        assertEquals(listOf("g1f3", "d7d5"), parsed.pv)
    }

    @Test
    fun licenseCrypto_signsVerifiesAndGatesFreeProVip() {
        val key = LicenseCrypto.signLicensePayload(
            keyId = "test_vip_1",
            tier = SubscriptionTier.VIP,
            expiresAtSec = 0L,
            maxDevices = 5,
            secret = LicenseCrypto.OFFLINE_DEMO_SECRET
        )
        val verified = LicenseCrypto.verifyKeySignature(key, LicenseCrypto.OFFLINE_DEMO_SECRET)
        assertTrue(verified.valid)
        assertEquals(SubscriptionTier.VIP, verified.tier)

        val freeCaps = LicenseCrypto.resolveCapabilities(LicenseState(tier = SubscriptionTier.FREE))
        assertEquals(12, freeCaps.maxDepth)
        assertEquals(1, freeCaps.maxMultiPv)
        assertFalse(freeCaps.liveAutoPlay)
        assertFalse(freeCaps.syzygyTablebase)

        val proCaps = LicenseCrypto.resolveCapabilities(
            LicenseState(key = "k", tier = SubscriptionTier.PRO, active = true, source = "offline-demo")
        )
        assertEquals(26, proCaps.maxDepth)
        assertEquals(3, proCaps.maxMultiPv)
        assertTrue(proCaps.liveAutoPlay)
        assertTrue(proCaps.shakeToHide)
        assertFalse(proCaps.syzygyTablebase)

        val vipCaps = LicenseCrypto.resolveCapabilities(
            LicenseState(key = key, tier = SubscriptionTier.VIP, active = true, source = "offline-demo")
        )
        assertEquals(28, vipCaps.maxDepth)
        assertEquals(5, vipCaps.maxMultiPv)
        assertTrue(vipCaps.syzygyTablebase)
        assertTrue(vipCaps.invisibleVibrationMode)
        assertTrue(vipCaps.pgnExport)

        val clamped = LicenseCrypto.clampSettings(
            AppSettings(depth = 28, arrowStyle = ArrowStyle.NEON, autoplayEnabled = true),
            freeCaps
        )
        assertEquals(12, clamped.depth)
        assertEquals(ArrowStyle.CLASSIC, clamped.arrowStyle)
        assertFalse(clamped.autoplayEnabled)
    }

    @Test
    fun boardBounds_mapsSquaresCorrectly() {
        val b = BoardBounds(left = 0f, top = 0f, right = 800f, bottom = 800f, flipped = false)
        assertEquals(50f to 750f, b.squareCenter("a1"))
        assertEquals(750f to 50f, b.squareCenter("h8"))

        val flipped = b.copy(flipped = true)
        assertEquals(750f to 50f, flipped.squareCenter("a1"))
    }
}
