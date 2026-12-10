package com.aerochess.ai.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import com.aerochess.ai.MainActivity
import com.aerochess.ai.R
import com.aerochess.ai.engine.EngineCoordinator
import com.aerochess.ai.model.BoardBounds
import com.aerochess.ai.ui.BoardOverlayView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.sqrt

class OverlayService : Service(), SensorEventListener {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var coordinator: EngineCoordinator
    private lateinit var windowManager: WindowManager
    private var sensorManager: SensorManager? = null

    private var canvasView: BoardOverlayView? = null
    private var canvasParams: WindowManager.LayoutParams? = null

    private var pillView: LinearLayout? = null
    private var pillParams: WindowManager.LayoutParams? = null
    private var pillStatusText: TextView? = null
    private var pillAutoBtn: TextView? = null
    private var pillHideBtn: TextView? = null

    private var calibratorView: View? = null
    private var calibratorParams: WindowManager.LayoutParams? = null

    private var lastShakeTimeMs = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        coordinator = EngineCoordinator.getInstance(this)
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        sensorManager = getSystemService(Context.SENSOR_SERVICE) as? SensorManager

        startForegroundNotification()
        createOverlayCanvas()
        createFloatingPill()
        registerShakeDetector()
        coordinator.setOverlayRunning(true)

        scope.launch {
            coordinator.analysis.collectLatest { snap ->
                canvasView?.snapshot = snap
                val best = snap.bestMoveSan.ifBlank { snap.bestMoveUci.ifBlank { "--" } }
                val hidden = coordinator.stealthHidden.value
                pillStatusText?.text = if (hidden) "Скрыто" else "${snap.evalDisplay} · $best"
            }
        }
        scope.launch {
            coordinator.settings.collectLatest { cfg ->
                canvasView?.settings = cfg
                applyFlagSecure(cfg.flagSecure)
                pillAutoBtn?.text = if (cfg.autoplayEnabled) "Авто: ВКЛ" else "Авто: ВЫКЛ"
                pillAutoBtn?.setTextColor(
                    if (cfg.autoplayEnabled) Color.parseColor("#22C55E") else Color.parseColor("#8E939E")
                )
            }
        }
        scope.launch {
            coordinator.capabilities.collectLatest { caps ->
                canvasView?.maxArrows = caps.maxArrows
            }
        }
        scope.launch {
            coordinator.bounds.collectLatest { b ->
                canvasView?.boardBounds = b
            }
        }
        scope.launch {
            coordinator.stealthHidden.collectLatest { hidden ->
                canvasView?.stealthHidden = hidden
                pillHideBtn?.text = if (hidden) "Показать" else "Скрыть"
                val snap = coordinator.analysis.value
                val best = snap.bestMoveSan.ifBlank { "--" }
                pillStatusText?.text = if (hidden) "Скрыто" else "${snap.evalDisplay} · $best"
            }
        }
        scope.launch {
            coordinator.calibrating.collectLatest { active ->
                if (active) showCalibrator() else hideCalibrator()
                canvasView?.showCalibrationGrid = active
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> stopSelf()
            ACTION_TOGGLE_CALIBRATE -> coordinator.setCalibrating(!coordinator.calibrating.value)
        }
        return START_STICKY
    }

    override fun onDestroy() {
        coordinator.setOverlayRunning(false)
        coordinator.setCalibrating(false)
        sensorManager?.unregisterListener(this)
        removeSafe(canvasView)
        removeSafe(pillView)
        removeSafe(calibratorView)
        scope.cancel()
        super.onDestroy()
    }

    private fun startForegroundNotification() {
        val channelId = "aerochess_overlay_channel"
        val mgr = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                channelId,
                "AeroChess Оверлей",
                NotificationManager.IMPORTANCE_LOW
            )
            mgr.createNotificationChannel(ch)
        }
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        val notif: Notification = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("AeroChess AI активен")
            .setContentText("Оверлей анализа доски запущен")
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun createOverlayCanvas() {
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            flags,
            PixelFormat.TRANSLUCENT
        )
        val view = BoardOverlayView(this).apply {
            boardBounds = coordinator.bounds.value
            settings = coordinator.settings.value
            maxArrows = coordinator.capabilities.value.maxArrows
        }
        canvasView = view
        canvasParams = params
        windowManager.addView(view, params)
    }

    private fun applyFlagSecure(secure: Boolean) {
        val v = canvasView ?: return
        val p = canvasParams ?: return
        val desired = if (secure) {
            p.flags or WindowManager.LayoutParams.FLAG_SECURE
        } else {
            p.flags and WindowManager.LayoutParams.FLAG_SECURE.inv()
        }
        if (desired != p.flags) {
            p.flags = desired
            try {
                windowManager.updateViewLayout(v, p)
            } catch (_: Exception) {}
        }
    }

    private fun createFloatingPill() {
        val dp = resources.displayMetrics.density
        val bg = GradientDrawable().apply {
            setColor(Color.parseColor("#E6181A1F"))
            cornerRadius = 18 * dp
            setStroke((1 * dp).toInt(), Color.parseColor("#2A2D36"))
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            background = bg
            gravity = Gravity.CENTER_VERTICAL
            setPadding((12 * dp).toInt(), (7 * dp).toInt(), (10 * dp).toInt(), (7 * dp).toInt())
        }

        val statusTv = TextView(this).apply {
            text = "0.0 · --"
            textSize = 13f
            setTextColor(Color.parseColor("#ECEAE4"))
            isSingleLine = true
            setPadding(0, 0, (10 * dp).toInt(), 0)
        }

        val autoTv = TextView(this).apply {
            text = "Авто: ВЫКЛ"
            textSize = 12f
            setTextColor(Color.parseColor("#8E939E"))
            setPadding((8 * dp).toInt(), (4 * dp).toInt(), (8 * dp).toInt(), (4 * dp).toInt())
            setOnClickListener {
                if (!coordinator.capabilities.value.liveAutoPlay) {
                    statusTv.text = "Нужен Pro"
                    return@setOnClickListener
                }
                coordinator.updateSettings { it.copy(autoplayEnabled = !it.autoplayEnabled) }
            }
        }

        val calTv = TextView(this).apply {
            text = "Рамка"
            textSize = 12f
            setTextColor(Color.parseColor("#D9A441"))
            setPadding((8 * dp).toInt(), (4 * dp).toInt(), (8 * dp).toInt(), (4 * dp).toInt())
            setOnClickListener {
                coordinator.setCalibrating(!coordinator.calibrating.value)
            }
        }

        val hideTv = TextView(this).apply {
            text = "Скрыть"
            textSize = 12f
            setTextColor(Color.parseColor("#ECEAE4"))
            setPadding((8 * dp).toInt(), (4 * dp).toInt(), (6 * dp).toInt(), (4 * dp).toInt())
            setOnClickListener {
                coordinator.toggleStealthHidden()
            }
        }

        val closeTv = TextView(this).apply {
            text = "✕"
            textSize = 13f
            setTextColor(Color.parseColor("#EF4444"))
            setPadding((8 * dp).toInt(), (4 * dp).toInt(), (4 * dp).toInt(), (4 * dp).toInt())
            setOnClickListener { stopSelf() }
        }

        container.addView(statusTv)
        container.addView(autoTv)
        container.addView(calTv)
        container.addView(hideTv)
        container.addView(closeTv)

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (24 * dp).toInt()
            y = (110 * dp).toInt()
        }

        var startX = 0
        var startY = 0
        var touchX = 0f
        var touchY = 0f
        statusTv.setOnTouchListener { _, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    startX = params.x
                    startY = params.y
                    touchX = ev.rawX
                    touchY = ev.rawY
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    params.x = startX + (ev.rawX - touchX).toInt()
                    params.y = startY + (ev.rawY - touchY).toInt()
                    windowManager.updateViewLayout(container, params)
                    true
                }
                else -> false
            }
        }

        pillView = container
        pillParams = params
        pillStatusText = statusTv
        pillAutoBtn = autoTv
        pillHideBtn = hideTv
        windowManager.addView(container, params)
    }

    private fun showCalibrator() {
        if (calibratorView != null) return
        val b = coordinator.bounds.value
        val dp = resources.displayMetrics.density

        val boxBg = GradientDrawable().apply {
            setColor(Color.parseColor("#26D9A441"))
            setStroke((2 * dp).toInt(), Color.parseColor("#D9A441"))
        }

        val frame = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = boxBg
            gravity = Gravity.BOTTOM or Gravity.END
        }

        val hint = TextView(this).apply {
            text = "Перетащи по доске · Угол = размер · Готово"
            textSize = 11f
            setTextColor(Color.parseColor("#111214"))
            setBackgroundColor(Color.parseColor("#D9A441"))
            setPadding((8 * dp).toInt(), (4 * dp).toInt(), (8 * dp).toInt(), (4 * dp).toInt())
            setOnClickListener { coordinator.setCalibrating(false) }
        }
        frame.addView(hint)

        val params = WindowManager.LayoutParams(
            b.width.toInt(),
            b.height.toInt(),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = b.left.toInt()
            y = b.top.toInt()
        }

        var initX = 0
        var initY = 0
        var initW = 0
        var initH = 0
        var downX = 0f
        var downY = 0f
        var resizing = false

        frame.setOnTouchListener { _, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    initX = params.x
                    initY = params.y
                    initW = params.width
                    initH = params.height
                    downX = ev.rawX
                    downY = ev.rawY
                    resizing = ev.x > initW * 0.72f && ev.y > initH * 0.72f
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (ev.rawX - downX).toInt()
                    val dy = (ev.rawY - downY).toInt()
                    if (resizing) {
                        val nextSize = (initW + dx).coerceIn(280, resources.displayMetrics.widthPixels)
                        params.width = nextSize
                        params.height = nextSize
                    } else {
                        params.x = (initX + dx).coerceAtLeast(0)
                        params.y = (initY + dy).coerceAtLeast(0)
                    }
                    windowManager.updateViewLayout(frame, params)
                    coordinator.updateBounds(
                        BoardBounds(
                            left = params.x.toFloat(),
                            top = params.y.toFloat(),
                            right = (params.x + params.width).toFloat(),
                            bottom = (params.y + params.height).toFloat(),
                            flipped = coordinator.bounds.value.flipped
                        )
                    )
                    true
                }
                else -> false
            }
        }

        calibratorView = frame
        calibratorParams = params
        windowManager.addView(frame, params)
    }

    private fun hideCalibrator() {
        removeSafe(calibratorView)
        calibratorView = null
        calibratorParams = null
    }

    private fun registerShakeDetector() {
        val accel = sensorManager?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return
        sensorManager?.registerListener(this, accel, SensorManager.SENSOR_DELAY_UI)
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (event == null) return
        if (!coordinator.settings.value.shakeToHide || !coordinator.capabilities.value.shakeToHide) return
        val x = event.values[0] / SensorManager.GRAVITY_EARTH
        val y = event.values[1] / SensorManager.GRAVITY_EARTH
        val z = event.values[2] / SensorManager.GRAVITY_EARTH
        val gForce = sqrt((x * x + y * y + z * z).toDouble())
        if (gForce > 2.35) {
            val now = System.currentTimeMillis()
            if (now - lastShakeTimeMs > 1200L) {
                lastShakeTimeMs = now
                coordinator.toggleStealthHidden()
            }
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

    private fun removeSafe(view: View?) {
        if (view != null) {
            try {
                windowManager.removeView(view)
            } catch (_: Exception) {}
        }
    }

    companion object {
        private const val NOTIF_ID = 4102
        const val ACTION_STOP = "com.aerochess.ai.OVERLAY_STOP"
        const val ACTION_TOGGLE_CALIBRATE = "com.aerochess.ai.OVERLAY_CALIBRATE"
    }
}
