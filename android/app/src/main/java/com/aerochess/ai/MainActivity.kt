package com.aerochess.ai

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.SeekBar
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.aerochess.ai.chess.ChessIntelligence
import com.aerochess.ai.chess.ChessRules
import com.aerochess.ai.databinding.ActivityMainBinding
import com.aerochess.ai.engine.EngineCoordinator
import com.aerochess.ai.model.ArrowStyle
import com.aerochess.ai.model.BoardBounds
import com.aerochess.ai.model.HumanEloProfile
import com.aerochess.ai.model.TouchStyle
import com.aerochess.ai.service.AutoPlayAccessibilityService
import com.aerochess.ai.service.BoardCaptureService
import com.aerochess.ai.service.OverlayService
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.random.Random

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private lateinit var coordinator: EngineCoordinator
    private val mainHandler = Handler(Looper.getMainLooper())
    private var webViewBounds: BoardBounds = BoardBounds()
    private var webViewPollingActive = false
    private var suppressUiEvents = false

    private val captureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK && result.data != null) {
            val svcIntent = Intent(this, BoardCaptureService::class.java).apply {
                putExtra(BoardCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(BoardCaptureService.EXTRA_DATA_INTENT, result.data)
            }
            ContextCompat.startForegroundService(this, svcIntent)
        } else {
            toast("Захват экрана отклонён")
        }
    }

    private val notifPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        coordinator = EngineCoordinator.getInstance(this)
        requestNotificationPermissionIfNeeded()

        setupNavigation()
        setupPlayWebView()
        setupOverlayTab()
        setupEngineTab()
        setupAutoPlayTab()
        setupSubscriptionTab()
        observeCoordinator()
    }

    override fun onResume() {
        super.onResume()
        updatePermissionSummary()
    }

    override fun onDestroy() {
        webViewPollingActive = false
        coordinator.webViewAutoMoveCallback = null
        super.onDestroy()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN && coordinator.settings.value.autoplayEnabled) {
            coordinator.panicStop()
            toast("Экстренный стоп: автоход остановлен")
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun setupNavigation() {
        val tabs = listOf(
            binding.navPlay to binding.tabPlay,
            binding.navOverlay to binding.tabOverlay,
            binding.navEngine to binding.tabEngine,
            binding.navAuto to binding.tabAutoPlay,
            binding.navPro to binding.tabPro
        )

        fun selectTab(index: Int) {
            tabs.forEachIndexed { idx, (btn, view) ->
                val active = idx == index
                view.visibility = if (active) View.VISIBLE else View.GONE
                btn.setTextColor(
                    if (active) Color.parseColor("#D9A441") else Color.parseColor("#8E939E")
                )
            }
        }

        tabs.forEachIndexed { idx, (btn, _) ->
            btn.setOnClickListener { selectTab(idx) }
        }
        selectTab(0)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupPlayWebView() {
        val wv = binding.gameWebView
        wv.settings.javaScriptEnabled = true
        wv.settings.domStorageEnabled = true
        wv.settings.cacheMode = WebSettings.LOAD_DEFAULT
        wv.webChromeClient = WebChromeClient()
        wv.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                startWebViewBoardPolling()
            }
        }
        wv.addJavascriptInterface(object {
            @JavascriptInterface
            fun onBoardSnapshot(jsonStr: String) {
                try {
                    val obj = JSONObject(jsonStr)
                    val fen = obj.optString("fen", "")
                    if (fen.isBlank() || !ChessRules.validateFen(fen).valid) return
                    val flipped = obj.optBoolean("flipped", false)
                    val leftRatio = obj.optDouble("left", 0.0).toFloat()
                    val topRatio = obj.optDouble("top", 0.0).toFloat()
                    val widthRatio = obj.optDouble("width", 0.0).toFloat()
                    val heightRatio = obj.optDouble("height", 0.0).toFloat()
                    val clockSec = if (obj.has("clock") && !obj.isNull("clock")) obj.optDouble("clock") else null

                    mainHandler.post {
                        if (widthRatio > 0.05f && heightRatio > 0.05f && wv.width > 0 && wv.height > 0) {
                            val b = BoardBounds(
                                left = leftRatio * wv.width,
                                top = topRatio * wv.height,
                                right = (leftRatio + widthRatio) * wv.width,
                                bottom = (topRatio + heightRatio) * wv.height,
                                flipped = flipped
                            )
                            webViewBounds = b
                            binding.inAppOverlayView.boardBounds = b
                        }
                        coordinator.analyzePosition(fen, isWebViewContext = true, clockSec = clockSec)
                    }
                } catch (_: Exception) {}
            }
        }, "AeroWebBridge")

        coordinator.webViewAutoMoveCallback = { uci, style ->
            dispatchNativeWebViewMove(uci, style)
        }

        binding.btnSiteLichess.setOnClickListener {
            coordinator.updateSettings { it.copy(targetSiteUrl = "https://lichess.org") }
            wv.loadUrl("https://lichess.org")
        }
        binding.btnSiteChessCom.setOnClickListener {
            coordinator.updateSettings { it.copy(targetSiteUrl = "https://www.chess.com/play/online") }
            wv.loadUrl("https://www.chess.com/play/online")
        }
        binding.btnPlayAutoToggle.setOnClickListener {
            if (!coordinator.capabilities.value.liveAutoPlay) {
                toast("Автоход доступен в Pro / VIP")
                return@setOnClickListener
            }
            coordinator.updateSettings { it.copy(autoplayEnabled = !it.autoplayEnabled) }
        }
        binding.btnPlayHide.setOnClickListener {
            coordinator.toggleStealthHidden()
        }

        wv.loadUrl(coordinator.settings.value.targetSiteUrl)
    }

    private fun startWebViewBoardPolling() {
        if (webViewPollingActive) return
        webViewPollingActive = true
        val poll = object : Runnable {
            override fun run() {
                if (!webViewPollingActive) return
                if (binding.tabPlay.visibility == View.VISIBLE) {
                    binding.gameWebView.evaluateJavascript(READ_ONLY_EXTRACTOR_JS, null)
                }
                mainHandler.postDelayed(this, 450L)
            }
        }
        mainHandler.postDelayed(poll, 600L)
    }

    private fun dispatchNativeWebViewMove(uci: String, style: TouchStyle) {
        if (uci.length < 4) return
        val wv = binding.gameWebView
        val b = webViewBounds
        val p1 = b.squareCenter(uci.substring(0, 2)) ?: return
        val p2 = b.squareCenter(uci.substring(2, 4)) ?: return
        val sq = b.width / 8f
        val jitter = sq * 0.12f

        val sx = p1.first + (Random.nextFloat() * 2f - 1f) * jitter
        val sy = p1.second + (Random.nextFloat() * 2f - 1f) * jitter
        val ex = p2.first + (Random.nextFloat() * 2f - 1f) * jitter
        val ey = p2.second + (Random.nextFloat() * 2f - 1f) * jitter

        if (style == TouchStyle.DOUBLE_TAP) {
            tapViewAt(wv, sx, sy)
            mainHandler.postDelayed({ tapViewAt(wv, ex, ey) }, 110L + Random.nextLong(60L))
            return
        }

        val steps = 8
        val downTime = SystemClock.uptimeMillis()
        val downEv = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, sx, sy, 0)
        wv.dispatchTouchEvent(downEv)
        downEv.recycle()

        val cx = (sx + ex) * 0.5f + (Random.nextFloat() * 2f - 1f) * (sq * 0.35f)
        val cy = (sy + ey) * 0.5f + (Random.nextFloat() * 2f - 1f) * (sq * 0.35f)

        for (i in 1..steps) {
            val t = i.toFloat() / steps
            val inv = 1f - t
            val x = inv * inv * sx + 2f * inv * t * cx + t * t * ex
            val y = inv * inv * sy + 2f * inv * t * cy + t * t * ey
            val delay = i * 16L
            mainHandler.postDelayed({
                val now = SystemClock.uptimeMillis()
                val action = if (i == steps) MotionEvent.ACTION_UP else MotionEvent.ACTION_MOVE
                val ev = MotionEvent.obtain(downTime, now, action, x, y, 0)
                wv.dispatchTouchEvent(ev)
                ev.recycle()
            }, delay)
        }
    }

    private fun tapViewAt(view: View, x: Float, y: Float) {
        val t = SystemClock.uptimeMillis()
        val down = MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0)
        val up = MotionEvent.obtain(t, t + 35L, MotionEvent.ACTION_UP, x, y, 0)
        view.dispatchTouchEvent(down)
        view.dispatchTouchEvent(up)
        down.recycle()
        up.recycle()
    }

    private fun setupOverlayTab() {
        binding.btnPermOverlay.setOnClickListener {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            startActivity(intent)
        }
        binding.btnPermAccessibility.setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        binding.btnToggleOverlay.setOnClickListener {
            if (!Settings.canDrawOverlays(this)) {
                toast("Сначала выдай разрешение Поверх других окон")
                return@setOnClickListener
            }
            if (coordinator.overlayRunning.value) {
                stopService(Intent(this, OverlayService::class.java))
            } else {
                ContextCompat.startForegroundService(this, Intent(this, OverlayService::class.java))
            }
        }
        binding.btnStartCapture.setOnClickListener {
            if (coordinator.captureRunning.value) {
                stopService(Intent(this, BoardCaptureService::class.java))
            } else {
                val mpMgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                captureLauncher.launch(mpMgr.createScreenCaptureIntent())
            }
        }
        binding.btnCalibrate.setOnClickListener {
            if (!coordinator.overlayRunning.value) {
                toast("Сначала запусти оверлей")
                return@setOnClickListener
            }
            coordinator.setCalibrating(!coordinator.calibrating.value)
        }
        binding.btnFlipBoard.setOnClickListener {
            val cur = coordinator.bounds.value
            coordinator.updateBounds(cur.copy(flipped = !cur.flipped))
            toast(if (!cur.flipped) "Доска: за Чёрных" else "Доска: за Белых")
        }
        binding.btnResetGame.setOnClickListener {
            coordinator.resetGameSession(ChessRules.START_FEN)
            startService(Intent(this, BoardCaptureService::class.java).apply {
                action = BoardCaptureService.ACTION_RESET_BASELINE
            })
            toast("Позиция сброшена на начальную")
        }
        binding.btnManualScan.setOnClickListener {
            if (!coordinator.captureRunning.value) {
                toast("Сканер экрана не запущен")
                return@setOnClickListener
            }
            startService(Intent(this, BoardCaptureService::class.java).apply {
                action = BoardCaptureService.ACTION_MANUAL_SCAN
            })
        }

        binding.swAutoScan.setOnCheckedChangeListener { _, checked ->
            if (suppressUiEvents) return@setOnCheckedChangeListener
            if (checked && !coordinator.capabilities.value.autoScanOverlay) {
                toast("Авто-скан доступен в Pro / VIP")
            }
            coordinator.updateSettings { it.copy(autoScanOverlay = checked) }
        }
        binding.swShakeHide.setOnCheckedChangeListener { _, checked ->
            if (suppressUiEvents) return@setOnCheckedChangeListener
            if (checked && !coordinator.capabilities.value.shakeToHide) toast("Нужен Pro")
            coordinator.updateSettings { it.copy(shakeToHide = checked) }
        }
        binding.swHaptic.setOnCheckedChangeListener { _, checked ->
            if (suppressUiEvents) return@setOnCheckedChangeListener
            if (checked && !coordinator.capabilities.value.hapticCues) toast("Нужен Pro")
            coordinator.updateSettings { it.copy(hapticCues = checked) }
        }
        binding.swFlagSecure.setOnCheckedChangeListener { _, checked ->
            if (suppressUiEvents) return@setOnCheckedChangeListener
            if (checked && !coordinator.capabilities.value.flagSecureShield) toast("Нужен Pro")
            coordinator.updateSettings { it.copy(flagSecure = checked) }
        }
        binding.swInvisibleVib.setOnCheckedChangeListener { _, checked ->
            if (suppressUiEvents) return@setOnCheckedChangeListener
            if (checked && !coordinator.capabilities.value.invisibleVibrationMode) toast("Нужен VIP")
            coordinator.updateSettings { it.copy(invisibleVibrationMode = checked) }
        }
    }

    private fun setupEngineTab() {
        binding.sbDepth.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                val target = (progress + 1).coerceIn(1, 28)
                coordinator.updateSettings { it.copy(depth = target) }
            }
            override fun onStartTrackingTouch(seekBar: SeekBar?) = Unit
            override fun onStopTrackingTouch(seekBar: SeekBar?) = Unit
        })

        binding.sbMultiPv.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                val target = (progress + 1).coerceIn(1, 5)
                coordinator.updateSettings { it.copy(multiPv = target) }
            }
            override fun onStartTrackingTouch(seekBar: SeekBar?) = Unit
            override fun onStopTrackingTouch(seekBar: SeekBar?) = Unit
        })

        val styles = ArrowStyle.entries
        binding.spArrowStyle.adapter = ArrayAdapter(
            this,
            android.R.layout.simple_spinner_dropdown_item,
            styles.map { it.labelRu }
        )
        binding.spArrowStyle.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                if (suppressUiEvents) return
                val chosen = styles[pos]
                if (chosen !in coordinator.capabilities.value.allowedArrowStyles) {
                    toast("Стиль ${chosen.labelRu} доступен в Pro")
                }
                coordinator.updateSettings { it.copy(arrowStyle = chosen) }
            }
            override fun onNothingSelected(p: AdapterView<*>?) = Unit
        }

        binding.swThreatArrow.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) coordinator.updateSettings { it.copy(showThreatArrow = c) }
        }
        binding.swEvalBar.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) coordinator.updateSettings { it.copy(showEvalBar = c) }
        }
        binding.swOpeningBook.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) coordinator.updateSettings { it.copy(openingBook = c) }
        }
        binding.swMoveCoach.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) coordinator.updateSettings { it.copy(moveCoach = c) }
        }
        binding.swSyzygy.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) {
                if (c && !coordinator.capabilities.value.syzygyTablebase) toast("Syzygy доступен в VIP")
                coordinator.updateSettings { it.copy(syzygyEnabled = c) }
            }
        }
        binding.swTiktokMode.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) coordinator.updateSettings { it.copy(tiktokMode = c) }
        }

        binding.btnExportPgn.setOnClickListener {
            if (!coordinator.capabilities.value.pgnExport) {
                toast("Экспорт PGN доступен в VIP")
                return@setOnClickListener
            }
            val pgn = ChessIntelligence.exportAnnotatedPgn(coordinator.history.value)
            val share = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, pgn)
            }
            startActivity(Intent.createChooser(share, "Экспорт PGN AeroChess"))
        }
    }

    private fun setupAutoPlayTab() {
        binding.swAutoplay.setOnCheckedChangeListener { _, c ->
            if (suppressUiEvents) return@setOnCheckedChangeListener
            if (c && !coordinator.capabilities.value.liveAutoPlay) {
                toast("Автоход доступен в Pro / VIP")
            }
            coordinator.updateSettings { it.copy(autoplayEnabled = c) }
        }
        binding.swInstantMode.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) coordinator.updateSettings { it.copy(autoplayInstant = c) }
        }

        val profiles = HumanEloProfile.entries
        binding.spHumanProfile.adapter = ArrayAdapter(
            this,
            android.R.layout.simple_spinner_dropdown_item,
            profiles.map { it.labelRu }
        )
        binding.spHumanProfile.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                if (!suppressUiEvents) coordinator.updateSettings { it.copy(humanProfile = profiles[pos]) }
            }
            override fun onNothingSelected(p: AdapterView<*>?) = Unit
        }

        val touchStyles = TouchStyle.entries
        binding.spTouchStyle.adapter = ArrayAdapter(
            this,
            android.R.layout.simple_spinner_dropdown_item,
            touchStyles.map { it.labelRu }
        )
        binding.spTouchStyle.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                if (!suppressUiEvents) coordinator.updateSettings { it.copy(touchStyle = touchStyles[pos]) }
            }
            override fun onNothingSelected(p: AdapterView<*>?) = Unit
        }

        binding.sbMinDelay.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                if (!fromUser) return
                val minVal = p.coerceAtLeast(100)
                coordinator.updateSettings {
                    it.copy(minDelayMs = minVal, maxDelayMs = it.maxDelayMs.coerceAtLeast(minVal))
                }
            }
            override fun onStartTrackingTouch(sb: SeekBar?) = Unit
            override fun onStopTrackingTouch(sb: SeekBar?) = Unit
        })

        binding.sbMaxDelay.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                if (!fromUser) return
                coordinator.updateSettings {
                    it.copy(maxDelayMs = p.coerceAtLeast(it.minDelayMs))
                }
            }
            override fun onStartTrackingTouch(sb: SeekBar?) = Unit
            override fun onStopTrackingTouch(sb: SeekBar?) = Unit
        })

        binding.swBulletReflex.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) coordinator.updateSettings { it.copy(bulletReflex = c) }
        }
        binding.swBlunderGuard.setOnCheckedChangeListener { _, c ->
            if (!suppressUiEvents) coordinator.updateSettings { it.copy(blunderGuard = c) }
        }
    }

    private fun setupSubscriptionTab() {
        binding.tvDeviceId.text = "Device ID: ${coordinator.licenseRepo.getOrCreateDeviceId()}"

        binding.btnActivateKey.setOnClickListener {
            val raw = binding.etLicenseKey.text?.toString().orEmpty()
            lifecycleScope.launch {
                val res = coordinator.activateKey(raw)
                toast(res.message)
            }
        }
        binding.btnVerifyKey.setOnClickListener {
            lifecycleScope.launch {
                val res = coordinator.verifyKey()
                toast(res.message)
            }
        }
        binding.btnOpenBot.setOnClickListener {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://t.me/chess_aibot")))
        }
        binding.btnOpenChannel.setOnClickListener {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://t.me/AeroChess")))
        }
    }

    private fun observeCoordinator() {
        lifecycleScope.launch {
            coordinator.engineStatus.collectLatest { st ->
                binding.tvEngineStatus.text = when {
                    !st.lastError.isNullOrBlank() -> "Ошибка: ${st.lastError}"
                    st.state == "ANALYZING" -> "Stockfish: расчёт"
                    st.ready -> "Stockfish 19: готов"
                    else -> "Stockfish: запуск"
                }
            }
        }

        lifecycleScope.launch {
            coordinator.capabilities.collectLatest { caps ->
                binding.tvTierBadge.text = caps.tier.displayName.uppercase()
                binding.inAppOverlayView.maxArrows = caps.maxArrows
            }
        }

        lifecycleScope.launch {
            coordinator.licenseState.collectLatest { lic ->
                binding.tvLicenseStatus.text = "Тариф: ${lic.statusText}"
                if (lic.key.isNotBlank() && binding.etLicenseKey.text.isNullOrBlank()) {
                    binding.etLicenseKey.setText(lic.key)
                }
            }
        }

        lifecycleScope.launch {
            coordinator.settings.collectLatest { cfg ->
                suppressUiEvents = true
                binding.inAppOverlayView.settings = cfg

                if (cfg.flagSecure && coordinator.capabilities.value.flagSecureShield) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                }

                binding.btnPlayAutoToggle.text = if (cfg.autoplayEnabled) "Авто: ВКЛ" else "Авто: ВЫКЛ"
                binding.btnPlayAutoToggle.setTextColor(
                    if (cfg.autoplayEnabled) Color.parseColor("#22C55E") else Color.parseColor("#8E939E")
                )

                binding.tvDepthLabel.text = "Глубина Stockfish 19: ${cfg.depth}"
                binding.sbDepth.progress = (cfg.depth - 1).coerceIn(0, 27)
                binding.tvMultiPvLabel.text = "Варианты MultiPV: ${cfg.multiPv}"
                binding.sbMultiPv.progress = (cfg.multiPv - 1).coerceIn(0, 4)

                binding.spArrowStyle.setSelection(ArrowStyle.entries.indexOf(cfg.arrowStyle).coerceAtLeast(0))
                binding.swThreatArrow.isChecked = cfg.showThreatArrow
                binding.swEvalBar.isChecked = cfg.showEvalBar
                binding.swOpeningBook.isChecked = cfg.openingBook
                binding.swMoveCoach.isChecked = cfg.moveCoach
                binding.swSyzygy.isChecked = cfg.syzygyEnabled
                binding.swTiktokMode.isChecked = cfg.tiktokMode

                binding.swAutoScan.isChecked = cfg.autoScanOverlay
                binding.swShakeHide.isChecked = cfg.shakeToHide
                binding.swHaptic.isChecked = cfg.hapticCues
                binding.swFlagSecure.isChecked = cfg.flagSecure
                binding.swInvisibleVib.isChecked = cfg.invisibleVibrationMode

                binding.swAutoplay.isChecked = cfg.autoplayEnabled
                binding.swInstantMode.isChecked = cfg.autoplayInstant
                binding.spHumanProfile.setSelection(HumanEloProfile.entries.indexOf(cfg.humanProfile).coerceAtLeast(0))
                binding.spTouchStyle.setSelection(TouchStyle.entries.indexOf(cfg.touchStyle).coerceAtLeast(0))
                binding.tvDelayRange.text = "Задержка: ${cfg.minDelayMs} – ${cfg.maxDelayMs} мс"
                binding.sbMinDelay.progress = cfg.minDelayMs.coerceIn(0, 2500)
                binding.sbMaxDelay.progress = cfg.maxDelayMs.coerceIn(0, 5000)
                binding.swBulletReflex.isChecked = cfg.bulletReflex
                binding.swBlunderGuard.isChecked = cfg.blunderGuard
                suppressUiEvents = false
            }
        }

        lifecycleScope.launch {
            coordinator.analysis.collectLatest { snap ->
                binding.inAppOverlayView.snapshot = snap
                val best = snap.bestMoveSan.ifBlank { snap.bestMoveUci.ifBlank { "--" } }
                val badgeTag = snap.badge?.let { " [${it.symbol}]" }.orEmpty()
                binding.tvPlayEvalLine.text = "${snap.evalDisplay} · Ход: $best$badgeTag (d${snap.depth})"
                val openingPrefix = if (snap.openingNameRu.isNotBlank()) "${snap.openingEco} ${snap.openingNameRu} · " else ""
                val coach = snap.coachTextRu.ifBlank { "Анализ позиции" }
                binding.tvPlayCoachLine.text = "$openingPrefix$coach"
            }
        }

        lifecycleScope.launch {
            coordinator.stealthHidden.collectLatest { hidden ->
                binding.inAppOverlayView.stealthHidden = hidden
                binding.btnPlayHide.text = if (hidden) "Показать" else "Скрыть"
            }
        }

        lifecycleScope.launch {
            coordinator.overlayRunning.collectLatest { running ->
                binding.btnToggleOverlay.text = if (running) "Остановить оверлей" else "Запустить оверлей"
            }
        }

        lifecycleScope.launch {
            coordinator.captureRunning.collectLatest { running ->
                binding.btnStartCapture.text = if (running) "Стоп сканера" else "Сканер доски"
            }
        }

        lifecycleScope.launch {
            coordinator.history.collectLatest { recs ->
                if (recs.isEmpty()) {
                    binding.tvReviewSummary.text = "Ходов ещё нет."
                } else {
                    val avg = recs.map { it.accuracy }.average()
                    val tail = recs.takeLast(8).joinToString("\n") { r ->
                        "${(r.ply + 1) / 2}${if (r.ply % 2 == 1) "." else "..."} ${r.san} [${r.badge.symbol}] · ${r.evalLabel} (${r.accuracy.toInt()}%)"
                    }
                    binding.tvReviewSummary.text = "Точность партии: ${"%.1f".format(avg)}% · Ходов: ${recs.size}\n$tail"
                }
            }
        }
    }

    private fun updatePermissionSummary() {
        val overlayOk = Settings.canDrawOverlays(this)
        val a11yOk = AutoPlayAccessibilityService.instance != null
        val capOk = coordinator.captureRunning.value
        binding.tvOverlayPermissions.text =
            "Поверх окон: ${if (overlayOk) "ДА" else "НЕТ"} · Жесты: ${if (a11yOk) "ДА" else "НЕТ"} · Сканер: ${if (capOk) "ДА" else "ВЫКЛ"}"
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }

    companion object {
        // Read-only DOM inspection for built-in WebView: injects zero nodes into the page.
        private val READ_ONLY_EXTRACTOR_JS = """
            (function() {
              try {
                const host = location.hostname || '';
                const vw = window.innerWidth || 1;
                const vh = window.innerHeight || 1;
                const grid = Array.from({length: 8}, () => Array(8).fill('.'));
                let flipped = false;
                let rect = null;
                let turn = 'w';

                if (host.includes('lichess.org')) {
                  const cg = document.querySelector('cg-board');
                  if (!cg) return;
                  rect = cg.getBoundingClientRect();
                  const wrap = cg.closest('.cg-wrap');
                  flipped = !!(wrap && wrap.classList.contains('orientation-black'));
                  const pieces = cg.querySelectorAll('piece');
                  const sqW = rect.width / 8;
                  const sqH = rect.height / 8;
                  const map = { pawn:'p', knight:'n', bishop:'b', rook:'r', queen:'q', king:'k' };
                  pieces.forEach(p => {
                    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(p.style.transform || '');
                    if (!m) return;
                    const col = Math.round(parseFloat(m[1]) / sqW);
                    const row = Math.round(parseFloat(m[2]) / sqH);
                    if (col < 0 || col > 7 || row < 0 || row > 7) return;
                    const file = flipped ? 7 - col : col;
                    const rank = flipped ? row : 7 - row;
                    const boardRow = 7 - rank;
                    let ch = null;
                    for (const k in map) { if (p.classList.contains(k)) ch = map[k]; }
                    if (!ch) return;
                    if (p.classList.contains('white')) ch = ch.toUpperCase();
                    grid[boardRow][file] = ch;
                  });
                } else if (host.includes('chess.com')) {
                  const board = document.querySelector('wc-chess-board, chess-board');
                  if (!board) return;
                  rect = board.getBoundingClientRect();
                  flipped = board.classList.contains('flipped');
                  const pieces = board.querySelectorAll('.piece');
                  pieces.forEach(p => {
                    let sqCode = null, pcCode = null;
                    p.classList.forEach(c => {
                      if (/^square-(\d)(\d)$/.test(c)) sqCode = c;
                      if (/^([wb])([pnbrqk])$/.test(c)) pcCode = c;
                    });
                    if (!sqCode || !pcCode) return;
                    const f = parseInt(sqCode[7], 10) - 1;
                    const r = parseInt(sqCode[8], 10) - 1;
                    if (f < 0 || f > 7 || r < 0 || r > 7) return;
                    const ch = pcCode[0] === 'w' ? pcCode[1].toUpperCase() : pcCode[1];
                    grid[7 - r][f] = ch;
                  });
                } else {
                  return;
                }

                if (!rect || rect.width < 80) return;
                let fenRows = [];
                for (let r = 0; r < 8; r++) {
                  let empty = 0, rowStr = '';
                  for (let f = 0; f < 8; f++) {
                    if (grid[r][f] === '.') empty++;
                    else { if (empty) { rowStr += empty; empty = 0; } rowStr += grid[r][f]; }
                  }
                  if (empty) rowStr += empty;
                  fenRows.push(rowStr);
                }
                const fen = fenRows.join('/') + ' ' + turn + ' KQkq - 0 1';
                window.AeroWebBridge.onBoardSnapshot(JSON.stringify({
                  fen: fen,
                  flipped: flipped,
                  left: rect.left / vw,
                  top: rect.top / vh,
                  width: rect.width / vw,
                  height: rect.height / vh
                }));
              } catch (_) {}
            })();
        """.trimIndent()
    }
}
