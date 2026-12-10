package com.aeroclash.ai.service

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.view.accessibility.AccessibilityEvent
import com.aeroclash.ai.engine.ClashCoordinator
import com.aeroclash.ai.model.RecommendedPlay
import com.aeroclash.ai.model.ViewportRect
import kotlin.random.Random

class AutoPlayAccessibilityService : AccessibilityService() {

    private lateinit var coordinator: ClashCoordinator

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        coordinator = ClashCoordinator.getInstance(this)
        coordinator.onAutoPlayRequested = { play, vp ->
            performCardDrop(play, vp)
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit

    override fun onInterrupt() = Unit

    override fun onDestroy() {
        if (instance === this) instance = null
        if (::coordinator.isInitialized) {
            coordinator.onAutoPlayRequested = null
        }
        super.onDestroy()
    }

    private fun performCardDrop(play: RecommendedPlay, vp: ViewportRect) {
        val (cx, cy) = vp.handCardCenterScreen(play.handIndex)
        val (tx, ty) = vp.tileCenterScreen(play.tileX, play.tileY)
        val jitter = 7f
        val sx = cx + (Random.nextFloat() * 2f - 1f) * jitter
        val sy = cy + (Random.nextFloat() * 2f - 1f) * jitter
        val ex = tx + (Random.nextFloat() * 2f - 1f) * jitter
        val ey = ty + (Random.nextFloat() * 2f - 1f) * jitter

        val tapCard = Path().apply { moveTo(sx, sy) }
        val tapTile = Path().apply { moveTo(ex, ey) }
        val s1 = GestureDescription.StrokeDescription(tapCard, 0L, 45L)
        val s2 = GestureDescription.StrokeDescription(tapTile, 115L, 45L)
        val gesture = GestureDescription.Builder().addStroke(s1).addStroke(s2).build()
        dispatchGesture(gesture, null, null)
    }

    companion object {
        @Volatile
        var instance: AutoPlayAccessibilityService? = null
            private set
    }
}
