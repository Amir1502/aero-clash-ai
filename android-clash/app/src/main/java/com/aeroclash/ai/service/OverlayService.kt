package com.aeroclash.ai.service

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
import android.os.Build
import android.os.IBinder
import android.util.DisplayMetrics
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import com.aeroclash.ai.MainActivity
import com.aeroclash.ai.R
import com.aeroclash.ai.engine.ClashCoordinator
import com.aeroclash.ai.model.CardNamesRu
import com.aeroclash.ai.ui.ArenaOverlayView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlin.math.abs

class OverlayService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var coordinator: ClashCoordinator
    private lateinit var windowManager: WindowManager

    private var arenaView: ArenaOverlayView? = null
    private var hudBg: GradientDrawable? = null
    private var pillView: LinearLayout? = null
    private var pillParams: WindowManager.LayoutParams? = null
    private var pillStatus: TextView? = null
    private var pillAdvice: TextView? = null
    private var pillOpp: TextView? = null
    private var pillModeBtn: TextView? = null
    private var pillZonesBtn: TextView? = null
    private var pillHideBtn: TextView? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        coordinator = ClashCoordinator.getInstance(this)
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager

        val (realW, realH) = getRealScreenSize()
        coordinator.updateScreenSize(realW, realH)

        startForegroundNotif()
        createArenaCanvas()
        createFloatingHud(realW)
        coordinator.setOverlayRunning(true)

        scope.launch {
            coordinator.snapshot.collectLatest { snap ->
                arenaView?.snapshot = snap
                val hidden = coordinator.overlayHidden.value
                val borderHex = when {
                    snap.errorText != null -> "#EF4444"
                    snap.inBattle -> "#22C55E"
                    else -> "#38BDF8"
                }
                hudBg?.setStroke(3, Color.parseColor(borderHex))

                pillStatus?.text = when {
                    hidden -> "СКРЫТО"
                    snap.errorText != null -> "● ОШИБКА"
                    snap.inBattle -> "● БОЙ · ${snap.elixir} эл. · ${snap.inferenceMs}мс"
                    else -> "● ${snap.statusText.uppercase()}"
                }
                pillStatus?.setTextColor(Color.parseColor(borderHex))

                val needAccess = !coordinator.settings.value.advisorOnly && AutoPlayAccessibilityService.instance == null
                pillAdvice?.text = when {
                    hidden -> "Нажми «Показать», чтобы вернуть стрелки"
                    snap.errorText != null -> snap.errorText
                    needAccess -> "Включи «AeroClash AI Автоход» в Спец. возможностях!"
                    else -> snap.hintText
                }
                pillAdvice?.setTextColor(
                    if (snap.errorText != null) Color.parseColor("#FCA5A5") else Color.WHITE
                )

                if (snap.inBattle && snap.opponentSeenCards.isNotEmpty() && !hidden) {
                    val oppList = snap.opponentSeenCards.take(4).joinToString(", ") { CardNamesRu.of(it) }
                    pillOpp?.visibility = View.VISIBLE
                    pillOpp?.text = "У врага (${snap.opponentSeenCards.size}): $oppList"
                } else {
                    pillOpp?.visibility = View.GONE
                }
            }
        }
        scope.launch {
            coordinator.settings.collectLatest { cfg ->
                arenaView?.settings = cfg
                pillModeBtn?.text = if (cfg.advisorOnly) "Подсказки" else "Авто"
                pillModeBtn?.setTextColor(
                    if (cfg.advisorOnly) Color.parseColor("#38BDF8") else Color.parseColor("#22C55E")
                )
                pillZonesBtn?.setTextColor(
                    if (cfg.showDebugZones) Color.parseColor("#FACC15") else Color.parseColor("#94A3B8")
                )
            }
        }
        scope.launch {
            coordinator.viewport.collectLatest { vp ->
                arenaView?.viewport = vp
            }
        }
        scope.launch {
            coordinator.overlayHidden.collectLatest { hidden ->
                arenaView?.hidden = hidden
                pillHideBtn?.text = if (hidden) "Показать" else "Скрыть"
            }
        }
    }

    private fun getRealScreenSize(): Pair<Int, Int> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val b = windowManager.maximumWindowMetrics.bounds
            return b.width().coerceAtLeast(720) to b.height().coerceAtLeast(1280)
        }
        val dm = DisplayMetrics()
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay.getRealMetrics(dm)
        return dm.widthPixels.coerceAtLeast(720) to dm.heightPixels.coerceAtLeast(1280)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    override fun onDestroy() {
        coordinator.setOverlayRunning(false)
        scope.cancel()
        arenaView?.let { runCatching { windowManager.removeView(it) } }
        pillView?.let { runCatching { windowManager.removeView(it) } }
        super.onDestroy()
    }

    private fun startForegroundNotif() {
        val channelId = "aeroclash_overlay_channel"
        val mgr = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            mgr.createNotificationChannel(
                NotificationChannel(channelId, "AeroClash Оверлей", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val pi = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val notif: Notification = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("AeroClash AI активен")
            .setContentText("Нажмите, чтобы вернуться к настройкам")
            .setContentIntent(pi)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun overlayType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

    private fun createArenaCanvas() {
        val view = ArenaOverlayView(this)
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            params.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        arenaView = view
        windowManager.addView(view, params)
    }

    private fun makeChip(label: String, colorHex: String, onClick: () -> Unit): TextView {
        val chipBg = GradientDrawable().apply {
            setColor(Color.parseColor("#1E293B"))
            cornerRadius = 18f
        }
        return TextView(this).apply {
            text = label
            setTextColor(Color.parseColor(colorHex))
            textSize = 11.5f
            isSingleLine = true
            background = chipBg
            setPadding(16, 7, 16, 7)
            setOnClickListener { onClick() }
        }
    }

    private fun createFloatingHud(screenW: Int) {
        val bg = GradientDrawable().apply {
            setColor(Color.argb(232, 11, 15, 23))
            cornerRadius = 26f
            setStroke(3, Color.parseColor("#38BDF8"))
        }
        hudBg = bg

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = bg
            setPadding(24, 14, 20, 14)
        }

        // Row 1: live status + compact action chips
        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val statusTv = TextView(this).apply {
            text = "● ЗАГРУЗКА..."
            setTextColor(Color.parseColor("#38BDF8"))
            textSize = 11.5f
            setPadding(0, 0, 14, 0)
            isSingleLine = true
        }
        val spacer = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }

        val modeBtn = makeChip("Подсказки", "#38BDF8") { coordinator.toggleAdvisorMode() }
        val zonesBtn = makeChip("Зоны", "#94A3B8") { coordinator.toggleDebugZones() }
        val hideBtn = makeChip("Скрыть", "#CBD5E1") { coordinator.toggleOverlayHidden() }
        val stopBtn = makeChip("✕", "#F87171") {
            startService(Intent(this@OverlayService, ScreenCaptureService::class.java).apply {
                action = ScreenCaptureService.ACTION_STOP
            })
            stopSelf()
        }

        fun addChipWithGap(v: View) {
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = 8 }
            topRow.addView(v, lp)
        }

        topRow.addView(statusTv)
        topRow.addView(spacer)
        addChipWithGap(modeBtn)
        addChipWithGap(zonesBtn)
        addChipWithGap(hideBtn)
        addChipWithGap(stopBtn)

        // Row 2: crystal-clear Russian advice line
        val adviceTv = TextView(this).apply {
            text = "Открой бой в Clash Royale"
            setTextColor(Color.WHITE)
            textSize = 14f
            setPadding(0, 6, 0, 0)
        }

        // Row 3: opponent tracked cards (only visible when detected)
        val oppTv = TextView(this).apply {
            text = ""
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 11f
            setPadding(0, 4, 0, 0)
            visibility = View.GONE
        }

        root.addView(topRow)
        root.addView(adviceTv)
        root.addView(oppTv)

        val hudWidth = (screenW * 0.94f).toInt().coerceAtLeast(620)
        val params = WindowManager.LayoutParams(
            hudWidth,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = 54
        }

        var initX = 0
        var initY = 0
        var touchX = 0f
        var touchY = 0f
        var dragging = false
        root.setOnTouchListener { _: View, ev: MotionEvent ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    initX = params.x
                    initY = params.y
                    touchX = ev.rawX
                    touchY = ev.rawY
                    dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (ev.rawX - touchX).toInt()
                    val dy = (ev.rawY - touchY).toInt()
                    if (abs(dx) > 8 || abs(dy) > 8) {
                        dragging = true
                        params.x = initX + dx
                        params.y = initY + dy
                        windowManager.updateViewLayout(root, params)
                    }
                    true
                }
                MotionEvent.ACTION_UP -> dragging
                else -> false
            }
        }

        pillView = root
        pillParams = params
        pillStatus = statusTv
        pillAdvice = adviceTv
        pillOpp = oppTv
        pillModeBtn = modeBtn
        pillZonesBtn = zonesBtn
        pillHideBtn = hideBtn
        windowManager.addView(root, params)
    }

    companion object {
        const val ACTION_STOP = "com.aeroclash.ai.STOP_OVERLAY"
        private const val NOTIF_ID = 4101
    }
}
