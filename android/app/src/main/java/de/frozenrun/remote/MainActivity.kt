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
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(22, 28, 22, 22)
            setBackgroundColor(0xFF080D1B.toInt())
        }
        val scroll = ScrollView(this)
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        fun label(text: String, size: Float = 15f): TextView = TextView(this).apply {
            this.text = text; textSize = size; setTextColor(0xFFF3F6FF.toInt())
            setPadding(0, 10, 0, 8)
        }
        fun field(hint: String, secret: Boolean = false): EditText = EditText(this).apply {
            this.hint = hint; setTextColor(0xFFF3F6FF.toInt()); setHintTextColor(0xFF91A1BF.toInt())
            setSingleLine(true); setPadding(12, 8, 12, 8)
            setBackgroundColor(0xFF17233B.toInt())
            if (secret) inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        fun button(text: String, action: () -> Unit): Button = Button(this).apply {
            this.text = text; setOnClickListener { action() }
        }
        content.addView(label("FROZENRUN REMOTE", 23f))
        content.addView(label("Sichere Fernsteuerung über HTTPS."))
        urlInput = field("https://dein-tunnel.trycloudflare.com")
        tokenInput = field("Fernzugriffsschlüssel", true)
        content.addView(label("Server-Adresse"))
        content.addView(urlInput)
        content.addView(label("Fernzugriffsschlüssel"))
        content.addView(tokenInput)
        content.addView(button("Verbinden und speichern") { saveAndConnect() })
        statusView = label("Nicht verbunden", 17f)
        statusView.setTypeface(null, Typeface.BOLD)
        content.addView(statusView)
        metricsView = label("Noch keine Messwerte")
        content.addView(metricsView)
        content.addView(label("Letzte Ereignisse"))
        eventsView = label("Noch keine Ereignisse", 13f)
        content.addView(eventsView)
        content.addView(button("Status aktualisieren") { refreshStatus() })
        content.addView(button("Minecraft starten") { postAction("start") })
        content.addView(button("Minecraft stoppen") { postAction("stop") })
        content.addView(button("Neu verbinden") { postAction("reconnect") })
        content.addView(label("Minecraft-Befehl ( / wird automatisch ergänzt )"))
        chatInput = field("z. B. /spawn")
        content.addView(chatInput)
        content.addView(button("Senden") { sendChat() })
        content.addView(button("Nach Updates suchen") { checkUpdates() })
        content.addView(label("Hinweis: Der Cloudflare Quick Tunnel kann nach einem Neustart eine neue Adresse erhalten. Dann hier die Server-Adresse aktualisieren.", 12f))
        scroll.addView(content)
        root.addView(scroll)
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
