package com.aerochess.ai.license

import android.content.Context
import com.aerochess.ai.model.AppSettings
import com.aerochess.ai.model.ArrowStyle
import com.aerochess.ai.model.LicenseState
import com.aerochess.ai.model.SubscriptionTier
import com.aerochess.ai.model.TierCapabilities
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

data class ParsedLicenseKey(
    val valid: Boolean,
    val tier: SubscriptionTier = SubscriptionTier.FREE,
    val keyId: String = "",
    val expiresAtSec: Long = 0L,
    val maxDevices: Int = 1,
    val tierTag: String = "",
    val encodedPayload: String = "",
    val sigHex: String = "",
    val error: String? = null
)

data class LicenseActionResult(
    val ok: Boolean,
    val state: LicenseState,
    val message: String
)

object LicenseCrypto {
    const val OFFLINE_DEMO_SECRET = "aero-offline-demo-2026"
    const val OFFLINE_GRACE_MS = 72L * 60L * 60L * 1000L
    const val CLOUD_BASE_URL = "https://aerochess-bot.vercel.app"

    private val KEY_REGEX = Regex("^AERO-(PRO|VIP)-([A-Za-z0-9_-]+)-([0-9A-Fa-f]{12})$")

    fun hmacSha256Hex(secret: String, message: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val digest = mac.doFinal(message.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun base64UrlEncode(raw: String): String {
        return Base64.getUrlEncoder().withoutPadding()
            .encodeToString(raw.toByteArray(Charsets.UTF_8))
    }

    fun base64UrlDecode(b64u: String): String {
        val decoded = Base64.getUrlDecoder().decode(b64u)
        return String(decoded, Charsets.UTF_8)
    }

    private fun escapeJson(s: String): String = buildString {
        for (ch in s) {
            when (ch) {
                '\\' -> append("\\\\")
                '"' -> append("\\\"")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> append(ch)
            }
        }
    }

    fun signLicensePayload(
        keyId: String,
        tier: SubscriptionTier,
        expiresAtSec: Long,
        maxDevices: Int,
        secret: String
    ): String {
        val tierTag = if (tier == SubscriptionTier.VIP) "VIP" else "PRO"
        val tWire = if (tier == SubscriptionTier.VIP) "vip" else "pro"
        val jsonStr = """{"k":"${escapeJson(keyId)}","t":"$tWire","e":$expiresAtSec,"d":${maxDevices.coerceAtLeast(1)}}"""
        val encoded = base64UrlEncode(jsonStr)
        val sig = hmacSha256Hex(secret, "$tierTag.$encoded").take(12).uppercase()
        return "AERO-$tierTag-$encoded-$sig"
    }

    fun parseLicenseKey(key: String?): ParsedLicenseKey {
        if (key.isNullOrBlank()) {
            return ParsedLicenseKey(valid = false, error = "Введите лицензионный ключ")
        }
        val match = KEY_REGEX.matchEntire(key.trim())
            ?: return ParsedLicenseKey(valid = false, error = "Неверный формат ключа (ожидается AERO-PRO-...)")
        return try {
            val tierTag = match.groupValues[1]
            val encodedPayload = match.groupValues[2]
            val sigHex = match.groupValues[3].uppercase()
            val jsonStr = base64UrlDecode(encodedPayload)
            val keyId = Regex("\"k\"\\s*:\\s*\"([^\"]+)\"").find(jsonStr)?.groupValues?.get(1).orEmpty()
            val tierStr = Regex("\"t\"\\s*:\\s*\"([^\"]+)\"").find(jsonStr)?.groupValues?.get(1).orEmpty()
            val expSec = Regex("\"e\"\\s*:\\s*(\\d+)").find(jsonStr)?.groupValues?.get(1)?.toLongOrNull() ?: 0L
            val maxDev = Regex("\"d\"\\s*:\\s*(\\d+)").find(jsonStr)?.groupValues?.get(1)?.toIntOrNull() ?: 1
            if (keyId.isEmpty()) {
                ParsedLicenseKey(valid = false, error = "Повреждённый payload ключа")
            } else {
                val tier = if (tierStr == "vip" || tierTag == "VIP") {
                    SubscriptionTier.VIP
                } else {
                    SubscriptionTier.PRO
                }
                ParsedLicenseKey(
                    valid = true,
                    tier = tier,
                    keyId = keyId,
                    expiresAtSec = expSec,
                    maxDevices = maxDev.coerceAtLeast(1),
                    tierTag = tierTag,
                    encodedPayload = encodedPayload,
                    sigHex = sigHex
                )
            }
        } catch (_: Exception) {
            ParsedLicenseKey(valid = false, error = "Ошибка декодирования ключа")
        }
    }

    fun verifyKeySignature(key: String?, secret: String): ParsedLicenseKey {
        val parsed = parseLicenseKey(key)
        if (!parsed.valid) return parsed
        val expected = hmacSha256Hex(secret, "${parsed.tierTag}.${parsed.encodedPayload}")
            .take(12)
            .uppercase()
        if (expected != parsed.sigHex) {
            return ParsedLicenseKey(valid = false, error = "Неверная подпись ключа")
        }
        return parsed
    }

    fun isLicenseActive(state: LicenseState, nowMs: Long = System.currentTimeMillis()): Boolean {
        if (state.revoked) return false
        if (state.tier != SubscriptionTier.PRO && state.tier != SubscriptionTier.VIP) return false
        if (state.expiresAtSec > 0L && state.expiresAtSec * 1000L <= nowMs) return false
        if (state.source == "offline-demo") return true
        if (state.verifiedAtMs > 0L && (nowMs - state.verifiedAtMs) <= OFFLINE_GRACE_MS) {
            return true
        }
        return state.active
    }

    fun resolveCapabilities(state: LicenseState, nowMs: Long = System.currentTimeMillis()): TierCapabilities {
        if (!isLicenseActive(state, nowMs)) {
            return TierCapabilities(
                tier = SubscriptionTier.FREE,
                isPaid = false,
                isVip = false,
                maxDepth = 12,
                maxMultiPv = 1,
                maxArrows = 1,
                allowedArrowStyles = setOf(ArrowStyle.CLASSIC, ArrowStyle.MINIMAL),
                autoScanOverlay = false,
                liveAutoPlay = false,
                threatArrow = false,
                evalBar = false,
                openingBook = false,
                moveCoach = false,
                moveBadges = false,
                shakeToHide = false,
                hapticCues = false,
                flagSecureShield = false,
                syzygyTablebase = false,
                invisibleVibrationMode = false,
                pgnExport = false,
                tiktokMode = false,
                gameReviewMaxPlies = 10,
                maxDevicesHint = 1
            )
        }

        if (state.tier == SubscriptionTier.VIP) {
            return TierCapabilities(
                tier = SubscriptionTier.VIP,
                isPaid = true,
                isVip = true,
                maxDepth = 28,
                maxMultiPv = 5,
                maxArrows = 5,
                allowedArrowStyles = ArrowStyle.entries.toSet(),
                autoScanOverlay = true,
                liveAutoPlay = true,
                threatArrow = true,
                evalBar = true,
                openingBook = true,
                moveCoach = true,
                moveBadges = true,
                shakeToHide = true,
                hapticCues = true,
                flagSecureShield = true,
                syzygyTablebase = true,
                invisibleVibrationMode = true,
                pgnExport = true,
                tiktokMode = true,
                gameReviewMaxPlies = Int.MAX_VALUE,
                maxDevicesHint = 5
            )
        }

        return TierCapabilities(
            tier = SubscriptionTier.PRO,
            isPaid = true,
            isVip = false,
            maxDepth = 26,
            maxMultiPv = 3,
            maxArrows = 3,
            allowedArrowStyles = ArrowStyle.entries.toSet(),
            autoScanOverlay = true,
            liveAutoPlay = true,
            threatArrow = true,
            evalBar = true,
            openingBook = true,
            moveCoach = true,
            moveBadges = true,
            shakeToHide = true,
            hapticCues = true,
            flagSecureShield = true,
            syzygyTablebase = false,
            invisibleVibrationMode = false,
            pgnExport = false,
            tiktokMode = true,
            gameReviewMaxPlies = Int.MAX_VALUE,
            maxDevicesHint = 3
        )
    }

    fun clampSettings(settings: AppSettings, caps: TierCapabilities): AppSettings {
        val style = if (settings.arrowStyle in caps.allowedArrowStyles) {
            settings.arrowStyle
        } else {
            ArrowStyle.CLASSIC
        }
        return settings.copy(
            depth = settings.depth.coerceIn(1, caps.maxDepth),
            multiPv = settings.multiPv.coerceIn(1, caps.maxMultiPv),
            arrowStyle = style,
            showThreatArrow = settings.showThreatArrow && caps.threatArrow,
            showEvalBar = settings.showEvalBar && caps.evalBar,
            showBadges = settings.showBadges && caps.moveBadges,
            openingBook = settings.openingBook && caps.openingBook,
            moveCoach = settings.moveCoach && caps.moveCoach,
            syzygyEnabled = settings.syzygyEnabled && caps.syzygyTablebase,
            tiktokMode = settings.tiktokMode && caps.tiktokMode,
            shakeToHide = settings.shakeToHide && caps.shakeToHide,
            hapticCues = settings.hapticCues && caps.hapticCues,
            flagSecure = settings.flagSecure && caps.flagSecureShield,
            invisibleVibrationMode = settings.invisibleVibrationMode && caps.invisibleVibrationMode,
            autoScanOverlay = settings.autoScanOverlay && caps.autoScanOverlay,
            autoplayEnabled = settings.autoplayEnabled && caps.liveAutoPlay
        )
    }
}

class LicenseRepository(context: Context) {
    private val prefs = context.getSharedPreferences("aerochess_license_prefs", Context.MODE_PRIVATE)

    fun getOrCreateDeviceId(): String {
        val existing = prefs.getString("device_id", null)
        if (!existing.isNullOrBlank()) return existing
        val bytes = ByteArray(12)
        SecureRandom().nextBytes(bytes)
        val created = "and_" + bytes.joinToString("") { "%02x".format(it) }
        prefs.edit().putString("device_id", created).apply()
        return created
    }

    fun loadState(): LicenseState {
        return LicenseState(
            key = prefs.getString("key", "") ?: "",
            tier = SubscriptionTier.fromWire(prefs.getString("tier", "free")),
            active = prefs.getBoolean("active", false),
            revoked = prefs.getBoolean("revoked", false),
            expiresAtSec = prefs.getLong("expires_at", 0L),
            verifiedAtMs = prefs.getLong("verified_at", 0L),
            maxDevices = prefs.getInt("max_devices", 1),
            source = prefs.getString("source", "free") ?: "free",
            statusText = prefs.getString("status_text", "Free тариф") ?: "Free тариф"
        )
    }

    fun saveState(state: LicenseState) {
        prefs.edit()
            .putString("key", state.key)
            .putString("tier", state.tier.wireName)
            .putBoolean("active", state.active)
            .putBoolean("revoked", state.revoked)
            .putLong("expires_at", state.expiresAtSec)
            .putLong("verified_at", state.verifiedAtMs)
            .putInt("max_devices", state.maxDevices)
            .putString("source", state.source)
            .putString("status_text", state.statusText)
            .apply()
    }

    fun clearLicense(): LicenseState {
        val empty = LicenseState()
        saveState(empty)
        return empty
    }

    suspend fun activateKey(rawKey: String): LicenseActionResult = withContext(Dispatchers.IO) {
        val cleanKey = rawKey.trim()
        val parsed = LicenseCrypto.parseLicenseKey(cleanKey)
        if (!parsed.valid) {
            return@withContext LicenseActionResult(
                ok = false,
                state = loadState(),
                message = parsed.error ?: "Неверный ключ"
            )
        }

        // Check offline demo signature first (works without internet)
        val offlineCheck = LicenseCrypto.verifyKeySignature(cleanKey, LicenseCrypto.OFFLINE_DEMO_SECRET)
        if (offlineCheck.valid) {
            val now = System.currentTimeMillis()
            if (offlineCheck.expiresAtSec > 0 && offlineCheck.expiresAtSec * 1000L <= now) {
                return@withContext LicenseActionResult(false, loadState(), "Срок демо-ключа истёк")
            }
            val next = LicenseState(
                key = cleanKey,
                tier = offlineCheck.tier,
                active = true,
                revoked = false,
                expiresAtSec = offlineCheck.expiresAtSec,
                verifiedAtMs = now,
                maxDevices = offlineCheck.maxDevices,
                source = "offline-demo",
                statusText = "${offlineCheck.tier.displayName} (Офлайн-демо)"
            )
            saveState(next)
            return@withContext LicenseActionResult(true, next, "Активирован ${offlineCheck.tier.displayName}")
        }

        val deviceId = getOrCreateDeviceId()
        return@withContext callCloudEndpoint("/api/license/activate", cleanKey, deviceId)
    }

    suspend fun verifyCurrent(): LicenseActionResult = withContext(Dispatchers.IO) {
        val current = loadState()
        if (current.key.isBlank()) {
            return@withContext LicenseActionResult(false, current, "Ключ не установлен")
        }
        if (current.source == "offline-demo") {
            val active = LicenseCrypto.isLicenseActive(current)
            return@withContext LicenseActionResult(active, current, if (active) "Демо-ключ активен" else "Ключ истёк")
        }
        return@withContext callCloudEndpoint("/api/license/verify", current.key, getOrCreateDeviceId())
    }

    private fun callCloudEndpoint(path: String, key: String, deviceId: String): LicenseActionResult {
        return try {
            val url = URL("${LicenseCrypto.CLOUD_BASE_URL}$path")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 6000
                readTimeout = 6000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
            val payload = JSONObject().apply {
                put("key", key)
                put("deviceId", deviceId)
            }
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(payload.toString())
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val bodyStr = BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
            val json = JSONObject(bodyStr)
            val ok = json.optBoolean("ok", false) && json.optBoolean("active", false)
            if (!ok) {
                val errMsg = json.optString("error", "Сервер отклонил ключ ($code)")
                return LicenseActionResult(false, loadState(), errMsg)
            }
            val tier = SubscriptionTier.fromWire(json.optString("tier", "pro"))
            val exp = json.optLong("expiresAt", 0L)
            val maxDev = json.optInt("maxDevices", 2)
            val next = LicenseState(
                key = key,
                tier = tier,
                active = true,
                revoked = false,
                expiresAtSec = exp,
                verifiedAtMs = System.currentTimeMillis(),
                maxDevices = maxDev,
                source = "cloud",
                statusText = "${tier.displayName} активен"
            )
            saveState(next)
            LicenseActionResult(true, next, "Лицензия ${tier.displayName} подтверждена")
        } catch (e: Exception) {
            val existing = loadState()
            if (LicenseCrypto.isLicenseActive(existing)) {
                LicenseActionResult(true, existing, "Нет сети — активен офлайн-грейс")
            } else {
                LicenseActionResult(false, existing, "Ошибка сети: ${e.message ?: "таймаут"}")
            }
        }
    }
}
