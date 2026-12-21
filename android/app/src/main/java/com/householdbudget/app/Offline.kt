package com.householdbudget.app

import android.content.Context
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayInputStream
import java.io.File
import java.util.UUID

/** A scan that couldn't be sent yet. The request body (with the photo) is kept as it would have been sent. */
@Serializable
data class PendingScan(
    val id: String,
    val store: String,
    val total: Double? = null,
    val date: String? = null,
    val savedAt: Long,
    val lastError: String? = null,
)

/**
 * Files kept on this phone for when the budget can't be reached (away from home with no Tailscale,
 * or the computer is off): the last copy of the budget website and its data, recent receipts, and
 * scans waiting to be sent. Stored in the app's own private folder.
 */
class OfflineStore(context: Context) {
    private val prefs = context.getSharedPreferences("budget", Context.MODE_PRIVATE)
    val root = File(context.filesDir, "offline").apply { mkdirs() }
    val site get() = File(root, "site").apply { mkdirs() }
    private val outbox get() = File(root, "outbox").apply { mkdirs() }

    fun save(text: String, name: String) = atomicWrite(File(root, name), text.toByteArray())
    fun load(name: String): String? = File(root, name).takeIf { it.exists() }?.readText()

    /** When the saved copy of the website was last refreshed (ms), or 0. */
    var siteSaved: Long
        get() = prefs.getLong("siteSaved", 0)
        set(v) { prefs.edit().putLong("siteSaved", v).apply() }

    /** When receipts, categories or buckets were last saved from the server (ms), or 0. */
    var synced: Long
        get() = prefs.getLong("synced", 0)
        set(v) { prefs.edit().putLong("synced", v).apply() }

    /** Forget the saved budget (on sign out). Locked so a download finishing at the same moment can't write in between. */
    @Synchronized fun clearSite() {
        File(root, "site").deleteRecursively()
        for (f in listOf("receipts.json", "categories.json", "buckets.json")) File(root, f).delete()
        siteSaved = 0
        synced = 0
    }

    fun pending(): List<PendingScan> =
        (outbox.listFiles() ?: emptyArray()).mapNotNull { d ->
            runCatching { json.decodeFromString(PendingScan.serializer(), File(d, "info.json").readText()) }.getOrNull()
        }.sortedBy { it.savedAt }

    fun addPending(body: String, store: String, total: Double?, date: String?) {
        val p = PendingScan(UUID.randomUUID().toString(), store, total, date, System.currentTimeMillis())
        val d = File(outbox, p.id).apply { mkdirs() }
        atomicWrite(File(d, "body.json"), body.toByteArray())
        atomicWrite(File(d, "info.json"), json.encodeToString(PendingScan.serializer(), p).toByteArray())
    }

    /** Delete every waiting receipt (on sign out). */
    fun clearOutbox() { outbox.deleteRecursively() }

    fun body(p: PendingScan): String? = File(File(outbox, p.id), "body.json").takeIf { it.exists() }?.readText()
    fun remove(p: PendingScan) { File(outbox, p.id).deleteRecursively() }
    fun note(p: PendingScan, error: String) {
        val d = File(outbox, p.id)
        if (d.exists()) atomicWrite(File(d, "info.json"), json.encodeToString(PendingScan.serializer(), p.copy(lastError = error)).toByteArray())
    }

    companion object {
        fun atomicWrite(f: File, bytes: ByteArray) {
            f.parentFile?.mkdirs()
            val tmp = File(f.parentFile, f.name + ".tmp")
            tmp.writeBytes(bytes)
            if (!tmp.renameTo(f)) { f.delete(); tmp.renameTo(f) }
        }
    }
}

/** The website's files and data, saved so the Budget tab can show your last numbers without a connection. */
object OfflineSite {
    /** The saved copy is shown at this made-up address; every request to it is answered from the phone. */
    const val HOST = "saved.budget.invalid"
    const val URL = "https://$HOST/"
    private const val MAX_FILES = 80

    private fun fileName(path: String) = if (path == "/") "index.html" else path.drop(1).replace("/", "__")
    fun file(store: OfflineStore, path: String) = File(store.site, fileName(path))
    fun available(store: OfflineStore) = file(store, "/api/data").exists() && file(store, "/").exists()

    private val pageRefs = Regex("""(?:src|href)\s*=\s*"(/[^"#]*)"""")
    private val moduleRefs = Regex("""(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}/[^'"]+)['"]""")

    /** "./finance.js?v=20" seen in "/app.js" -> "/finance.js". */
    fun resolve(from: String, ref: String): String {
        val dir = from.substringBeforeLast('/', "").split('/').filter { it.isNotEmpty() }.toMutableList()
        for (part in ref.substringBefore('?').substringBefore('#').split('/')) when (part) {
            "", "." -> {}
            ".." -> if (dir.isNotEmpty()) dir.removeAt(dir.size - 1)
            else -> dir.add(part)
        }
        return "/" + dir.joinToString("/")
    }

    /** What the page and its scripts load: found by reading them, so new files are picked up as the website grows. */
    fun references(path: String, text: String): List<String> = when {
        path == "/" || path.endsWith(".html") -> pageRefs.findAll(text).map { it.groupValues[1].substringBefore('?') }.filter { it.length > 1 }.toList()
        path.endsWith(".js") -> moduleRefs.findAll(text).map { resolve(path, it.groupValues[1]) }.toList()
        else -> emptyList()
    }

    /**
     * Download a fresh copy. Everything is fetched first and only then replaces the old copy, so a
     * dropped connection halfway never leaves a broken mix.
     */
    suspend fun refresh(store: OfflineStore, http: OkHttpClient, base: String, stillCurrent: () -> Boolean = { true }): Boolean = withContext(Dispatchers.IO) {
        val got = LinkedHashMap<String, ByteArray>()
        val core = listOf("/", "/api/session", "/api/data")
        // what the page loads today (the same list as the iPhone app), plus anything found by reading the page and its scripts
        val known = listOf("/styles.css", "/budget.css", "/vendor/chart.js", "/app.js", "/finance.js", "/tax.js", "/compare.js",
            "/prices.js", "/gas-data.js", "/wrapped.js", "/wrapped-ui.js", "/wrapped-fx.js", "/loans.js", "/icon.png", "/manifest.webmanifest")
        val todo = ArrayDeque(core + known)
        while (todo.isNotEmpty() && got.size < MAX_FILES) {
            val p = todo.removeFirst()
            if (got.containsKey(p)) continue
            val req = Request.Builder().url(base + p).header("X-Requested-With", "hf").build()
            val (code, bytes) = runCatching { http.newCall(req).execute().use { it.code to it.body?.bytes() } }.getOrNull()
                ?: return@withContext false // the connection dropped
            if (code != 200 || bytes == null) {
                if (p in core) return@withContext false
                continue // a file the page mentions but the server doesn't have: skip it
            }
            got[p] = bytes
            for (ref in references(p, String(bytes))) if (!got.containsKey(ref)) todo.addLast(ref)
        }
        // only the budget itself, with someone signed in: otherwise keep the old copy rather than saving a sign-in page
        val sessionText = got["/api/session"]?.let { String(it) } ?: return@withContext false
        if (!Probe.isBudgetSession(sessionText)) return@withContext false
        val session = runCatching { json.decodeFromString(SessionInfo.serializer(), sessionText) }.getOrNull()
        if (session?.user == null) return@withContext false
        synchronized(store) {
            // signed out while this was downloading: don't save the old person's budget
            if (!stillCurrent()) return@withContext false
            File(store.root, "site").deleteRecursively()
            for ((p, data) in got) OfflineStore.atomicWrite(file(store, p), data)
            store.siteSaved = System.currentTimeMillis()
        }
        true
    }

    fun mime(path: String) = when {
        path == "/" || path.endsWith(".html") -> "text/html"
        path.endsWith(".js") -> "text/javascript"
        path.endsWith(".css") -> "text/css"
        path.endsWith(".png") -> "image/png"
        path.endsWith(".svg") -> "image/svg+xml"
        path.endsWith(".webmanifest") -> "application/manifest+json"
        else -> "application/json"
    }

    /** Serves the saved copy inside the Budget tab. Reading works; anything that would change data
     *  gets a clear "you're offline" answer instead. */
    fun serve(store: OfflineStore, req: WebResourceRequest): WebResourceResponse? {
        val url = req.url
        if (url.host != HOST) return null
        val path = url.path?.ifEmpty { "/" } ?: "/"
        val f = file(store, path)
        val headers = mapOf("Cache-Control" to "no-store", "Access-Control-Allow-Origin" to "*")
        if (req.method == "GET" && f.exists()) {
            return WebResourceResponse(mime(path), "utf-8", 200, "OK", headers, f.inputStream())
        }
        val msg = if (req.method == "GET") "That isn't saved on this phone. Connect to home to see it."
        else "You're offline, so changes can't be saved. Connect to home (or Tailscale) and try again."
        val body = kotlinx.serialization.json.buildJsonObject { put("error", kotlinx.serialization.json.JsonPrimitive(msg)) }.toString()
        val status = if (path.startsWith("/api/")) 503 else 404
        return WebResourceResponse("application/json", "utf-8", status, if (status == 503) "Offline" else "Not Found", headers, ByteArrayInputStream(body.toByteArray()))
    }
}
