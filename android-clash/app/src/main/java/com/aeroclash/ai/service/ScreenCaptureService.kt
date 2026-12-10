package com.aeroclash.ai.service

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
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import com.aeroclash.ai.R
import com.aeroclash.ai.ai.OnnxClashDetector
import com.aeroclash.ai.engine.ClashCoordinator
import com.aeroclash.ai.model.ClashConstants
import com.aeroclash.ai.model.ViewportMapper

class ScreenCaptureService : Service() {

    private lateinit var coordinator: ClashCoordinator
    private var projection: MediaProjection? = null
    private var projectionCallback: MediaProjection.Callback? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null
    private var detector: OnnxClashDetector? = null
    private var lastAnalyzedMs = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        coordinator = ClashCoordinator.getInstance(this)
        startForegroundNotif()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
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
        coordinator.onDeckChanged = null
        coordinator.setCaptureRunning(false)
        try {
            projectionCallback?.let { projection?.unregisterCallback(it) }
        } catch (_: Exception) {}
        try { virtualDisplay?.release() } catch (_: Exception) {}
        try { imageReader?.close() } catch (_: Exception) {}
        try { projection?.stop() } catch (_: Exception) {}
        try { detector?.close() } catch (_: Exception) {}
        workerThread?.quitSafely()
        super.onDestroy()
    }

    private fun startForegroundNotif() {
        val channelId = "aeroclash_capture_channel"
        val mgr = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            mgr.createNotificationChannel(
                NotificationChannel(channelId, "AeroClash Сканер экрана", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val notif = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("AeroClash AI")
            .setContentText("Нейросеть анализирует арену на телефоне")
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun getRealScreenSize(): Pair<Int, Int> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val b = wm.maximumWindowMetrics.bounds
            return b.width().coerceAtLeast(720) to b.height().coerceAtLeast(1280)
        }
        val dm = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)
        return dm.widthPixels.coerceAtLeast(720) to dm.heightPixels.coerceAtLeast(1280)
    }

    private fun startProjection(resultCode: Int, data: Intent) {
        val mpMgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val proj = mpMgr.getMediaProjection(resultCode, data)
        projection = proj

        val (screenW, screenH) = getRealScreenSize()
        val capW = (screenW / 2).coerceAtLeast(368)
        val capH = (screenH / 2).coerceAtLeast(652)
        val dpi = resources.displayMetrics.densityDpi

        workerThread = HandlerThread("AeroClashWorker").apply { start() }
        val handler = Handler(workerThread!!.looper)
        workerHandler = handler

        coordinator.publishStatus("Загрузка ИИ...", "Инициализация 5 ONNX-моделей (RoyaleFish 12.7M)")
        handler.post {
            try {
                val det = OnnxClashDetector(applicationContext, coordinator.settings.value.deck)
                detector = det
                coordinator.allCardsCatalog = det.catalog.allCards
                coordinator.onDeckChanged = { newDeck ->
                    handler.post {
                        try {
                            detector?.updateDeck(newDeck)
                        } catch (t: Throwable) {
                            coordinator.publishStatus("Ошибка колоды", t.message ?: "Ошибка", t.message)
                        }
                    }
                }
                coordinator.setCaptureRunning(true)
                coordinator.publishStatus("Готов", "Открой бой в Clash Royale")
            } catch (t: Throwable) {
                coordinator.publishStatus(
                    "Ошибка ИИ",
                    t.message ?: "Не удалось загрузить модели",
                    t.javaClass.simpleName + ": " + (t.message ?: ""),
                )
            }
        }

        // Android 14+ (API 34/35) requires registering MediaProjection.Callback BEFORE createVirtualDisplay
        val cb = object : MediaProjection.Callback() {
            override fun onStop() {
                stopSelf()
            }
        }
        projectionCallback = cb
        proj?.registerCallback(cb, handler)

        imageReader = ImageReader.newInstance(capW, capH, PixelFormat.RGBA_8888, 2).apply {
            setOnImageAvailableListener({ reader ->
                val img = try {
                    reader.acquireLatestImage()
                } catch (_: Exception) {
                    null
                } ?: return@setOnImageAvailableListener
                try {
                    val now = System.currentTimeMillis()
                    if (now - lastAnalyzedMs < 260L) return@setOnImageAvailableListener
                    val det = detector ?: return@setOnImageAvailableListener
                    lastAnalyzedMs = now

                    val plane = img.planes[0]
                    val rowStride = plane.rowStride
                    val pixelStride = plane.pixelStride
                    val rowPad = (rowStride - pixelStride * capW).coerceAtLeast(0)
                    val fullBmp = Bitmap.createBitmap(
                        capW + rowPad / pixelStride,
                        capH,
                        Bitmap.Config.ARGB_8888,
                    )
                    fullBmp.copyPixelsFromBuffer(plane.buffer)

                    val (topTrimCap, botTrimCap) = detectBlackLetterbox(fullBmp, capW, capH)
                    val vpCap = ViewportMapper.compute(
                        capW,
                        capH,
                        coordinator.settings.value.verticalOffsetRatio,
                        topTrimCap,
                        botTrimCap,
                    )
                    val cropped = Bitmap.createBitmap(
                        fullBmp,
                        vpCap.left.coerceIn(0, capW - 1),
                        vpCap.top.coerceIn(0, capH - 1),
                        vpCap.width.coerceIn(1, capW - vpCap.left),
                        vpCap.height.coerceIn(1, capH - vpCap.top),
                    )
                    fullBmp.recycle()

                    val scaled = Bitmap.createScaledBitmap(
                        cropped,
                        ClashConstants.SCREENSHOT_WIDTH,
                        ClashConstants.SCREENSHOT_HEIGHT,
                        true,
                    )
                    if (cropped !== scaled) cropped.recycle()

                    val cfg = coordinator.settings.value
                    val snap = det.analyzeBitmap(scaled, cfg.playThreshold, cfg.useNeuralPolicy)
                    scaled.recycle()

                    val topTrimScreen = (topTrimCap * screenH / capH)
                    val botTrimScreen = (botTrimCap * screenH / capH)
                    val screenVp = ViewportMapper.compute(
                        screenW,
                        screenH,
                        coordinator.settings.value.verticalOffsetRatio,
                        topTrimScreen,
                        botTrimScreen,
                    )
                    coordinator.publishSnapshot(snap, screenVp)
                } catch (t: Throwable) {
                    coordinator.publishStatus(
                        "Ошибка кадра",
                        t.message ?: "Ошибка распознавания",
                        t.javaClass.simpleName + ": " + (t.message ?: ""),
                    )
                } finally {
                    img.close()
                }
            }, handler)
        }

        virtualDisplay = proj?.createVirtualDisplay(
            "AeroClashDisplay",
            capW,
            capH,
            dpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader?.surface,
            null,
            handler,
        )
    }

    private fun detectBlackLetterbox(bmp: Bitmap, w: Int, h: Int): Pair<Int, Int> {
        val maxTrim = (h * 0.14f).toInt()
        val xs = intArrayOf(w / 5, w / 2, (w * 4) / 5)
        var topTrim = 0
        for (y in 0 until maxTrim) {
            if (!isRowBlack(bmp, y, xs)) break
            topTrim = y + 1
        }
        var botTrim = 0
        for (y in (h - 1) downTo (h - maxTrim).coerceAtLeast(0)) {
            if (!isRowBlack(bmp, y, xs)) break
            botTrim = h - y
        }
        return topTrim to botTrim
    }

    private fun isRowBlack(bmp: Bitmap, y: Int, xs: IntArray): Boolean {
        for (x in xs) {
            val px = bmp.getPixel(x, y)
            val r = (px shr 16) and 0xFF
            val g = (px shr 8) and 0xFF
            val b = px and 0xFF
            if (r > 12 || g > 12 || b > 12) return false
        }
        return true
    }

    companion object {
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_DATA_INTENT = "data_intent"
        const val ACTION_STOP = "com.aeroclash.ai.STOP_CAPTURE"
        private const val NOTIF_ID = 4102
    }
}
