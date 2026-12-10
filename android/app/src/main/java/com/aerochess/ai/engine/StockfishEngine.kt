package com.aerochess.ai.engine

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.aerochess.ai.chess.ChessRules
import com.aerochess.ai.model.EngineLine
import com.aerochess.ai.model.EngineRuntimeStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap

object UciParser {
    fun parseInfoLine(line: String): EngineLine? {
        if (!line.startsWith("info ") || " pv " !in line) return null
        val tokens = line.trim().split(Regex("\\s+"))
        var depth = 0
        var multiPv = 1
        var scoreType = "cp"
        var scoreValue = 0
        var wdl: Triple<Int, Int, Int>? = null
        val pv = mutableListOf<String>()

        var i = 1
        while (i < tokens.size) {
            when (tokens[i]) {
                "depth" -> if (i + 1 < tokens.size) {
                    depth = tokens[++i].toIntOrNull() ?: depth
                }
                "multipv" -> if (i + 1 < tokens.size) {
                    multiPv = tokens[++i].toIntOrNull() ?: 1
                }
                "score" -> if (i + 2 < tokens.size) {
                    val kind = tokens[++i]
                    val rawVal = tokens[++i].toIntOrNull() ?: 0
                    if (kind == "mate" || kind == "cp") {
                        scoreType = kind
                        scoreValue = rawVal
                    }
                }
                "wdl" -> if (i + 3 < tokens.size) {
                    val w = tokens[++i].toIntOrNull() ?: 0
                    val d = tokens[++i].toIntOrNull() ?: 0
                    val l = tokens[++i].toIntOrNull() ?: 0
                    wdl = Triple(w, d, l)
                }
                "pv" -> {
                    for (j in (i + 1) until tokens.size) {
                        pv.add(tokens[j])
                    }
                    break
                }
            }
            i++
        }

        if (pv.isEmpty() || depth <= 0) return null
        return EngineLine(
            multiPv = multiPv.coerceAtLeast(1),
            depth = depth,
            scoreType = scoreType,
            scoreValue = scoreValue,
            wdl = wdl,
            pv = pv
        )
    }
}

data class EngineEvalUpdate(
    val fen: String,
    val lines: List<EngineLine>,
    val bestMoveUci: String,
    val isFinal: Boolean
)

class StockfishEngine(
    private val context: Context,
    private val onEvalUpdate: (EngineEvalUpdate) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    private var nativeProcess: Process? = null
    private var useNativeBinary = false

    private val _status = MutableStateFlow(EngineRuntimeStatus())
    val status: StateFlow<EngineRuntimeStatus> = _status.asStateFlow()

    private val currentLines = ConcurrentHashMap<Int, EngineLine>()
    private var activeFen: String = ChessRules.START_FEN
    private var lastAppliedMultiPv: Int = -1
    private var pendingFen: String? = null
    private var pendingDepth: Int = 18
    private var pendingMultiPv: Int = 3
    private var isSearching = false
    private var restartCount = 0

    @SuppressLint("SetJavaScriptEnabled")
    fun start() {
        mainHandler.post {
            val nativeLib = File(context.applicationInfo.nativeLibraryDir, "libstockfish.so")
            if (nativeLib.exists() && nativeLib.canExecute()) {
                startNativeProcess(nativeLib)
                return@post
            }
            startWasmWebView()
        }
    }

    private fun startNativeProcess(bin: File) {
        try {
            useNativeBinary = true
            nativeProcess = ProcessBuilder(bin.absolutePath)
                .redirectErrorStream(true)
                .start()
            _status.value = EngineRuntimeStatus(ready = false, state = "STARTING", backend = "Stockfish 19 Native ARM64")
            Thread {
                try {
                    val reader = nativeProcess!!.inputStream.bufferedReader()
                    sendRawUci("uci")
                    while (true) {
                        val line = reader.readLine() ?: break
                        handleUciLine(line)
                    }
                } catch (e: Exception) {
                    _status.value = EngineRuntimeStatus(ready = false, state = "ERROR", backend = "Native", lastError = e.message)
                }
            }.start()
        } catch (_: Exception) {
            useNativeBinary = false
            startWasmWebView()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun startWasmWebView() {
        if (webView != null) return
        useNativeBinary = false
        _status.value = EngineRuntimeStatus(ready = false, state = "LOADING_WASM", backend = "Stockfish 19 WASM")
        val wv = WebView(context.applicationContext).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse? {
                    val url = request?.url ?: return null
                    if (url.host != "appassets.aerochess.local") return null
                    val assetPath = url.path?.trimStart('/') ?: return null
                    val mime = when {
                        assetPath.endsWith(".wasm") -> "application/wasm"
                        assetPath.endsWith(".js") -> "application/javascript"
                        assetPath.endsWith(".html") -> "text/html"
                        else -> "application/octet-stream"
                    }
                    return try {
                        val stream = context.assets.open(assetPath)
                        val headers = mapOf(
                            "Access-Control-Allow-Origin" to "*",
                            "Cache-Control" to "no-store"
                        )
                        WebResourceResponse(mime, "UTF-8", 200, "OK", headers, stream)
                    } catch (_: Exception) {
                        null
                    }
                }
            }
            addJavascriptInterface(object {
                @JavascriptInterface
                fun onUciLine(line: String) {
                    handleUciLine(line)
                }

                @JavascriptInterface
                fun onEngineError(msg: String) {
                    _status.value = _status.value.copy(ready = false, state = "ERROR", lastError = msg)
                    if (restartCount < 3) {
                        restartCount++
                        mainHandler.postDelayed({
                            webView?.evaluateJavascript("window.__restartEngine()", null)
                        }, 450L * restartCount)
                    }
                }
            }, "AeroEngineBridge")
        }
        webView = wv
        wv.loadUrl("https://appassets.aerochess.local/engine/engine.html")
    }

    fun analyze(fen: String, depth: Int, multiPv: Int) {
        if (!ChessRules.validateFen(fen).valid) return
        pendingFen = fen
        pendingDepth = depth.coerceIn(1, 28)
        pendingMultiPv = multiPv.coerceIn(1, 5)
        if (!_status.value.ready) return

        mainHandler.post {
            if (isSearching) {
                sendRawUci("stop")
            }
            dispatchPendingSearch()
        }
    }

    fun stopSearch() {
        mainHandler.post {
            if (isSearching) {
                sendRawUci("stop")
                isSearching = false
            }
        }
    }

    private fun dispatchPendingSearch() {
        val fen = pendingFen ?: return
        activeFen = fen
        currentLines.clear()
        if (lastAppliedMultiPv != pendingMultiPv) {
            lastAppliedMultiPv = pendingMultiPv
            sendRawUci("setoption name MultiPV value $pendingMultiPv")
        }
        sendRawUci("position fen $fen")
        sendRawUci("go depth $pendingDepth")
        isSearching = true
        _status.value = _status.value.copy(state = "ANALYZING")
    }

    private fun sendRawUci(cmd: String) {
        if (useNativeBinary) {
            try {
                nativeProcess?.outputStream?.apply {
                    write((cmd + "\n").toByteArray(Charsets.UTF_8))
                    flush()
                }
            } catch (_: Exception) {}
            return
        }
        val quoted = JSONObject.quote(cmd)
        mainHandler.post {
            webView?.evaluateJavascript("window.__sendUci($quoted)", null)
        }
    }

    private fun handleUciLine(raw: String) {
        val line = raw.trim()
        if (line.isEmpty()) return

        when {
            line == "uciok" -> {
                sendRawUci("setoption name Hash value 32")
                sendRawUci("setoption name UCI_ShowWDL value true")
                sendRawUci("isready")
            }
            line == "readyok" -> {
                restartCount = 0
                _status.value = _status.value.copy(ready = true, state = "READY", lastError = null)
                if (pendingFen != null) {
                    mainHandler.post { dispatchPendingSearch() }
                }
            }
            line.startsWith("info ") -> {
                val parsed = UciParser.parseInfoLine(line) ?: return
                val san = ChessRules.uciToSan(activeFen, parsed.bestUci)
                val enriched = parsed.copy(san = san)
                currentLines[enriched.multiPv] = enriched
                val sorted = currentLines.values.sortedBy { it.multiPv }
                val best = sorted.firstOrNull()?.bestUci.orEmpty()
                onEvalUpdate(
                    EngineEvalUpdate(
                        fen = activeFen,
                        lines = sorted,
                        bestMoveUci = best,
                        isFinal = false
                    )
                )
            }
            line.startsWith("bestmove ") -> {
                isSearching = false
                val bestUci = line.removePrefix("bestmove ").trim().substringBefore(' ')
                val sorted = currentLines.values.sortedBy { it.multiPv }
                _status.value = _status.value.copy(state = "READY")
                onEvalUpdate(
                    EngineEvalUpdate(
                        fen = activeFen,
                        lines = sorted,
                        bestMoveUci = if (bestUci == "(none)") "" else bestUci,
                        isFinal = true
                    )
                )
            }
        }
    }

    fun destroy() {
        mainHandler.post {
            try {
                nativeProcess?.destroy()
            } catch (_: Exception) {}
            nativeProcess = null
            webView?.destroy()
            webView = null
        }
    }
}
