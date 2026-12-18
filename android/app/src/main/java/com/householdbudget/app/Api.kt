package com.householdbudget.app

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import android.webkit.CookieManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

@Serializable data class SpendCategory(val id: Int, val name: String)
@Serializable data class Bucket(val id: Int, val name: String, val description: String = "", val budget: Double? = null, val builtin: String? = null)
@Serializable data class ReceiptItem(val name: String, val amount: Double, val subcategory: String? = null, val code: String? = null)
@Serializable data class Receipt(
    val id: Int,
    val tx_id: Int? = null,
    val store: String = "",
    val date: String? = null,
    val total: Double? = null,
    val items: List<ReceiptItem> = emptyList(),
)
@Serializable data class Candidate(
    val id: Int,
    val date: String,
    val far: Boolean? = null,
    val description: String,
    val amount: Double,
    val score: Int? = null,
    val has_receipt: Int? = null,
)
@Serializable data class UploadResult(val receipt: Receipt, val candidates: List<Candidate> = emptyList(), val autoLinked: Boolean = false)
@Serializable data class SessionInfo(val user: User? = null) { @Serializable data class User(val display_name: String) }

sealed class ApiException(message: String) : Exception(message) {
    class Queued : ApiException("Saved on this phone. It'll be sent when you're connected to home.")
    class Server(message: String) : ApiException(message)
    class NotSignedIn : ApiException("Please sign in again.")
    class BadUrl : ApiException("The server address doesn't look right. Example: http://nas:30080")
}

val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

/**
 * Talks to the Household Budget server. The session (from pairing or a password sign-in) is kept on
 * the phone, so you stay signed in, and sent to whichever of the server's addresses is answering.
 * State lives in Compose state; change it on the main thread.
 */
class Api private constructor(context: Context) {
    companion object {
        @Volatile private var instance: Api? = null
        fun get(context: Context) = instance ?: synchronized(this) { instance ?: Api(context.applicationContext).also { instance = it } }
        const val SESSION_COOKIE = "hf_session"
    }

    private val appContext: Context = context
    private val prefs: SharedPreferences = context.getSharedPreferences("budget", Context.MODE_PRIVATE)
    val store = OfflineStore(context)

    var serverURL by mutableStateOf(prefs.getString("serverURL", "") ?: "")
    /** Other addresses for the same server (e.g. its Tailscale one), tried in order when the main one stops answering. */
    var fallbacks by mutableStateOf(prefs.getString("fallbacks", null)?.let { runCatching { json.decodeFromString(ListSerializer(String.serializer()), it) }.getOrNull() } ?: emptyList())
        private set
    var userName by mutableStateOf<String?>(null)
    /** True when the last try couldn't reach the server (not home, no Tailscale, computer off). */
    var offline by mutableStateOf(false)
    var pending by mutableStateOf(store.pending())

    private var sessionToken: String?
        get() = prefs.getString("session", null)
        set(v) { prefs.edit().putString("session", v).apply() }

    val base: String? get() {
        var s = serverURL.trim()
        if (s.isEmpty()) return null
        if (!s.contains("://")) s = "http://$s"
        while (s.endsWith("/")) s = s.dropLast(1)
        return s
    }

    private val cookieJar = object : CookieJar {
        override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
            for (c in cookies) if (c.name == SESSION_COOKIE) {
                sessionToken = if (c.value.isEmpty() || c.expiresAt < System.currentTimeMillis()) null else c.value
            }
        }
        override fun loadForRequest(url: HttpUrl): List<Cookie> {
            val t = sessionToken ?: return emptyList()
            return listOf(Cookie.Builder().name(SESSION_COOKIE).value(t).hostOnlyDomain(url.host).path("/").httpOnly().build())
        }
    }

    // Retrying on a failed connection matters: the server closes idle connections after a few seconds, and
    // without it the first request after a pause fails on the closed one and looks like being offline.
    private val client = OkHttpClient.Builder().cookieJar(cookieJar).retryOnConnectionFailure(true).build()
    private val quick = client.newBuilder().connectTimeout(4, TimeUnit.SECONDS).callTimeout(4, TimeUnit.SECONDS).build()
    private val slow = client.newBuilder().callTimeout(60, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()
    private val reads = client.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()
    val http: OkHttpClient get() = client.newBuilder().callTimeout(30, TimeUnit.SECONDS).build()

    /** Can't reach the server at all (as opposed to the server saying no). */
    fun isUnreachable(e: Throwable) = e is IOException

    private val jsonType = "application/json".toMediaType()

    private suspend fun request(path: String, method: String = "GET", body: String? = null, at: String? = null): String = withContext(Dispatchers.IO) {
        val root = at ?: base ?: throw ApiException.BadUrl()
        val url = (root + path).toHttpUrlOrNull() ?: throw ApiException.BadUrl()
        val req = Request.Builder().url(url).header("X-Requested-With", "hf")
            .method(method, if (method == "GET" || method == "HEAD") null else (body ?: "{}").toRequestBody(jsonType))
            .build()
        // reads give up quickly when away from home; sending a photo gets longer
        val c = if (method == "GET") reads else slow
        val (code, text) = try {
            c.newCall(req).execute().use { it.code to (it.body?.string() ?: "") }
        } catch (e: IOException) {
            withContext(Dispatchers.Main) { offline = true }
            throw e
        }
        withContext(Dispatchers.Main) {
            offline = false
            if (code == 401 && path != "/api/login" && path != "/api/pair") { signedOut(); throw ApiException.NotSignedIn() }
        }
        if (code !in 200..299) {
            val msg = runCatching { json.parseToJsonElement(text).jsonObject["error"]?.let { (it as? JsonPrimitive)?.contentOrNull } }.getOrNull()
            throw ApiException.Server(msg ?: "The server said $code.")
        }
        text
    }

    /** The device was removed on the computer, or the session ran out: back to the sign-in screen. */
    private fun signedOut() {
        Reminders.clear(appContext)
        userName = null
        sessionToken = null
        prefs.edit().remove("userName").apply()
    }

    /** A quick "are you there?" to one address. Any answer at all counts. */
    private suspend fun answers(root: String): Boolean = withContext(Dispatchers.IO) {
        val url = ("$root/api/session").toHttpUrlOrNull() ?: return@withContext false
        val req = Request.Builder().url(url).header("X-Requested-With", "hf").header("Cache-Control", "no-cache").build()
        runCatching { quick.newCall(req).execute().use { true } }.getOrDefault(false)
    }

    /**
     * Is the server there? Away from home a request to the home address often gets no answer at all
     * rather than an error, so without this a send would sit on "Sending…" until it timed out.
     * If the main address doesn't answer, the other addresses are tried and the first that does becomes the main one.
     */
    suspend fun reachable(): Boolean {
        val main = base ?: return false
        if (answers(main)) { offline = false; return true }
        for (alt in fallbacks) {
            if (alt != main && answers(alt)) {
                val others = (listOf(main) + fallbacks).filter { it != alt }.distinct()
                setServer(alt, others)
                offline = false
                return true
            }
        }
        offline = true
        return false
    }

    private fun setServer(main: String, others: List<String>) {
        serverURL = main
        fallbacks = others
        prefs.edit().putString("serverURL", main).putString("fallbacks", json.encodeToString(ListSerializer(String.serializer()), others)).apply()
    }

    suspend fun checkSession() {
        if (base == null) return
        if (sessionToken == null) { userName = null; return }
        try {
            val s = json.decodeFromString(SessionInfo.serializer(), request("/api/session"))
            userName = s.user?.display_name
            if (userName == null) signedOut() else prefs.edit().putString("userName", userName).apply()
        } catch (e: IOException) {
            // maybe the main address moved: try the others before settling for the saved name
            if (fallbacks.isNotEmpty() && reachable()) return checkSession()
            // away from home: stay "signed in" with what was saved, so the saved numbers and scanning still work
            userName = prefs.getString("userName", null)
        } catch (e: ApiException.NotSignedIn) {
        } catch (e: Exception) {
            userName = prefs.getString("userName", null)
        }
    }

    suspend fun login(server: String, username: String, password: String) {
        val addr = PairingCode.normalize(server) ?: throw ApiException.BadUrl()
        setServer(addr, emptyList())
        val body = buildJsonObject { put("username", username); put("password", password) }.toString()
        request("/api/login", "POST", body)
        checkSession()
    }

    /**
     * Pair with a budget computer from its QR code: find the first address that answers, then trade the
     * one-time code for this phone's own long-lived session there.
     */
    suspend fun pair(p: PairingCode, device: String) {
        val body = buildJsonObject { put("code", p.code); put("device", device) }.toString()
        for (addr in p.addresses) {
            if (!answers(addr)) continue
            val text = try {
                request("/api/pair", "POST", body, at = addr)
            } catch (e: IOException) { continue } // dropped right after answering: try the next address
            val name = runCatching { json.decodeFromString(SessionInfo.serializer(), text).user?.display_name }.getOrNull()
            setServer(addr, p.addresses.filter { it != addr })
            userName = name ?: "you"
            prefs.edit().putString("userName", userName).apply()
            offline = false
            return
        }
        offline = true
        val where = if (p.name.isNotBlank()) p.name else "the budget computer"
        throw ApiException.Server("Couldn't reach $where. Make sure this phone is on the same Wi-Fi as it, or connected to Tailscale, and that the Budget app is open there.")
    }

    /**
     * Fetch this person's tax instalment reminders and schedule them on the phone; returns how many there are.
     * Signed out: none. Away from home (or an older server without reminders): the ones already scheduled stay.
     */
    suspend fun refreshReminders(): Int {
        if (base == null || sessionToken == null) { Reminders.clear(appContext); return 0 }
        return try {
            val list = json.decodeFromString(RemindersReply.serializer(), request("/api/reminders")).reminders
            Reminders.schedule(appContext, list)
            Reminders.keepFresh(appContext)
            list.size
        } catch (e: ApiException.NotSignedIn) { 0 } catch (e: Exception) { -1 }
    }

    suspend fun logout() {
        runCatching { request("/api/logout", "POST", "{}") }
        signedOut()
        store.clearSite()
        CookieManager.getInstance().removeAllCookies(null)
    }

    /** Hand the session to the Budget tab's web page so it opens signed in. */
    fun shareSessionWithWebView() {
        val b = base ?: return
        val t = sessionToken ?: return
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setCookie(b, "$SESSION_COOKIE=$t; Path=/")
            flush()
        }
    }

    /** GET that keeps a copy on the phone, and falls back to it when the server can't be reached. */
    private suspend fun cachedGet(path: String, file: String): String {
        return try {
            request(path).also { store.save(it, file) }
        } catch (e: IOException) {
            store.load(file) ?: throw e
        }
    }

    suspend fun receipts(): List<Receipt> = json.decodeFromString(ListSerializer(Receipt.serializer()), cachedGet("/api/receipts", "receipts.json"))
    suspend fun categories(): List<SpendCategory> = json.decodeFromString(ListSerializer(SpendCategory.serializer()), cachedGet("/api/categories", "categories.json"))
    suspend fun buckets(): List<Bucket> = json.decodeFromString(ListSerializer(Bucket.serializer()), cachedGet("/api/buckets", "buckets.json"))

    /** `allowDuplicate`: the person said this really is a second, different receipt with the same store, date and total. */
    suspend fun upload(image: ByteArray?, parsed: ParsedReceipt, ocrText: String, allowDuplicate: Boolean = false): UploadResult {
        val body = buildJsonObject {
            put("store", parsed.store)
            put("items", buildJsonArray {
                for (i in parsed.items) add(buildJsonObject {
                    put("name", i.name); put("amount", i.amount); put("chosen", i.chosen)
                    i.code?.let { put("code", it) }
                    i.bucket?.let { put("subcategory", it) }
                    if (i.chosen) put("category_id", i.categoryId?.let { JsonPrimitive(it) } ?: JsonNull)
                })
            })
            put("ocr_text", ocrText)
            put("client_id", UUID.randomUUID().toString()) // the same id on a retry, so a scan whose reply got lost isn't saved twice
            if (allowDuplicate) put("allow_duplicate", true)
            parsed.date?.let { put("date", it.toString()) }
            parsed.total?.let { put("total", it) }
            image?.let { put("image", Base64.encodeToString(it, Base64.NO_WRAP)) }
        }
        val data = body.toString()
        fun keep(): Nothing {
            // keep it on the phone and send it later
            store.addPending(data, parsed.store, parsed.total, parsed.date?.toString())
            pending = store.pending()
            throw ApiException.Queued()
        }
        if (!reachable()) keep()
        return try {
            json.decodeFromString(UploadResult.serializer(), request("/api/receipts", "POST", data))
        } catch (e: IOException) { keep() } // reachable a moment ago, but the connection dropped
    }

    private var sending = false

    /** Send scans that were saved while offline. Safe to call often; stops at the first one that can't get through. */
    suspend fun sendPending() {
        if (sending || base == null || userName == null || store.pending().isEmpty()) return
        sending = true
        try {
            if (!reachable()) return
            for (p in store.pending()) {
                val body = store.body(p)
                if (body == null) { store.remove(p); continue }
                try { request("/api/receipts", "POST", body); store.remove(p) }
                catch (e: IOException) { return }
                catch (e: ApiException.NotSignedIn) { return }
                catch (e: Exception) { store.note(p, e.message ?: "The server refused it.") } // keep it and show why
            }
        } finally {
            sending = false
            pending = store.pending()
        }
    }

    /** A queued scan the server held back because one like it is already saved: send it anyway. */
    suspend fun sendAnyway(p: PendingScan) {
        val data = store.body(p) ?: return
        val obj = json.parseToJsonElement(data).jsonObject
        val body = JsonObject(obj + ("allow_duplicate" to JsonPrimitive(true))).toString()
        request("/api/receipts", "POST", body)
        store.remove(p); pending = store.pending()
    }

    fun removePending(p: PendingScan) { store.remove(p); pending = store.pending() }

    /** Refresh the copy of the budget kept for offline viewing. */
    suspend fun saveBudgetForOffline() {
        val b = base ?: return
        if (offline) return
        OfflineSite.refresh(store, http, b)
    }

    suspend fun candidates(receipt: Int): List<Candidate> =
        json.decodeFromString(ListSerializer(Candidate.serializer()), request("/api/receipts/$receipt/candidates"))

    /** Paid cash (or it won't show up in a bank import): the server adds the expense and links it. */
    suspend fun markCash(receipt: Int) { request("/api/receipts/$receipt/cash", "POST", "{}") }

    /** A regular expense transaction (not from a bank import). */
    suspend fun addTransaction(date: String, description: String, amount: Double, categoryId: Int?, account: String, note: String) {
        val body = buildJsonObject {
            put("date", date); put("description", description); put("amount", amount); put("kind", "expense")
            put("category_id", categoryId?.let { JsonPrimitive(it) } ?: JsonNull); put("account", account); put("note", note)
        }
        request("/api/transactions", "POST", body.toString())
    }

    /** Make the transaction from a receipt (its total), with these details, and link them. */
    suspend fun addTransaction(fromReceipt: Int, date: String, description: String, categoryId: Int?, account: String, note: String) {
        val body = buildJsonObject {
            put("date", date); put("description", description); put("account", account); put("note", note)
            put("category_id", categoryId?.let { JsonPrimitive(it) } ?: JsonNull)
        }
        request("/api/receipts/$fromReceipt/cash", "POST", body.toString())
    }

    /** Deletes a receipt and its photo (the transaction it was matched to stays). */
    suspend fun deleteReceipt(id: Int) { request("/api/receipts/$id", "DELETE", "{}") }

    suspend fun link(receipt: Int, to: Int?) {
        val body = buildJsonObject { put("tx_id", to?.let { JsonPrimitive(it) } ?: JsonNull) }
        request("/api/receipts/$receipt", "PATCH", body.toString())
    }

    var hideAmounts: Boolean
        get() = prefs.getBoolean("hideAmounts", false)
        set(v) { prefs.edit().putBoolean("hideAmounts", v).apply() }
    var lastAccount: String
        get() = prefs.getString("lastAccount", "") ?: ""
        set(v) { prefs.edit().putString("lastAccount", v).apply() }
}
