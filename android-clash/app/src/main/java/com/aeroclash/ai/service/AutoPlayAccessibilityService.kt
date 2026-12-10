package com.aeroclash.ai.service

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import com.aeroclash.ai.engine.ClashCoordinator
import com.aeroclash.ai.model.RecommendedPlay
import com.aeroclash.ai.model.ViewportRect
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.random.Random

class AutoPlayAccessibilityService : AccessibilityService() {

    private lateinit var coordinator: ClashCoordinator
    private val mainHandler = Handler(Looper.getMainLooper())
    private val busy = AtomicBoolean(false)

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
        mainHandler.removeCallbacksAndMessages(null)
        busy.set(false)
        if (instance === this) instance = null
        if (::coordinator.isInitialized) {
            coordinator.onAutoPlayRequested = null
        }
        super.onDestroy()
    }

    private fun performCardDrop(play: RecommendedPlay, vp: ViewportRect) {
        if (!busy.compareAndSet(false, true)) return

        val (cx, cy) = vp.handCardCenterScreen(play.handIndex)
        val (tx, ty) = vp.tileCenterScreen(play.tileX, play.tileY)
        val jitter = 6f
        val sx = cx + (Random.nextFloat() * 2f - 1f) * jitter
        val sy = cy + (Random.nextFloat() * 2f - 1f) * jitter
        val ex = tx + (Random.nextFloat() * 2f - 1f) * jitter
        val ey = ty + (Random.nextFloat() * 2f - 1f) * jitter

        val tapCardPath = Path().apply { moveTo(sx, sy) }
        val cardGesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(tapCardPath, 0L, 60L))
            .build()

        val ok1 = dispatchGesture(
            cardGesture,
            object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    mainHandler.postDelayed({
                        val tapTilePath = Path().apply { moveTo(ex, ey) }
                        val tileGesture = GestureDescription.Builder()
                            .addStroke(GestureDescription.StrokeDescription(tapTilePath, 0L, 60L))
                            .build()
                        val ok2 = dispatchGesture(
                            tileGesture,
                            object : GestureResultCallback() {
                                override fun onCompleted(gd: GestureDescription?) {
                                    busy.set(false)
                                }

                                override fun onCancelled(gd: GestureDescription?) {
                                    busy.set(false)
                                }
                            },
                            mainHandler,
                        )
                        if (!ok2) busy.set(false)
                    }, 180L)
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    busy.set(false)
                }
            },
            mainHandler,
        )
        if (!ok1) busy.set(false)
    }

    companion object {
        @Volatile
        var instance: AutoPlayAccessibilityService? = null
            private set
    }
}
