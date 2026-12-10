package com.aerochess.ai.service

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.aerochess.ai.R
import com.aerochess.ai.chess.ChessRules
import com.aerochess.ai.engine.EngineCoordinator
import kotlin.math.abs

class BoardCaptureService : Service() {

    private lateinit var coordinator: EngineCoordinator
    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null

    private var baselineSignatures: DoubleArray? = null
    private var pendingSignatures: DoubleArray? = null
    private var lastFrameMs = 0L
    private var forceManualSample = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        coordinator = EngineCoordinator.getInstance(this)
        startForegroundNotif()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_MANUAL_SCAN -> {
                forceManualSample = true
                return START_STICKY
            }
            ACTION_RESET_BASELINE -> {
                baselineSignatures = null
                pendingSignatures = null
                return START_STICKY
            }
        }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        @Suppress("DEPRECATION")
        val data: Intent? = intent?.getParcelableExtra(EXTRA_DATA_INTENT)
        if (resultCode == Activity.RESULT_OK && data != null) {
            startProjection(resultCode, data)
        }
        return START_STICKY
    }

    override fun onDestroy() {
        coordinator.setCaptureRunning(false)
        try { virtualDisplay?.release() } catch (_: Exception) {}
        try { imageReader?.close() } catch (_: Exception) {}
        try { projection?.stop() } catch (_: Exception) {}
        workerThread?.quitSafely()
        super.onDestroy()
    }

    private fun startForegroundNotif() {
        val channelId = "aerochess_capture_channel"
        val mgr = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            mgr.createNotificationChannel(
                NotificationChannel(channelId, "AeroChess Сканер доски", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val notif = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("AeroChess Сканер экрана")
            .setContentText("Считывание ходов в реальном времени")
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun startProjection(resultCode: Int, data: Intent) {
        val mpMgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projection = mpMgr.getMediaProjection(resultCode, data)

        val dm = resources.displayMetrics
        val width = dm.widthPixels.coerceAtLeast(720)
        val height = dm.heightPixels.coerceAtLeast(1280)
        val dpi = dm.densityDpi

        workerThread = HandlerThread("AeroCaptureThread").apply { start() }
        workerHandler = Handler(workerThread!!.looper)

        imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2).apply {
            setOnImageAvailableListener({ reader ->
                val img = try { reader.acquireLatestImage() } catch (_: Exception) { null } ?: return@setOnImageAvailableListener
                try {
                    val now = System.currentTimeMillis()
                    if (now - lastFrameMs < 380L && !forceManualSample) return@setOnImageAvailableListener
                    lastFrameMs = now

                    val autoAllowed = coordinator.capabilities.value.autoScanOverlay &&
                        coordinator.settings.value.autoScanOverlay
                    if (!autoAllowed && !forceManualSample) return@setOnImageAvailableListener
                    forceManualSample = false

                    val plane = img.planes[0]
                    val rowStride = plane.rowStride
                    val pixelStride = plane.pixelStride
                    val rowPadding = rowStride - pixelStride * img.width
                    val fullBmp = Bitmap.createBitmap(
                        img.width + rowPadding / pixelStride,
                        img.height,
                        Bitmap.Config.ARGB_8888
                    )
                    fullBmp.copyPixelsFromBuffer(plane.buffer)
                    processCapturedBitmap(fullBmp)
                    fullBmp.recycle()
                } catch (_: Exception) {
                } finally {
                    img.close()
                }
            }, workerHandler)
        }

        virtualDisplay = projection?.createVirtualDisplay(
            "AeroChessCapture",
            width,
            height,
            dpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader?.surface,
            null,
            workerHandler
        )
        coordinator.setCaptureRunning(true)
    }

    private fun processCapturedBitmap(bitmap: Bitmap) {
        val bounds = coordinator.bounds.value
        val left = bounds.left.toInt().coerceIn(0, bitmap.width - 8)
        val top = bounds.top.toInt().coerceIn(0, bitmap.height - 8)
        val w = bounds.width.toInt().coerceIn(8, bitmap.width - left)
        val h = bounds.height.toInt().coerceIn(8, bitmap.height - top)

        val sqW = w / 8f
        val sqH = h / 8f
        val sigs = DoubleArray(64)

        for (row in 0..7) {
            for (col in 0..7) {
                val x0 = (left + col * sqW + sqW * 0.25f).toInt().coerceIn(0, bitmap.width - 1)
                val y0 = (top + row * sqH + sqH * 0.25f).toInt().coerceIn(0, bitmap.height - 1)
                val x1 = (left + col * sqW + sqW * 0.75f).toInt().coerceIn(x0 + 1, bitmap.width)
                val y1 = (top + row * sqH + sqH * 0.75f).toInt().coerceIn(y0 + 1, bitmap.height)

                var sumLuma = 0.0
                var sumChroma = 0.0
                var count = 0
                val stepX = ((x1 - x0) / 4).coerceAtLeast(1)
                val stepY = ((y1 - y0) / 4).coerceAtLeast(1)
                var py = y0
                while (py < y1) {
                    var px = x0
                    while (px < x1) {
                        val c = bitmap.getPixel(px, py)
                        val r = (c shr 16) and 0xFF
                        val g = (c shr 8) and 0xFF
                        val b = c and 0xFF
                        sumLuma += 0.299 * r + 0.587 * g + 0.114 * b
                        sumChroma += abs(r - b)
                        count++
                        px += stepX
                    }
                    py += stepY
                }
                val file = if (bounds.flipped) 7 - col else col
                val rank = if (bounds.flipped) row else 7 - row
                val boardIdx = (7 - rank) * 8 + file
                sigs[boardIdx] = (sumLuma + sumChroma * 0.35) / count.coerceAtLeast(1)
            }
        }

        val prev = baselineSignatures
        if (prev == null) {
            baselineSignatures = sigs
            return
        }

        // Require 2 consecutive stable readings before confirming move
        val changed = mutableSetOf<String>()
        for (i in 0..63) {
            if (abs(sigs[i] - prev[i]) > 14.0) {
                changed.add(ChessRules.indexToSquare(i))
            }
        }
        if (changed.size in 2..4) {
            val prevPending = pendingSignatures
            if (prevPending == null) {
                pendingSignatures = sigs
                return
            }
            val stillDifferent = (0..63).all { abs(sigs[it] - prevPending[it]) < 6.0 }
            if (stillDifferent) {
                val curFen = coordinator.analysis.value.fen.ifBlank { ChessRules.START_FEN }
                val matchedUci = ChessRules.matchMoveFromChangedSquares(curFen, changed)
                if (matchedUci != null) {
                    val nextFen = ChessRules.applyUciMove(curFen, matchedUci)
                    if (nextFen != null) {
                        baselineSignatures = sigs
                        pendingSignatures = null
                        coordinator.analyzePosition(
                            fen = nextFen,
                            isWebViewContext = false,
                            clockSec = null,
                            lastPlayedUci = matchedUci
                        )
                    }
                }
            } else {
                pendingSignatures = sigs
            }
        } else {
            pendingSignatures = null
        }
    }

    companion object {
        private const val NOTIF_ID = 4103
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_DATA_INTENT = "data_intent"
        const val ACTION_STOP = "com.aerochess.ai.CAPTURE_STOP"
        const val ACTION_MANUAL_SCAN = "com.aerochess.ai.CAPTURE_MANUAL_SCAN"
        const val ACTION_RESET_BASELINE = "com.aerochess.ai.CAPTURE_RESET"
    }
}
