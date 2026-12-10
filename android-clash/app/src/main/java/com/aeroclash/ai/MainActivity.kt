package com.aeroclash.ai

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.aeroclash.ai.databinding.ActivityMainBinding
import com.aeroclash.ai.engine.ClashCoordinator
import com.aeroclash.ai.model.CardsMetaCatalog
import com.aeroclash.ai.service.AutoPlayAccessibilityService
import com.aeroclash.ai.service.OverlayService
import com.aeroclash.ai.service.ScreenCaptureService
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private lateinit var coordinator: ClashCoordinator
    private var suppressEvents = false

    private val presetButtons = ArrayList<Pair<Button, List<String>>>()

    private val captureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { res ->
        if (res.resultCode == RESULT_OK && res.data != null) {
            ContextCompat.startForegroundService(this, Intent(this, OverlayService::class.java))
            val capIntent = Intent(this, ScreenCaptureService::class.java).apply {
                putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, res.resultCode)
                putExtra(ScreenCaptureService.EXTRA_DATA_INTENT, res.data)
            }
            ContextCompat.startForegroundService(this, capIntent)
            launchClashRoyaleIfInstalled()
        } else {
            toast("Захват экрана отклонён")
        }
    }

    private val notifLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        coordinator = ClashCoordinator.getInstance(this)
        if (coordinator.allCardsCatalog.isEmpty()) {
            val json = assets.open("models/cards_meta.json").bufferedReader().use { it.readText() }
            coordinator.allCardsCatalog = CardsMetaCatalog.fromJson(json).allCards
        }
        requestNotifIfNeeded()
        setupControls()
        observeState()
    }

    override fun onResume() {
        super.onResume()
        refreshPermissions()
    }

    private fun requestNotifIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun setupControls() {
        binding.btnLaunch.setOnClickListener {
            if (!Settings.canDrawOverlays(this)) {
                toast("Сначала разреши «Поверх других приложений»")
                openOverlaySettings()
                return@setOnClickListener
            }
            if (!coordinator.settings.value.advisorOnly && AutoPlayAccessibilityService.instance == null) {
                toast("Для Автоигры включи «AeroClash AI Автоход» в Спец. возможностях")
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                return@setOnClickListener
            }
            val mp = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            captureLauncher.launch(mp.createScreenCaptureIntent())
        }

        binding.btnStop.setOnClickListener {
            startService(Intent(this, ScreenCaptureService::class.java).apply {
                action = ScreenCaptureService.ACTION_STOP
            })
            startService(Intent(this, OverlayService::class.java).apply {
                action = OverlayService.ACTION_STOP
            })
        }

        binding.rgMode.setOnCheckedChangeListener { _, checkedId ->
            if (suppressEvents) return@setOnCheckedChangeListener
            val advisor = checkedId == R.id.rbAdvisor
            coordinator.updateSettings { it.copy(advisorOnly = advisor) }
        }

        binding.rgEngine.setOnCheckedChangeListener { _, checkedId ->
            if (suppressEvents) return@setOnCheckedChangeListener
            val neural = checkedId == R.id.rbNeural
            coordinator.updateSettings { it.copy(useNeuralPolicy = neural) }
        }

        binding.cbUnitBoxes.setOnCheckedChangeListener { _, isChecked ->
            if (suppressEvents) return@setOnCheckedChangeListener
            coordinator.updateSettings { it.copy(showUnitBoxes = isChecked) }
        }

        binding.cbDebugZones.setOnCheckedChangeListener { _, isChecked ->
            if (suppressEvents) return@setOnCheckedChangeListener
            coordinator.updateSettings { it.copy(showDebugZones = isChecked) }
        }

        binding.btnPermOverlay.setOnClickListener { openOverlaySettings() }
        binding.btnPermAccess.setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }

        for ((label, deck) in ClashCoordinator.DECK_PRESETS) {
            val b = Button(this).apply {
                text = label
                isAllCaps = false
                textSize = 12f
                setBackgroundResource(R.drawable.bg_chip)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text_primary))
                setPadding(28, 12, 28, 12)
                val lp = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { marginEnd = 14 }
                layoutParams = lp
                setOnClickListener {
                    coordinator.updateSettings { it.copy(deck = deck) }
                    toast("Колода: $label")
                }
            }
            presetButtons.add(b to deck)
            binding.llPresets.addView(b)
        }

        binding.btnPickDeck.setOnClickListener { showDeckPicker() }

        binding.sbPlayThreshold.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                val thr = (10 + progress) / 100f
                coordinator.updateSettings { it.copy(playThreshold = thr) }
            }
            override fun onStartTrackingTouch(sb: SeekBar?) = Unit
            override fun onStopTrackingTouch(sb: SeekBar?) = Unit
        })

        binding.sbAutoDelay.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                val ms = 700L + progress * 100L
                coordinator.updateSettings { it.copy(autoDelayMs = ms) }
            }
            override fun onStartTrackingTouch(sb: SeekBar?) = Unit
            override fun onStopTrackingTouch(sb: SeekBar?) = Unit
        })

        binding.sbVerticalOffset.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                val pct = progress - 8
                coordinator.updateSettings { it.copy(verticalOffsetRatio = pct / 100f) }
            }
            override fun onStartTrackingTouch(sb: SeekBar?) = Unit
            override fun onStopTrackingTouch(sb: SeekBar?) = Unit
        })
    }

    private fun observeState() {
        lifecycleScope.launch {
            coordinator.settings.collectLatest { cfg ->
                suppressEvents = true
                binding.rbAdvisor.isChecked = cfg.advisorOnly
                binding.rbAuto.isChecked = !cfg.advisorOnly
                binding.rbNeural.isChecked = cfg.useNeuralPolicy
                binding.rbHeuristic.isChecked = !cfg.useNeuralPolicy
                binding.cbUnitBoxes.isChecked = cfg.showUnitBoxes
                binding.cbDebugZones.isChecked = cfg.showDebugZones

                val thrPct = (cfg.playThreshold * 100).toInt().coerceIn(10, 40)
                binding.tvTempoLabel.text = "Порог хода ИИ (темп): $thrPct% (при 10 эл. ходит всегда)"
                binding.sbPlayThreshold.progress = (thrPct - 10).coerceIn(0, 30)

                val delaySec = String.format(java.util.Locale.US, "%.2f", cfg.autoDelayMs / 1000f)
                binding.tvDelayLabel.text = "Интервал автохода: $delaySec с"
                binding.sbAutoDelay.progress = ((cfg.autoDelayMs - 700L) / 100L).toInt().coerceIn(0, 13)

                val pct = (cfg.verticalOffsetRatio * 100).toInt()
                binding.tvCalibLabel.text = "Сдвиг экрана по вертикали: ${pct}%"
                binding.sbVerticalOffset.progress = (pct + 8).coerceIn(0, 16)
                val byName = coordinator.allCardsCatalog.associateBy { it.name }
                binding.tvDeckSummary.text = cfg.deck.joinToString(" • ") {
                    byName[it]?.displayNameRu ?: it
                }
                for ((btn, pDeck) in presetButtons) {
                    val active = pDeck == cfg.deck
                    btn.setBackgroundResource(if (active) R.drawable.bg_chip_active else R.drawable.bg_chip)
                }
                suppressEvents = false
            }
        }
        lifecycleScope.launch {
            coordinator.snapshot.collectLatest { snap ->
                val line = if (snap.errorText != null) {
                    "Ошибка: ${snap.errorText}"
                } else {
                    "Статус: ${snap.statusText} — ${snap.hintText}"
                }
                binding.tvLiveStatus.text = line
                binding.tvLiveStatus.setTextColor(
                    ContextCompat.getColor(
                        this@MainActivity,
                        if (snap.errorText != null) android.R.color.holo_red_light else R.color.accent_cyan,
                    )
                )
            }
        }
        lifecycleScope.launch {
            coordinator.captureRunning.collectLatest { running ->
                binding.tvStatusBadge.text = if (running) "Работает" else "Готов"
                binding.btnStop.visibility = if (running) View.VISIBLE else View.GONE
            }
        }
    }

    private fun refreshPermissions() {
        val ovOk = Settings.canDrawOverlays(this)
        binding.tvPermOverlay.text = if (ovOk) "Поверх окон: включено ✓" else "Поверх окон: нужно включить"
        binding.tvPermOverlay.setTextColor(
            ContextCompat.getColor(this, if (ovOk) R.color.accent_green else R.color.accent_amber)
        )
        binding.btnPermOverlay.visibility = if (ovOk) View.GONE else View.VISIBLE

        val acOk = AutoPlayAccessibilityService.instance != null
        binding.tvPermAccess.text = if (acOk) "Спец. возможности: включены ✓" else "Спец. возможности (для Авто): выкл"
        binding.tvPermAccess.setTextColor(
            ContextCompat.getColor(this, if (acOk) R.color.accent_green else R.color.text_secondary)
        )
    }

    private fun openOverlaySettings() {
        startActivity(
            Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))
        )
    }

    private fun launchClashRoyaleIfInstalled() {
        val intent = packageManager.getLaunchIntentForPackage("com.supercell.clashroyale")
        if (intent != null) {
            startActivity(intent)
        } else {
            toast("Оверлей запущен — открой Clash Royale")
        }
    }

    private fun showDeckPicker() {
        val all = coordinator.allCardsCatalog
        if (all.isEmpty()) return
        val names = all.map { "${it.displayNameRu} (${it.cost})" }.toTypedArray()
        val current = coordinator.settings.value.deck.toMutableSet()
        val checked = BooleanArray(all.size) { i -> all[i].name in current }

        AlertDialog.Builder(this)
            .setTitle("Выбери 8 карт")
            .setMultiChoiceItems(names, checked) { _, which, isChecked ->
                val cardName = all[which].name
                if (isChecked) {
                    if (current.size >= 8) {
                        checked[which] = false
                        toast("Максимум 8 карт")
                    } else {
                        current.add(cardName)
                    }
                } else {
                    current.remove(cardName)
                }
            }
            .setPositiveButton("Сохранить") { _, _ ->
                if (current.size != 8) {
                    toast("Нужно ровно 8 карт (выбрано ${current.size})")
                } else {
                    coordinator.updateSettings { it.copy(deck = current.toList()) }
                }
            }
            .setNegativeButton("Отмена", null)
            .show()
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }
}
