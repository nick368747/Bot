package de.frozenrun.remote

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.os.Build
import android.provider.Settings
import android.os.Handler
import android.os.Looper
import android.content.Intent
import android.net.Uri
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import androidx.core.content.FileProvider
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class MainActivity : Activity() {
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS).build()
    private val executor = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private lateinit var urlInput: EditText
    private lateinit var tokenInput: EditText
    private lateinit var statusView: TextView
    private lateinit var metricsView: TextView
    private lateinit var eventsView: TextView
    private var lastReportedError = ""
    private lateinit var chatInput: EditText
    private var baseUrl = ""
    private var accessToken = ""
    private var busy = false
    @Volatile private var activityResumed = false
    private val refreshTask = object : Runnable {
        override fun run() {
            if (!activityResumed) return
            if (accessToken.isNotBlank()) refreshStatus()
            if (activityResumed) handler.postDelayed(this, 10_000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildUi()
        loadSaved()
    }

    private fun buildUi() {
        val page = 0xFF080D18.toInt()
        val panel = 0xFF111C2E.toInt()
        val panelRaised = 0xFF192840.toInt()
        val accent = 0xFF65E0B5.toInt()
        val muted = 0xFF9AABC4.toInt()
        val white = 0xFFF3F7FF.toInt()

        fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
        fun rounded(color: Int, radius: Int = 18): GradientDrawable =
            GradientDrawable().apply {
                setColor(color)
                cornerRadius = dp(radius).toFloat()
            }
        fun text(value: String, size: Float, color: Int = white, bold: Boolean = false): TextView =
            TextView(this).apply {
                text = value
                textSize = size
                setTextColor(color)
                if (bold) setTypeface(typeface, Typeface.BOLD)
                includeFontPadding = false
            }
        fun gap(height: Int) = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(1, dp(height))
        }
        fun sectionCard(): LinearLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(17), dp(18), dp(18))
            background = rounded(panel)
            elevation = dp(2).toFloat()
        }
        fun field(hintText: String, secret: Boolean = false): EditText =
            EditText(this).apply {
                hint = hintText
                textSize = 14f
                setTextColor(white)
                setHintTextColor(muted)
                setSingleLine(true)
                setPadding(dp(14), dp(12), dp(14), dp(12))
                background = rounded(panelRaised, 12)
                if (secret) {
                    inputType = android.text.InputType.TYPE_CLASS_TEXT or
                        android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
                } else {
                    inputType = android.text.InputType.TYPE_CLASS_TEXT or
                        android.text.InputType.TYPE_TEXT_VARIATION_URI
                }
            }
        fun actionButton(
            title: String,
            color: Int = panelRaised,
            titleColor: Int = white,
            action: () -> Unit
        ): Button = Button(this).apply {
            text = title
            textSize = 13f
            isAllCaps = false
            setTextColor(titleColor)
            setPadding(dp(8), dp(5), dp(8), dp(5))
            background = rounded(color, 12)
            minHeight = dp(48)
            stateListAnimator = null
            setOnClickListener { action() }
        }
        fun cardTitle(title: String, subtitle: String? = null): LinearLayout =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                addView(text(title, 17f, white, true))
                if (subtitle != null) {
                    addView(gap(5))
                    addView(text(subtitle, 12f, muted))
                }
            }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(page)
        }
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            clipToPadding = false
            setPadding(dp(18), dp(22), dp(18), dp(28))
        }
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }

        val brand = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val logo = TextView(this).apply {
            text = "FR"
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(page)
            gravity = Gravity.CENTER
            background = rounded(accent, 14)
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
        }
        brand.addView(logo)
        val brandText = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(13), 0, 0, 0)
            addView(text("FROZENRUN", 20f, white, true))
            addView(gap(3))
            addView(text("REMOTE CONTROL", 10f, muted, true))
        }
        brand.addView(brandText)
        content.addView(brand)
        content.addView(gap(24))
        content.addView(text("Dein Server. Deine Kontrolle.", 23f, white, true))
        content.addView(gap(6))
        content.addView(text("Minecraft bequem und sicher fernsteuern.", 13f, muted))
        content.addView(gap(22))

        val connectionCard = sectionCard()
        connectionCard.addView(cardTitle("Verbindung", "HTTPS-Verbindung zu deinem FrozenRun-Server"))
        connectionCard.addView(gap(17))
        connectionCard.addView(text("SERVER-ADRESSE", 10f, muted, true))
        connectionCard.addView(gap(7))
        urlInput = field("https://dein-tunnel.trycloudflare.com")
        connectionCard.addView(urlInput, LinearLayout.LayoutParams(-1, dp(50)))
        connectionCard.addView(gap(13))
        connectionCard.addView(text("FERNZUGRIFFSSCHLÜSSEL", 10f, muted, true))
        connectionCard.addView(gap(7))
        tokenInput = field("Dein geheimer Zugriffsschlüssel", true)
        connectionCard.addView(tokenInput, LinearLayout.LayoutParams(-1, dp(50)))
        connectionCard.addView(gap(15))
        connectionCard.addView(actionButton("Verbinden und sicher speichern", accent, page) {
            saveAndConnect()
        }, LinearLayout.LayoutParams(-1, dp(50)))
        content.addView(connectionCard)
        content.addView(gap(16))

        val statusCard = sectionCard()
        statusCard.addView(cardTitle("Serverstatus", "Live-Übersicht deiner Verbindung"))
        statusCard.addView(gap(14))
        statusView = text("Noch nicht verbunden", 19f, muted, true)
        statusCard.addView(statusView)
        statusCard.addView(gap(10))
        metricsView = text("Verbinde dich, um Spieler, Server und Auslastung zu sehen.", 13f, muted)
        statusCard.addView(metricsView)
        statusCard.addView(gap(14))
        statusCard.addView(actionButton("Status aktualisieren", panelRaised) {
            refreshStatus()
        }, LinearLayout.LayoutParams(-1, dp(46)))
        content.addView(statusCard)
        content.addView(gap(16))

        val controlsCard = sectionCard()
        controlsCard.addView(cardTitle("Serversteuerung", "Aktionen werden direkt an deinen Server gesendet"))
        controlsCard.addView(gap(14))
        val controls = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val startButton = actionButton("▶ Start", 0xFF174638.toInt(), accent) { postAction("start") }
        val stopButton = actionButton("■ Stop", 0xFF482532.toInt(), 0xFFFFA9B7.toInt()) { postAction("stop") }
        val reconnectButton = actionButton("↻ Neu", panelRaised) { postAction("reconnect") }
        val itemParams = LinearLayout.LayoutParams(0, dp(48), 1f).apply {
            marginEnd = dp(6)
        }
        controls.addView(startButton, itemParams)
        controls.addView(stopButton, LinearLayout.LayoutParams(0, dp(48), 1f).apply {
            marginStart = dp(3); marginEnd = dp(3)
        })
        controls.addView(reconnectButton, LinearLayout.LayoutParams(0, dp(48), 1f).apply {
            marginStart = dp(6)
        })
        controlsCard.addView(controls)
        content.addView(controlsCard)
        content.addView(gap(16))

        val commandCard = sectionCard()
        commandCard.addView(cardTitle("Minecraft-Konsole", "Sende einen Chat-Text oder Serverbefehl"))
        commandCard.addView(gap(13))
        chatInput = field("z. B. /spawn")
        commandCard.addView(chatInput, LinearLayout.LayoutParams(-1, dp(50)))
        commandCard.addView(gap(11))
        commandCard.addView(actionButton("Befehl senden", accent, page) {
            sendChat()
        }, LinearLayout.LayoutParams(-1, dp(48)))
        content.addView(commandCard)
        content.addView(gap(16))

        val eventsCard = sectionCard()
        eventsCard.addView(cardTitle("Letzte Ereignisse", "Aktuelle Meldungen deines Servers"))
        eventsCard.addView(gap(12))
        eventsView = text("Noch keine Ereignisse", 12f, muted)
        eventsView.setLineSpacing(dp(5).toFloat(), 1f)
        eventsCard.addView(eventsView)
        content.addView(eventsCard)
        content.addView(gap(16))

        val updateCard = sectionCard()
        updateCard.addView(cardTitle("App aktuell halten", "Prüfe, ob eine neue Version verfügbar ist"))
        updateCard.addView(gap(12))
        updateCard.addView(actionButton("Nach Updates suchen", panelRaised) {
            checkUpdates()
        }, LinearLayout.LayoutParams(-1, dp(48)))
        content.addView(updateCard)
        content.addView(gap(15))
        content.addView(text(
            "Tipp: Die Adresse eines Cloudflare Quick Tunnels kann sich nach einem Neustart ändern.",
            11f, muted
        ))

        scroll.addView(content)
        root.addView(scroll, LinearLayout.LayoutParams(-1, -1))
        setContentView(root)
    }

    private fun loadSaved() {
        try {
            val master = MasterKey.Builder(this).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
            val prefs = EncryptedSharedPreferences.create(
                this, "frozenrun_remote_secure", master,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
            urlInput.setText(prefs.getString("url", ""))
            tokenInput.setText(prefs.getString("token", ""))
            if (!prefs.getString("token", "").isNullOrBlank()) {
                baseUrl = prefs.getString("url", "") ?: ""
                accessToken = prefs.getString("token", "") ?: ""
                statusView.text = "Schlüssel lokal verschlüsselt gespeichert"
            }
        } catch (e: Exception) {
            statusView.text = "Sicherer Speicher konnte nicht initialisiert werden: ${e.message}"
        }
    }

    private fun isAllowedServerUrl(value: String): Boolean {
        val parsed = Uri.parse(value)
        val host = parsed.host?.lowercase(java.util.Locale.ROOT) ?: return false
        return parsed.scheme == "https" &&
            host.endsWith(".trycloudflare.com") &&
            parsed.userInfo == null &&
            parsed.port == -1 &&
            (parsed.path.isNullOrEmpty() || parsed.path == "/") &&
            parsed.query == null &&
            parsed.fragment == null
    }

    private fun saveAndConnect() {
        val rawUrl = urlInput.text.toString().trim().trimEnd('/')
        if (!isAllowedServerUrl(rawUrl)) {
            statusView.text = "Bitte eine gültige HTTPS-Cloudflare-Quick-Tunnel-Adresse ohne Zugangsdaten eingeben."
            return
        }
        val token = tokenInput.text.toString().trim()
        if (token.length < 40 || !token.matches(Regex("[A-Za-z0-9_-]+"))) {
            statusView.text = "Der Fernzugriffsschlüssel ist ungültig."
            return
        }
        try {
            val master = MasterKey.Builder(this).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
            val prefs = EncryptedSharedPreferences.create(
                this, "frozenrun_remote_secure", master,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
            prefs.edit().putString("url", rawUrl).putString("token", token).apply()
            baseUrl = rawUrl
            accessToken = token
            statusView.text = "Verbindung wird geprüft …"
            refreshStatus()
        } catch (e: Exception) {
            statusView.text = "Speichern fehlgeschlagen: ${e.message}"
        }
    }

    private fun api(path: String, method: String = "GET", body: JSONObject? = null): JSONObject {
        if (baseUrl.isBlank() || accessToken.isBlank()) throw IOException("Bitte zuerst Server-Adresse und Schlüssel speichern.")
        if (!isAllowedServerUrl(baseUrl)) throw IOException("Unsichere oder nicht unterstützte Server-Adresse. Erlaubt sind ausschließlich HTTPS-Cloudflare-Quick-Tunnel.")
        val builder = Request.Builder().url(baseUrl + path).header("Authorization", "Bearer " + accessToken)
            .header("Accept", "application/json")
        if (method == "POST") builder.post((body ?: JSONObject()).toString().toRequestBody(jsonType))
        val response = http.newCall(builder.build()).execute()
        response.use {
            val raw = it.body?.string().orEmpty()
            val result = try { JSONObject(raw) } catch (_: Exception) { JSONObject().put("error", "Ungültige Serverantwort") }
            if (!it.isSuccessful || result.optBoolean("ok") == false) throw IOException(result.optString("error", "HTTP ${it.code}"))
            return result
        }
    }

    private fun runApi(path: String, method: String = "GET", body: JSONObject? = null, onSuccess: (JSONObject) -> Unit = {}) {
        if (busy) return
        busy = true
        executor.execute {
            try {
                val result = api(path, method, body)
                runOnUiThread {
                    busy = false
                    if (activityResumed && !isFinishing) onSuccess(result)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    busy = false
                    if (activityResumed && !isFinishing) statusView.text = "Fehler: ${e.message}"
                }
            }
        }
    }

    private fun refreshStatus() = runApi("/api/remote/status") { data ->
        val online = data.optBoolean("online")
        statusView.text = if (online) "Minecraft: ONLINE" else "Minecraft: OFFLINE"
        statusView.setTextColor(if (online) 0xFF48D6A1.toInt() else 0xFFFF9BAD.toInt())
        val host = data.optString("host", "–")
        val user = data.optString("username", "–")
        val error = data.optString("error", "")
        metricsView.text = "Spieler: $user\nServer: $host\nDiscord: ${if (data.optBoolean("discordConnected")) "verbunden" else "getrennt"}\nStatus: ${if (error.isBlank() || error == "null") "Kein Fehler" else error}"
        if (error.isNotBlank() && error != "null" && error != lastReportedError) {
            Toast.makeText(this, "FrozenRun meldet einen Fehler: $error", Toast.LENGTH_LONG).show()
        }
        lastReportedError = error
        val events = data.optJSONArray("events")
        val lines = mutableListOf<String>()
        if (events != null) for (i in maxOf(0, events.length() - 8) until events.length()) {
            val item = events.optJSONObject(i) ?: continue
            lines.add(item.optString("time") + " · " + item.optString("message"))
        }
        eventsView.text = if (lines.isEmpty()) "Noch keine Ereignisse" else lines.joinToString("\n")
        refreshMetrics()
    }

    private fun refreshMetrics() = runApi("/api/remote/metrics") { data ->
        val memory = data.optJSONObject("memory")
        val cpu = data.optJSONObject("cpu")
        val cpuText = cpu?.opt("percent")?.toString() ?: "–"
        val ram = memory?.opt("systemUsedPercent")?.toString() ?: "–"
        metricsView.text = metricsView.text.toString() + "\nCPU: $cpuText % · RAM: $ram %"
    }

    private fun postAction(action: String) = runApi("/api/remote/$action", "POST") {
        statusView.text = "Aktion ausgeführt."
        refreshStatus()
    }

    private fun sendChat() {
        val message = chatInput.text.toString().trim()
        if (message.isBlank()) { statusView.text = "Bitte einen Befehl eingeben."; return }
        val command = if (message.startsWith("/")) message else "/$message"
        runApi("/api/remote/chat", "POST", JSONObject().put("message", command)) {
            chatInput.text.clear()
            statusView.text = "Nachricht/Befehl gesendet."
            refreshStatus()
        }
    }

    private fun checkUpdates() {
        executor.execute {
            try {
                val request = Request.Builder()
                    .url("https://api.github.com/repos/nick368747/Bot/releases?per_page=30")
                    .header("Accept", "application/vnd.github+json")
                    .header("X-GitHub-Api-Version", "2026-03-10")
                    .build()
                http.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) throw IOException("GitHub-Updateprüfung fehlgeschlagen (HTTP ${response.code}).")
                    val releases = org.json.JSONArray(response.body?.string().orEmpty())
                    val current = packageManager.getPackageInfo(packageName, 0).versionName ?: "0.0.0"
                    val versionPattern = Regex("^FrozenRun-Remote-Android-(\\d+(?:\\.\\d+){1,2})\\.apk$", RegexOption.IGNORE_CASE)
                    var candidateVersion = ""
                    var candidateUrl = ""
                    var candidateDigest = ""
                    var candidateReleaseUrl = "https://github.com/nick368747/Bot/releases"

                    for (releaseIndex in 0 until releases.length()) {
                        val release = releases.optJSONObject(releaseIndex) ?: continue
                        if (release.optBoolean("draft") || release.optBoolean("prerelease")) continue
                        val assets = release.optJSONArray("assets") ?: continue
                        for (assetIndex in 0 until assets.length()) {
                            val asset = assets.optJSONObject(assetIndex) ?: continue
                            val match = versionPattern.matchEntire(asset.optString("name")) ?: continue
                            val version = match.groupValues[1]
                            val url = asset.optString("browser_download_url")
                            val digest = asset.optString("digest")
                            val parsedUrl = Uri.parse(url)
                            val validUrl = parsedUrl.scheme == "https" &&
                                parsedUrl.host == "github.com" &&
                                parsedUrl.path?.startsWith("/nick368747/Bot/releases/download/") == true
                            if (!validUrl || !digest.matches(Regex("sha256:[0-9a-fA-F]{64}"))) continue
                            if (candidateVersion.isBlank() || compareVersions(version, candidateVersion) > 0) {
                                candidateVersion = version
                                candidateUrl = url
                                candidateDigest = digest
                                val releaseUrl = release.optString("html_url")
                                candidateReleaseUrl = if (releaseUrl.startsWith("https://github.com/nick368747/Bot/")) {
                                    releaseUrl
                                } else {
                                    "https://github.com/nick368747/Bot/releases"
                                }
                            }
                        }
                    }

                    if (candidateVersion.isBlank() || compareVersions(candidateVersion, current) <= 0) {
                        runOnUiThread {
                            Toast.makeText(this, "Keine neuere Android-Version gefunden (installiert: $current).", Toast.LENGTH_LONG).show()
                        }
                        return@execute
                    }

                    val updateUrl = candidateUrl
                    val updateDigest = candidateDigest
                    val updateVersion = candidateVersion
                    val updateReleaseUrl = candidateReleaseUrl
                    runOnUiThread {
                        AlertDialog.Builder(this)
                            .setTitle("Android-Update $updateVersion verfügbar")
                            .setMessage("Installiert: $current\\nNeu: $updateVersion\\n\\nDie APK wird vor der Installation per SHA-256 geprüft. Android verlangt danach deine Installationsbestätigung.")
                            .setPositiveButton("Herunterladen") { _, _ -> downloadAndInstall(updateUrl, updateDigest) }
                            .setNeutralButton("Release ansehen") { _, _ ->
                                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(updateReleaseUrl)))
                            }
                            .setNegativeButton("Später", null)
                            .show()
                    }
                }
            } catch (e: Exception) {
                runOnUiThread { statusView.text = "Updateprüfung: ${e.message}" }
            }
        }
    }

    private fun compareVersions(left: String, right: String): Int {
        val a = left.split(".").map { it.toIntOrNull() ?: 0 }
        val b = right.split(".").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }
            val y = b.getOrElse(i) { 0 }
            if (x != y) return x.compareTo(y)
        }
        return 0
    }

    private fun downloadAndInstall(url: String, expectedDigest: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
            statusView.text = "Bitte erlaube FrozenRun Remote in Android die Installation unbekannter Apps und starte das Update erneut."
            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            return
        }
        val parsedUrl = Uri.parse(url)
        if (parsedUrl.scheme != "https" ||
            parsedUrl.host != "github.com" ||
            parsedUrl.path?.startsWith("/nick368747/Bot/releases/download/") != true ||
            !expectedDigest.matches(Regex("sha256:[0-9a-fA-F]{64}"))
        ) {
            statusView.text = "Updatequelle oder SHA-256-Prüfwert ist ungültig."
            return
        }

        statusView.text = "Update wird heruntergeladen und geprüft …"
        executor.execute {
            val directory = java.io.File(cacheDir, "updates")
            val partialApk = java.io.File(directory, "frozenrun-remote-update.apk.part")
            val apk = java.io.File(directory, "frozenrun-remote-update.apk")
            try {
                if (!directory.exists() && !directory.mkdirs()) throw IOException("Update-Ordner konnte nicht erstellt werden.")
                val request = Request.Builder().url(url).header("Accept", "application/octet-stream").build()
                http.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) throw IOException("APK-Download fehlgeschlagen (HTTP ${response.code}).")
                    val body = response.body ?: throw IOException("Leere APK-Datei.")
                    val maxBytes = 100L * 1024L * 1024L
                    if (body.contentLength() > maxBytes) throw IOException("APK ist größer als 100 MB.")

                    val digest = java.security.MessageDigest.getInstance("SHA-256")
                    var totalBytes = 0L
                    body.byteStream().use { input ->
                        java.io.FileOutputStream(partialApk).use { output ->
                            val buffer = ByteArray(16 * 1024)
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                totalBytes += count
                                if (totalBytes > maxBytes) throw IOException("APK ist größer als 100 MB.")
                                digest.update(buffer, 0, count)
                                output.write(buffer, 0, count)
                            }
                        }
                    }
                    if (totalBytes < 1024) throw IOException("Die heruntergeladene APK ist ungültig.")
                    val actualDigest = digest.digest().joinToString("") { byte -> "%02x".format(byte) }
                    val requiredDigest = expectedDigest.removePrefix("sha256:").lowercase()
                    if (actualDigest != requiredDigest) throw IOException("SHA-256-Prüfung fehlgeschlagen. Die APK wurde nicht installiert.")

                    if (apk.exists() && !apk.delete()) throw IOException("Alte Update-Datei konnte nicht ersetzt werden.")
                    if (!partialApk.renameTo(apk)) throw IOException("Geprüfte APK konnte nicht finalisiert werden.")
                    val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", apk)
                    runOnUiThread {
                        statusView.text = "Download und SHA-256-Prüfung erfolgreich. Android-Installation wird geöffnet …"
                        val install = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(uri, "application/vnd.android.package-archive")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        startActivity(install)
                    }
                }
            } catch (e: Exception) {
                partialApk.delete()
                runOnUiThread { statusView.text = "Update fehlgeschlagen: ${e.message}" }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // Poll only while the activity is visible; do not keep sending the bearer token in background.
        activityResumed = true
        handler.removeCallbacks(refreshTask)
        handler.post(refreshTask)
    }

    override fun onPause() {
        activityResumed = false
        handler.removeCallbacks(refreshTask)
        super.onPause()
    }

    override fun onDestroy() {
        handler.removeCallbacks(refreshTask)
        executor.shutdownNow()
        super.onDestroy()
    }
}
