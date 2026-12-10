package com.aeroclash.ai.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.View
import com.aeroclash.ai.model.AppSettings
import com.aeroclash.ai.model.BattleSnapshot
import com.aeroclash.ai.model.CardNamesRu
import com.aeroclash.ai.model.ClashConstants
import com.aeroclash.ai.model.ViewportRect
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin

class ArenaOverlayView(context: Context) : View(context) {

    var snapshot: BattleSnapshot = BattleSnapshot()
        set(value) {
            field = value
            invalidate()
        }

    var settings: AppSettings = AppSettings()
        set(value) {
            field = value
            invalidate()
        }

    var viewport: ViewportRect = ViewportRect(0, 0, 1080, 2400)
        set(value) {
            field = value
            invalidate()
        }

    var hidden: Boolean = false
        set(value) {
            field = value
            invalidate()
        }

    private val cardShadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(220, 8, 12, 20)
        style = Paint.Style.STROKE
        strokeWidth = 12f
    }

    private val cardPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#38BDF8")
        style = Paint.Style.STROKE
        strokeWidth = 6f
    }

    private val badgeFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#38BDF8")
        style = Paint.Style.FILL
    }

    private val badgeTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#06101C")
        textSize = 26f
        isFakeBoldText = true
        textAlign = Paint.Align.CENTER
    }

    private val targetOuterPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(210, 8, 12, 20)
        style = Paint.Style.STROKE
        strokeWidth = 10f
    }

    private val targetPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#22C55E")
        style = Paint.Style.STROKE
        strokeWidth = 5f
    }

    private val targetFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(48, 34, 197, 94)
        style = Paint.Style.FILL
    }

    private val arrowShadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(210, 6, 10, 18)
        style = Paint.Style.STROKE
        strokeWidth = 14f
        strokeCap = Paint.Cap.ROUND
    }

    private val arrowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#38BDF8")
        style = Paint.Style.STROKE
        strokeWidth = 7f
        strokeCap = Paint.Cap.ROUND
    }

    private val arrowHeadPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#38BDF8")
        style = Paint.Style.FILL
    }

    private val enemyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(220, 239, 68, 68)
        style = Paint.Style.STROKE
        strokeWidth = 4f
    }

    private val allyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(200, 34, 197, 94)
        style = Paint.Style.STROKE
        strokeWidth = 3f
    }

    private val unitTagBg = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(190, 11, 15, 23)
        style = Paint.Style.FILL
    }

    private val unitTagText = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#FCA5A5")
        textSize = 22f
        isFakeBoldText = true
        textAlign = Paint.Align.CENTER
    }

    private val labelBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(232, 11, 15, 23)
        style = Paint.Style.FILL
    }

    private val labelStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#38BDF8")
        style = Paint.Style.STROKE
        strokeWidth = 2.5f
    }

    private val labelTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 28f
        isFakeBoldText = true
        textAlign = Paint.Align.CENTER
    }

    private val debugPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(195, 250, 204, 21)
        style = Paint.Style.STROKE
        strokeWidth = 3f
        pathEffect = DashPathEffect(floatArrayOf(14f, 10f), 0f)
    }

    private val debugTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#FACC15")
        textSize = 24f
        isFakeBoldText = true
        textAlign = Paint.Align.LEFT
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (hidden || !settings.showOverlay) return

        val vp = viewport
        if (settings.showDebugZones) {
            drawDebugZones(canvas, vp)
        }

        if (!snapshot.inBattle) return

        if (settings.showUnitBoxes) {
            for (u in snapshot.enemies) {
                val r = vp.tileRectScreen(u.tileX, u.tileY)
                val cx = (r[0] + r[2]) / 2f
                val cy = (r[1] + r[3]) / 2f
                val rad = ((r[2] - r[0]) * 0.55f).coerceAtLeast(16f)
                canvas.drawCircle(cx, cy, rad, enemyPaint)
                val ruName = CardNamesRu.of(u.name)
                val tw = unitTagText.measureText(ruName)
                canvas.drawRoundRect(
                    RectF(cx - tw / 2f - 8f, cy + rad + 2f, cx + tw / 2f + 8f, cy + rad + 28f),
                    8f,
                    8f,
                    unitTagBg,
                )
                canvas.drawText(ruName, cx, cy + rad + 22f, unitTagText)
            }
            for (u in snapshot.allies) {
                val r = vp.tileRectScreen(u.tileX, u.tileY)
                val cx = (r[0] + r[2]) / 2f
                val cy = (r[1] + r[3]) / 2f
                val rad = ((r[2] - r[0]) * 0.5f).coerceAtLeast(14f)
                canvas.drawCircle(cx, cy, rad, allyPaint)
            }
        }

        val rec = snapshot.recommended ?: return
        val cardRect = vp.screenshotBoxToScreen(ClashConstants.CARD_BOXES[rec.handIndex + 1])
        val cardRf = RectF(cardRect[0], cardRect[1], cardRect[2], cardRect[3])
        canvas.drawRoundRect(cardRf, 16f, 16f, cardShadowPaint)
        canvas.drawRoundRect(cardRf, 16f, 16f, cardPaint)

        // Slot badge [1..4] on top-left of recommended card
        val bx = cardRect[0] + 10f
        val by = cardRect[1] + 10f
        canvas.drawCircle(bx, by, 20f, badgeFillPaint)
        canvas.drawText("${rec.handIndex + 1}", bx, by + 9f, badgeTextPaint)

        val tileRect = vp.tileRectScreen(rec.tileX, rec.tileY)
        val ex = (tileRect[0] + tileRect[2]) / 2f
        val ey = (tileRect[1] + tileRect[3]) / 2f
        val ringR = ((tileRect[2] - tileRect[0]) * 0.85f).coerceAtLeast(26f)
        canvas.drawCircle(ex, ey, ringR, targetFillPaint)
        canvas.drawCircle(ex, ey, ringR, targetOuterPaint)
        canvas.drawCircle(ex, ey, ringR, targetPaint)

        // Curved Bezier arrow from card center to target tile center
        val sx = (cardRect[0] + cardRect[2]) / 2f
        val sy = cardRect[1] + 12f
        val ctrlX = (sx + ex) / 2f + if (ex >= sx) -70f else 70f
        val ctrlY = (sy + ey) / 2f
        val curve = Path().apply {
            moveTo(sx, sy)
            quadTo(ctrlX, ctrlY, ex, ey)
        }
        canvas.drawPath(curve, arrowShadowPaint)
        canvas.drawPath(curve, arrowPaint)

        val angle = atan2((ey - ctrlY).toDouble(), (ex - ctrlX).toDouble())
        val headLen = 30.0
        val headAngle = Math.toRadians(28.0)
        val p1x = (ex - headLen * cos(angle - headAngle)).toFloat()
        val p1y = (ey - headLen * sin(angle - headAngle)).toFloat()
        val p2x = (ex - headLen * cos(angle + headAngle)).toFloat()
        val p2y = (ey - headLen * sin(angle + headAngle)).toFloat()
        val headPath = Path().apply {
            moveTo(ex, ey)
            lineTo(p1x, p1y)
            lineTo(p2x, p2y)
            close()
        }
        canvas.drawPath(headPath, arrowHeadPaint)

        val text = "${rec.card.displayNameRu} (${rec.card.cost}) · ${rec.reason}"
        val tw = labelTextPaint.measureText(text)
        val lx = ex.coerceIn(tw / 2f + 24f, width - tw / 2f - 24f)
        val ly = (ey - ringR - 22f).coerceAtLeast(160f)
        val pillRf = RectF(lx - tw / 2f - 18f, ly - 32f, lx + tw / 2f + 18f, ly + 14f)
        canvas.drawRoundRect(pillRf, 14f, 14f, labelBgPaint)
        canvas.drawRoundRect(pillRf, 14f, 14f, labelStrokePaint)
        canvas.drawText(text, lx, ly, labelTextPaint)
    }

    private fun drawDebugZones(canvas: Canvas, vp: ViewportRect) {
        fun box(coords: IntArray, label: String) {
            val r = vp.screenshotBoxToScreen(coords)
            canvas.drawRect(r[0], r[1], r[2], r[3], debugPaint)
            canvas.drawText(label, r[0] + 6f, r[1] + 24f, debugTextPaint)
        }
        box(ClashConstants.TIMER_BOX, "ТАЙМЕР")
        box(ClashConstants.UNIT_VIEW_BOX, "АРЕНА")
        box(ClashConstants.ELIXIR_BOX, "ЭЛИКСИР")
        for (i in 1..4) {
            box(ClashConstants.CARD_BOXES[i], "$i")
        }
    }
}
