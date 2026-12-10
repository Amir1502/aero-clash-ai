package com.aerochess.ai.service

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.view.accessibility.AccessibilityEvent
import com.aerochess.ai.engine.EngineCoordinator
import com.aerochess.ai.model.TouchStyle
import kotlin.random.Random

class AutoPlayAccessibilityService : AccessibilityService() {

    private lateinit var coordinator: EngineCoordinator

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        coordinator = EngineCoordinator.getInstance(this)
        coordinator.externalAutoMoveCallback = { uci, style ->
            performChessMoveGesture(uci, style)
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit

    override fun onInterrupt() = Unit

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        if (::coordinator.isInitialized) {
            coordinator.externalAutoMoveCallback = null
        }
        super.onDestroy()
    }

    fun performChessMoveGesture(uci: String, style: TouchStyle) {
        if (uci.length < 4) return
        val bounds = coordinator.bounds.value
        val fromPt = bounds.squareCenter(uci.substring(0, 2)) ?: return
        val toPt = bounds.squareCenter(uci.substring(2, 4)) ?: return
        val sqSize = bounds.width / 8f
        val jitter = sqSize * 0.14f

        val sx = fromPt.first + (Random.nextFloat() * 2f - 1f) * jitter
        val sy = fromPt.second + (Random.nextFloat() * 2f - 1f) * jitter
        val ex = toPt.first + (Random.nextFloat() * 2f - 1f) * jitter
        val ey = toPt.second + (Random.nextFloat() * 2f - 1f) * jitter

        if (style == TouchStyle.DOUBLE_TAP) {
            val tap1 = Path().apply { moveTo(sx, sy) }
            val tap2 = Path().apply { moveTo(ex, ey) }
            val d1 = GestureDescription.StrokeDescription(tap1, 0L, 45L)
            val d2 = GestureDescription.StrokeDescription(tap2, 130L, 45L)
            val gesture = GestureDescription.Builder().addStroke(d1).addStroke(d2).build()
            dispatchGesture(gesture, null, null)
            return
        }

        // Cubic Bezier human swipe
        val cx1 = sx + (ex - sx) * 0.33f + (Random.nextFloat() * 2f - 1f) * (sqSize * 0.3f)
        val cy1 = sy + (ey - sy) * 0.33f + (Random.nextFloat() * 2f - 1f) * (sqSize * 0.3f)
        val cx2 = sx + (ex - sx) * 0.67f + (Random.nextFloat() * 2f - 1f) * (sqSize * 0.25f)
        val cy2 = sy + (ey - sy) * 0.67f + (Random.nextFloat() * 2f - 1f) * (sqSize * 0.25f)

        val swipePath = Path().apply {
            moveTo(sx, sy)
            cubicTo(cx1, cy1, cx2, cy2, ex, ey)
        }
        val duration = (120L + Random.nextLong(110L))
        val stroke = GestureDescription.StrokeDescription(swipePath, 0L, duration)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        dispatchGesture(gesture, null, null)
    }

    companion object {
        @Volatile
        var instance: AutoPlayAccessibilityService? = null
            private set
    }
}
