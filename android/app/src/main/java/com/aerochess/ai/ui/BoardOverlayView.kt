package com.aerochess.ai.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import com.aerochess.ai.model.AnalysisSnapshot
import com.aerochess.ai.model.AppSettings
import com.aerochess.ai.model.ArrowStyle
import com.aerochess.ai.model.BoardBounds
import com.aerochess.ai.model.EngineLine
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

class BoardOverlayView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    var boardBounds: BoardBounds = BoardBounds()
        set(value) {
            field = value
            invalidate()
        }

    var snapshot: AnalysisSnapshot = AnalysisSnapshot()
        set(value) {
            field = value
            invalidate()
        }

    var settings: AppSettings = AppSettings()
        set(value) {
            field = value
            invalidate()
        }

    var maxArrows: Int = 3
        set(value) {
            field = value
            invalidate()
        }

    var stealthHidden: Boolean = false
        set(value) {
            field = value
            invalidate()
        }

    var showCalibrationGrid: Boolean = false
        set(value) {
            field = value
            invalidate()
        }

    private val primaryColors = intArrayOf(
        Color.parseColor("#22C55E"), // Best line
        Color.parseColor("#D9A441"), // Alt 1
        Color.parseColor("#38BDF8"), // Alt 2
        Color.parseColor("#A78BFA"), // Alt 3
        Color.parseColor("#94A3B8")  // Alt 4
    )

    private val arrowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    private val headPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
    }

    private val threatPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.parseColor("#EF4444")
        strokeCap = Paint.Cap.ROUND
        pathEffect = DashPathEffect(floatArrayOf(18f, 12f), 0f)
    }

    private val gridPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.parseColor("#D9A441")
        strokeWidth = 2.5f
    }

    private val badgeBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
    }

    private val badgeTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textAlign = Paint.Align.CENTER
        isFakeBoldText = true
    }

    private val evalBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#181A1F")
    }

    private val evalWhitePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#ECEAE4")
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (stealthHidden) return

        val b = boardBounds
        val sqSize = b.width / 8f

        if (showCalibrationGrid) {
            canvas.drawRect(b.left, b.top, b.right, b.bottom, gridPaint)
            val subPaint = Paint(gridPaint).apply {
                alpha = 110
                strokeWidth = 1.4f
            }
            for (i in 1..7) {
                val x = b.left + i * sqSize
                val y = b.top + i * (b.height / 8f)
                canvas.drawLine(x, b.top, x, b.bottom, subPaint)
                canvas.drawLine(b.left, y, b.right, y, subPaint)
            }
        }

        if (settings.invisibleVibrationMode) return

        // Eval Bar along the left edge of the calibrated board
        if (settings.showEvalBar && snapshot.lines.isNotEmpty()) {
            drawEvalBar(canvas, b)
        }

        // Opponent Threat Arrow (pv[1])
        if (settings.showThreatArrow && snapshot.threatMoveUci.length >= 4) {
            drawThreatArrow(canvas, b, snapshot.threatMoveUci, sqSize)
        }

        // Engine Lines Arrows
        val linesToDraw = snapshot.lines.take(maxArrows.coerceAtLeast(1))
        for (idx in linesToDraw.indices.reversed()) {
            val line = linesToDraw[idx]
            val uci = line.bestUci
            if (uci.length < 4) continue
            drawMoveArrow(canvas, b, line, uci, idx, sqSize)
        }

        // Destination Move Badge (!! / ?? / 📖 / TB)
        val badge = snapshot.badge
        if (settings.showBadges && badge != null && snapshot.bestMoveUci.length >= 4) {
            val destSq = snapshot.bestMoveUci.substring(2, 4)
            val center = b.squareCenter(destSq)
            if (center != null) {
                val radius = (sqSize * 0.22f).coerceIn(14f, 26f)
                val cx = center.first + sqSize * 0.28f
                val cy = center.second - sqSize * 0.28f
                badgeBgPaint.color = badge.colorHex
                canvas.drawCircle(cx, cy, radius, badgeBgPaint)
                badgeTextPaint.textSize = radius * 1.05f
                val textY = cy - (badgeTextPaint.descent() + badgeTextPaint.ascent()) / 2f
                canvas.drawText(badge.symbol, cx, textY, badgeTextPaint)
            }
        }
    }

    private fun drawEvalBar(canvas: Canvas, b: BoardBounds) {
        val barWidth = (b.width * 0.022f).coerceIn(10f, 18f)
        val barLeft = (b.left - barWidth - 6f).coerceAtLeast(4f)
        val rect = RectF(barLeft, b.top, barLeft + barWidth, b.bottom)
        canvas.drawRoundRect(rect, 4f, 4f, evalBgPaint)

        val whitePct = (snapshot.whiteWinPct / 100.0).toFloat().coerceIn(0.04f, 0.96f)
        val whiteHeight = b.height * whitePct
        val whiteRect = if (!b.flipped) {
            RectF(barLeft, b.bottom - whiteHeight, barLeft + barWidth, b.bottom)
        } else {
            RectF(barLeft, b.top, barLeft + barWidth, b.top + whiteHeight)
        }
        canvas.drawRoundRect(whiteRect, 4f, 4f, evalWhitePaint)
    }

    private fun drawThreatArrow(canvas: Canvas, b: BoardBounds, uci: String, sqSize: Float) {
        val p1 = b.squareCenter(uci.substring(0, 2)) ?: return
        val p2 = b.squareCenter(uci.substring(2, 4)) ?: return
        threatPaint.strokeWidth = (sqSize * 0.11f).coerceIn(5f, 11f)
        canvas.drawLine(p1.first, p1.second, p2.first, p2.second, threatPaint)
        headPaint.color = Color.parseColor("#EF4444")
        headPaint.alpha = 210
        drawArrowHead(canvas, p1.first, p1.second, p2.first, p2.second, sqSize * 0.28f)
    }

    private fun drawMoveArrow(
        canvas: Canvas,
        b: BoardBounds,
        line: EngineLine,
        uci: String,
        idx: Int,
        sqSize: Float
    ) {
        val p1 = b.squareCenter(uci.substring(0, 2)) ?: return
        val p2 = b.squareCenter(uci.substring(2, 4)) ?: return

        val baseColor = primaryColors[idx.coerceAtMost(primaryColors.lastIndex)]
        val alpha = when {
            idx == 0 -> 235
            idx == 1 -> 170
            else -> 125
        }
        val strokeW = when (settings.arrowStyle) {
            ArrowStyle.MINIMAL -> (sqSize * 0.09f).coerceIn(4f, 9f)
            else -> if (idx == 0) (sqSize * 0.16f).coerceIn(7f, 16f) else (sqSize * 0.11f).coerceIn(5f, 12f)
        }

        val dx = p2.first - p1.first
        val dy = p2.second - p1.second
        val len = sqrt(dx * dx + dy * dy).coerceAtLeast(1f)
        val headLen = sqSize * 0.34f
        val endX = p2.first - (dx / len) * (headLen * 0.55f)
        val endY = p2.second - (dy / len) * (headLen * 0.55f)

        val isCurved = settings.arrowStyle == ArrowStyle.CURVED ||
            (settings.arrowStyle == ArrowStyle.NEON && isKnightJump(uci))

        if (settings.arrowStyle == ArrowStyle.NEON || settings.tiktokMode) {
            glowPaint.color = baseColor
            glowPaint.alpha = (alpha * 0.35f).toInt()
            glowPaint.strokeWidth = strokeW * 2.1f
            drawSegment(canvas, p1.first, p1.second, endX, endY, isCurved, glowPaint)
        }

        arrowPaint.color = baseColor
        arrowPaint.alpha = alpha
        arrowPaint.strokeWidth = strokeW
        drawSegment(canvas, p1.first, p1.second, endX, endY, isCurved, arrowPaint)

        headPaint.color = baseColor
        headPaint.alpha = alpha
        val headFromX = if (isCurved) (p1.first + p2.first) * 0.5f else p1.first
        val headFromY = if (isCurved) (p1.second + p2.second) * 0.5f else p1.second
        drawArrowHead(canvas, headFromX, headFromY, p2.first, p2.second, headLen)
    }

    private fun drawSegment(
        canvas: Canvas,
        x1: Float,
        y1: Float,
        x2: Float,
        y2: Float,
        curved: Boolean,
        paint: Paint
    ) {
        if (!curved) {
            canvas.drawLine(x1, y1, x2, y2, paint)
            return
        }
        val midX = (x1 + x2) * 0.5f
        val midY = (y1 + y2) * 0.5f
        val nx = -(y2 - y1) * 0.22f
        val ny = (x2 - x1) * 0.22f
        val path = Path().apply {
            moveTo(x1, y1)
            quadTo(midX + nx, midY + ny, x2, y2)
        }
        canvas.drawPath(path, paint)
    }

    private fun drawArrowHead(
        canvas: Canvas,
        fromX: Float,
        fromY: Float,
        toX: Float,
        toY: Float,
        headLen: Float
    ) {
        val angle = atan2((toY - fromY).toDouble(), (toX - fromX).toDouble())
        val spread = 0.52
        val xA = toX - headLen * cos(angle - spread).toFloat()
        val yA = toY - headLen * sin(angle - spread).toFloat()
        val xB = toX - headLen * cos(angle + spread).toFloat()
        val yB = toY - headLen * sin(angle + spread).toFloat()

        val path = Path().apply {
            moveTo(toX, toY)
            lineTo(xA, yA)
            lineTo(xB, yB)
            close()
        }
        canvas.drawPath(path, headPaint)
    }

    private fun isKnightJump(uci: String): Boolean {
        if (uci.length < 4) return false
        val df = kotlin.math.abs(uci[2] - uci[0])
        val dr = kotlin.math.abs(uci[3] - uci[1])
        return (df == 1 && dr == 2) || (df == 2 && dr == 1)
    }
}
