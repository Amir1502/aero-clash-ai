package com.aeroclash.ai.ai

import com.aeroclash.ai.model.BattleSnapshot
import com.aeroclash.ai.model.CardInfo
import com.aeroclash.ai.model.DetectedUnit
import com.aeroclash.ai.model.RecommendedPlay
import kotlin.math.hypot

/**
 * Real-time tactical Clash Royale move scorer working with any 8-card deck.
 * Prioritizes urgent defense (air counters, building pulls, ground intercept),
 * value spells on clusters, and bridge/back-lane pushes at high elixir.
 */
object ClashPolicy {
    private val WIN_CONDITIONS_BRIDGE = setOf(
        "hog_rider", "ram_rider", "battle_ram", "royal_giant",
        "balloon", "wall_breakers", "prince", "dark_prince", "bandit", "lumberjack",
    )
    private val HEAVY_BACK_TANKS = setOf(
        "giant", "golem", "lava_hound", "pekka", "mega_knight", "electro_giant", "goblin_giant",
    )
    private val TOWER_TARGET_TROOPS = setOf("goblin_barrel", "miner", "goblin_drill")

    data class PolicyDecision(val play: RecommendedPlay?, val hintText: String)

    fun choose(state: BattleSnapshot): RecommendedPlay? = decide(state).play

    fun decide(state: BattleSnapshot): PolicyDecision {
        if (!state.inBattle) {
            return PolicyDecision(null, "Открой бой в Clash Royale")
        }
        if (state.hand.size < 5) {
            return PolicyDecision(null, "Считываю карты в руке...")
        }

        val affordable = ArrayList<Pair<Int, CardInfo>>()
        for (i in 0 until 4) {
            val card = state.hand[i + 1] ?: continue
            if (state.elixir >= card.cost && (i in state.readyIndices || state.elixir >= card.cost + 1)) {
                affordable.add(i to card)
            }
        }
        if (affordable.isEmpty()) {
            return PolicyDecision(null, "Копи эликсир (${state.elixir}/10)")
        }

        val threats = state.enemies.filter { it.tileY <= 15 }
        val leftThreats = threats.filter { it.tileX < 9 }
        val rightThreats = threats.filter { it.tileX >= 9 }
        val hasLeftAir = leftThreats.any { it.flying }
        val hasRightAir = rightThreats.any { it.flying }

        var best: RecommendedPlay? = null
        fun consider(cand: RecommendedPlay) {
            if (best == null || cand.score > best!!.score) {
                best = cand
            }
        }

        // 1. Value spells against clusters of 2+ enemies (or 3+ swarm)
        for ((idx, card) in affordable) {
            if (card.type != "spell") continue
            val cluster = bestSpellCluster(state.enemies, card)
            if (cluster != null) {
                consider(
                    RecommendedPlay(
                        handIndex = idx,
                        card = card,
                        tileX = cluster.first,
                        tileY = cluster.second,
                        score = cluster.third,
                        reason = "Спелл в толпу",
                    )
                )
            }
        }

        // 2. Urgent defense if enemies crossed the river
        if (threats.isNotEmpty()) {
            val defendLeft = leftThreats.size >= rightThreats.size
            val laneThreats = if (defendLeft) leftThreats else rightThreats
            val laneAir = if (defendLeft) hasLeftAir else hasRightAir
            val frontThreat = laneThreats.minByOrNull { it.tileY }!!
            val pullX = if (defendLeft) 8 else 9
            val laneCenterX = if (defendLeft) 3 else 14

            for ((idx, card) in affordable) {
                when {
                    card.type == "building" -> {
                        val score = 88.0 + laneThreats.size * 4.0 + if (laneAir && card.attacksAir) 15.0 else 0.0
                        consider(
                            RecommendedPlay(
                                handIndex = idx,
                                card = card,
                                tileX = pullX,
                                tileY = 9,
                                score = score,
                                reason = if (defendLeft) "Стяжка слева" else "Стяжка справа",
                            )
                        )
                    }
                    card.type == "troop" && !card.buildingsOnly && card.name !in TOWER_TARGET_TROOPS -> {
                        if (laneAir && !card.attacksAir && laneThreats.all { it.flying }) {
                            continue
                        }
                        val tx = frontThreat.tileX.coerceIn(1, 16)
                        val ty = if (card.attacksAir && laneAir) {
                            (frontThreat.tileY - 4).coerceIn(2, 9)
                        } else {
                            (frontThreat.tileY - 2).coerceIn(3, 12)
                        }
                        val airBonus = if (laneAir && card.attacksAir) 22.0 else 0.0
                        val cheapBonus = (8 - card.cost) * 1.5
                        val score = 78.0 + laneThreats.size * 3.5 + airBonus + cheapBonus
                        consider(
                            RecommendedPlay(
                                handIndex = idx,
                                card = card,
                                tileX = if (laneAir && card.attacksAir) laneCenterX else tx,
                                tileY = ty,
                                score = score,
                                reason = if (laneAir && card.attacksAir) "Контра воздуха" else "Защита",
                            )
                        )
                    }
                }
            }
        }

        // 3. Offense / Bridge / Backline when elixir is high and no urgent defense
        if (threats.isEmpty() && state.elixir >= 7) {
            val enemyLeftCount = state.enemies.count { it.tileX < 9 }
            val enemyRightCount = state.enemies.count { it.tileX >= 9 }
            val attackLeft = enemyLeftCount <= enemyRightCount
            val bridgeX = if (attackLeft) 3 else 14
            val towerX = if (attackLeft) 3 else 14

            for ((idx, card) in affordable) {
                when {
                    card.name in TOWER_TARGET_TROOPS -> {
                        consider(
                            RecommendedPlay(
                                handIndex = idx,
                                card = card,
                                tileX = towerX,
                                tileY = 25,
                                score = 66.0 + (state.elixir - 7) * 3.0,
                                reason = "На башню",
                            )
                        )
                    }
                    card.name in WIN_CONDITIONS_BRIDGE && state.elixir >= 8 -> {
                        consider(
                            RecommendedPlay(
                                handIndex = idx,
                                card = card,
                                tileX = bridgeX,
                                tileY = 14,
                                score = 68.0 + (state.elixir - 8) * 4.0,
                                reason = "Атака на мост",
                            )
                        )
                    }
                    card.name in HEAVY_BACK_TANKS && state.elixir >= 9 -> {
                        consider(
                            RecommendedPlay(
                                handIndex = idx,
                                card = card,
                                tileX = towerX,
                                tileY = 2,
                                score = 64.0 + (state.elixir - 9) * 5.0,
                                reason = "Пуш сзади",
                            )
                        )
                    }
                    card.type == "troop" && !card.buildingsOnly && state.elixir >= 9 -> {
                        val hasTankAhead = state.allies.any { it.tileY in 10..20 }
                        val ty = if (hasTankAhead) 14 else 3
                        consider(
                            RecommendedPlay(
                                handIndex = idx,
                                card = card,
                                tileX = bridgeX,
                                tileY = ty,
                                score = 52.0 + (state.elixir - 9) * 3.0,
                                reason = if (hasTankAhead) "Поддержка" else "Темп сзади",
                            )
                        )
                    }
                }
            }
        }

        val rec = best
        if (rec != null) {
            return PolicyDecision(rec, "Ставь [${rec.handIndex + 1}]: ${rec.card.displayNameRu} → ${rec.reason}")
        }
        val waitText = if (threats.isEmpty() && state.elixir < 7) {
            "Копи эликсир (${state.elixir}/8)"
        } else {
            "Жду момент (${state.elixir} эл.)"
        }
        return PolicyDecision(null, waitText)
    }

    private fun bestSpellCluster(
        enemies: List<DetectedUnit>,
        spell: CardInfo,
    ): Triple<Int, Int, Double>? {
        if (enemies.isEmpty()) return null
        val radius = when (spell.name) {
            "arrows", "poison", "tornado" -> 3.6
            "fireball", "freeze" -> 2.5
            else -> 2.3
        }
        val minHits = if (spell.cost <= 2) 3 else 2

        var bestX = 0
        var bestY = 0
        var bestScore = 0.0
        for (anchor in enemies) {
            val targetY = (anchor.tileY - 1).coerceIn(1, 30)
            val targetX = anchor.tileX.coerceIn(1, 16)
            var hits = 0
            for (other in enemies) {
                if (hypot((other.tileX - targetX).toDouble(), (other.tileY - targetY).toDouble()) <= radius) {
                    hits++
                }
            }
            if (hits >= minHits) {
                val score = 75.0 + hits * 6.0 - spell.cost
                if (score > bestScore) {
                    bestScore = score
                    bestX = targetX
                    bestY = targetY
                }
            }
        }
        return if (bestScore > 0.0) Triple(bestX, bestY, bestScore) else null
    }
}
