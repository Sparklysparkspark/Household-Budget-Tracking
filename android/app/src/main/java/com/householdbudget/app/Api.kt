package com.householdbudget.app

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import android.webkit.CookieManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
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
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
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
@Serializable data class AddressList(val addresses: List<String> = emptyList())
@Serializable data class SessionInfo(val user: User? = null, val currency: String? = null, val myCurrency: String? = null) { @Serializable data class User(val display_name: String) }

sealed class ApiException(message: String) : Exception(message) {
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
    // anything saved that isn't an address (a pasted link…) is dropped
    var fallbacks by mutableStateOf((prefs.getString("fallbacks", null)?.let { runCatching { json.decodeFromString(ListSerializer(String.serializer()), it) }.getOrNull() } ?: emptyList())
        .filter { it.length < 200 }.mapNotNull { PairingCode.normalize(it) }.distinct())
        private set
    var userName by mutableStateOf<String?>(null)
    /** Checking at start; Offline when the last try couldn't reach the server (not home, no Tailscale, computer off). */
    var link by mutableStateOf(Link.Checking)
        private set
    val offline get() = link == Link.Offline
    /** When the budget (or, before it was ever opened, the receipts list) was last saved on this phone; 0 if never. */
    var savedAt by mutableLongStateOf(lastSaved())
        private set
    /** Goes up each time the server can be reached again, so screens reload. */
    var onlineCount by mutableIntStateOf(0)
        private set
    /** Goes up when waiting receipts were sent, so the receipts list reloads. */
    var sentCount by mutableIntStateOf(0)
        private set
    var pending by mutableStateOf(store.pending())
    /** The hosted service's sign-in, kept locked on the phone. */
    private val hostedService = HostedService(context)
    /** Signed in to the hosted service rather than your own server: receipts go to the household's computers. */
    var hosted by mutableStateOf(hostedService.session != null)
        private set
    /** The service's website, for the account page; null when not using it. */
    val hostedSite: String? get() = if (hosted) hostedService.session?.service else null

    /** Work that outlives a screen: probing, sending waiting receipts, refreshing the saved copy. */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val memory = ProbeMemory()
    private var probing: Deferred<Boolean>? = null
    private var sessionChecked = false

    private fun lastSaved() = store.siteSaved.takeIf { it > 0 } ?: store.synced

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
            // only to the budget's own addresses, never to whatever else happens to be asked
            if (!isBudgetAddress(url)) return emptyList()
            val t = sessionToken ?: return emptyList()
            return listOf(Cookie.Builder().name(SESSION_COOKIE).value(t).hostOnlyDomain(url.host).path("/").httpOnly().build())
        }
    }

    // Retrying on a failed connection matters: the server closes idle connections after a few seconds, and
    // without it the first request after a pause fails on the closed one and looks like being offline.
    private val client = OkHttpClient.Builder().cookieJar(cookieJar).retryOnConnectionFailure(true).build()
    // probes go to addresses that may not be the budget (the home address on someone else's Wi-Fi): no session
    private val quick = client.newBuilder().cookieJar(CookieJar.NO_COOKIES).connectTimeout(Probe.TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .readTimeout(Probe.TIMEOUT_MS, TimeUnit.MILLISECONDS).callTimeout(Probe.TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    private val slow = client.newBuilder().callTimeout(60, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()
    private val reads = client.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()
    val http: OkHttpClient get() = client.newBuilder().callTimeout(30, TimeUnit.SECONDS).build()

    /** Is this the address in use or one of the saved other addresses (same scheme, host and port)? */
    fun isBudgetAddress(url: HttpUrl): Boolean = (listOfNotNull(base) + fallbacks).any { a ->
        a.toHttpUrlOrNull()?.let { it.scheme == url.scheme && it.host == url.host && it.port == url.port } == true
    }

    /** Can't reach the server at all (as opposed to the server saying no). */
    fun isUnreachable(e: Throwable) = e is IOException

    private val jsonType = "application/json".toMediaType()

    /**
     * Should a read go ahead? Connected: yes. Otherwise wait for a probe (a few seconds at most), unless one
     * said "offline" moments ago: then no, at once, so the saved copy shows instead of a long wait.
     */
    private suspend fun mayRead(): Boolean = withContext(Dispatchers.Main.immediate) {
        when {
            link == Link.Online -> true
            link == Link.Offline && probing?.isActive != true && memory.failFast(System.currentTimeMillis()) -> false
            else -> probe()
        }
    }

    private suspend fun request(path: String, method: String = "GET", body: String? = null, at: String? = null): String = withContext(Dispatchers.IO) {
        val root = at ?: base ?: throw ApiException.BadUrl()
        val url = (root + path).toHttpUrlOrNull() ?: throw ApiException.BadUrl()
        if (at == null && method == "GET" && !mayRead()) throw IOException("Can't reach your budget right now.")
        val req = Request.Builder().url(url).header("X-Requested-With", "hf")
            .method(method, if (method == "GET" || method == "HEAD") null else (body ?: "{}").toRequestBody(jsonType))
            .build()
        // reads give up quickly when away from home; sending a photo gets longer
        val c = if (method == "GET") reads else slow
        val (code, text) = try {
            c.newCall(req).execute().use { it.code to (it.body?.string() ?: "") }
        } catch (e: IOException) {
            if (at == null) withContext(Dispatchers.Main) { setLink(false) }
            throw e
        }
        withContext(Dispatchers.Main) {
            if (at == null) setLink(true)
            if (code == 401 && path != "/api/login" && path != "/api/pair" && Probe.isBudgetSignIn(text)) { signedOut(); throw ApiException.NotSignedIn() }
        }
        if (code !in 200..299) {
            val msg = runCatching { json.parseToJsonElement(text).jsonObject["error"]?.let { (it as? JsonPrimitive)?.contentOrNull } }.getOrNull()
            throw ApiException.Server(msg ?: "The server said $code.")
        }
        text
    }

    /** The device was removed on the computer, or the session ran out: back to the sign-in screen. */
    private fun signedOut() {
        signOuts++
        Reminders.clear(appContext)
        userName = null
        sessionToken = null
        prefs.edit().remove("userName").apply()
    }

    /**
     * A quick "are you there?" to one address. Only the budget counts: something else answering there, like the
     * NAS's own admin page on port 80, would otherwise look like being signed out. Cancelling it drops the call at once.
     */
    private suspend fun answers(root: String): Boolean {
        val url = ("$root/api/session").toHttpUrlOrNull() ?: return false
        val req = Request.Builder().url(url).header("X-Requested-With", "hf").header("Cache-Control", "no-cache").build()
        return suspendCancellableCoroutine { cont ->
            val call = quick.newCall(req)
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onResponse(call: Call, response: Response) {
                    val ok = response.use { it.code == 200 && Probe.isBudgetSession(runCatching { it.body?.string() }.getOrNull() ?: "") }
                    if (cont.isActive) cont.resumeWith(Result.success(ok))
                }
                override fun onFailure(call: Call, e: IOException) { if (cont.isActive) cont.resumeWith(Result.success(false)) }
            })
        }
    }

    /**
     * Is the server there? Asks the main address and every other saved one at once, each for a few seconds;
     * the first to answer becomes the main one. Calls made while one is under way share its answer.
     */
    suspend fun probe(): Boolean = withContext(Dispatchers.Main.immediate) {
        if (hosted) { link = Link.Online; return@withContext true } // no server of its own to look for
        val running = probing?.takeIf { it.isActive } ?: scope.async { findServer() }.also { probing = it }
        running.await()
    }

    private suspend fun findServer(): Boolean {
        val main = base ?: return false
        val all = (listOf(main) + fallbacks).distinct()
        // the address in use gets a head start, so at home a quick Tailscale answer doesn't take over
        val winner = Probe.first(all, preferred = main) { answers(it) }
        if (winner != null && winner != main) setServer(winner, all.filter { it != winner })
        setLink(winner != null)
        return winner != null
    }

    /** The Retry button: show "Connecting…" and probe now. */
    fun retry() {
        if (probing?.isActive != true) link = Link.Checking
        scope.launch { probe() }
    }

    /** Probe in the background without showing "Connecting…" (the banner only changes if the answer does). */
    fun recheck() { scope.launch { probe() } }

    /** The Budget page couldn't load: treat the server as gone until a probe finds it again. */
    fun lostConnection() = setLink(false)

    private fun setLink(online: Boolean) {
        memory.record(online, System.currentTimeMillis())
        val was = link
        link = if (online) Link.Online else Link.Offline
        if (online && was != Link.Online) cameOnline()
    }

    /** Reachable again (or for the first time since opening): catch up on everything that waited. */
    private fun cameOnline() {
        onlineCount++
        scope.launch {
            if (!sessionChecked && !checkingSession) checkSession()
            sendPending()
            // keep the review's choices on the phone too, so they're there the first time it's used offline
            runCatching { categories(); buckets() }
            saveBudgetForOffline()
        }
    }

    private fun setServer(main: String, others: List<String>) {
        serverURL = main
        fallbacks = others
        prefs.edit().putString("serverURL", main).putString("fallbacks", json.encodeToString(ListSerializer(String.serializer()), others)).apply()
    }

    /**
     * Whoever was signed in last, straight from the phone, so the app opens without waiting for the network.
     * False only when there is a session but no saved name, so it has to be asked for.
     */
    fun restoreUser(): Boolean {
        if (hosted) { userName = prefs.getString("userName", null) ?: hostedService.session?.name; link = Link.Online; return true }
        if (base == null || sessionToken == null) return true
        if (userName == null) userName = prefs.getString("userName", null)
        return userName != null
    }

    suspend fun checkSession() {
        if (hosted) { restoreUser(); return }
        if (base == null) return
        if (sessionToken == null) { userName = null; return }
        if (userName == null) userName = prefs.getString("userName", null)
        checkingSession = true
        try { verifySession() } finally { checkingSession = false }
    }

    private var checkingSession = false

    private suspend fun verifySession() {
        // away from home: stay "signed in" with what was saved, so the saved numbers and scanning still work
        if (link != Link.Online && !probe()) return
        try {
            val s = json.decodeFromString(SessionInfo.serializer(), request("/api/session"))
            userName = s.user?.display_name
            sessionChecked = true
            if (s.user != null) rememberCurrencies(s)
            if (userName == null) signedOut() else { prefs.edit().putString("userName", userName).apply(); scope.launch { learnAddresses() } }
        } catch (e: ApiException.NotSignedIn) {
        } catch (e: Exception) {
            userName = prefs.getString("userName", null)
        }
    }

    /**
     * Ask the server which addresses it has been reached at (e.g. home and Tailscale) and keep them as
     * fallbacks, so the app can switch between them on its own. An older server without the list: nothing new.
     * Run in the app's own scope: signing in closes the sign-in screen, which would cancel it.
     */
    private suspend fun learnAddresses() {
        val main = base ?: return
        val text = try { request("/api/addresses") } catch (e: Exception) { return }
        val reported = runCatching { json.decodeFromString(AddressList.serializer(), text).addresses }.getOrNull() ?: return
        val merged = Probe.merge(main, fallbacks, reported)
        if (merged != fallbacks) setServer(main, merged)
    }

    /** The budget's currency, and the one this person usually pays in (both learned from the server at sign-in). */
    val homeCurrency: String get() = prefs.getString("homeCurrency", null) ?: "CAD"
    val myCurrency: String get() = prefs.getString("myCurrency", null) ?: homeCurrency

    private fun rememberCurrencies(s: SessionInfo) {
        val c = s.currency ?: return // an older server: keep what's saved
        prefs.edit().putString("homeCurrency", c).apply {
            if (s.myCurrency != null) putString("myCurrency", s.myCurrency) else remove("myCurrency")
        }.apply()
    }

    /** Sign in to the hosted service (the account made on its website, already in a household). */
    suspend fun signInHosted(service: String, email: String, password: String) {
        val s = hostedService.signIn(service, email, password, deviceName())
        // the phone can't see the budget's currency here: receipts always say theirs, and the computer converts
        if (prefs.getString("myCurrency", null) == null) {
            runCatching { java.util.Currency.getInstance(java.util.Locale.getDefault()).currencyCode }.getOrNull()
                ?.let { prefs.edit().putString("myCurrency", it).apply() }
        }
        hosted = true
        userName = s.name
        prefs.edit().putString("userName", s.name).apply()
        sessionChecked = true
        link = Link.Online
        scope.launch { sendPending() } // receipts kept from a sign-in that ended
    }

    /** The hosted sign-in stopped working on the service's side. Waiting receipts are kept for the next sign-in. */
    private fun hostedEnded() {
        hostedService.session = null
        hosted = false
        userName = null
        prefs.edit().remove("userName").apply()
    }

    /** Is the hosted sign-in still good? Signs the phone out when the service says it ended. */
    suspend fun checkHosted() {
        if (hosted && hostedService.check() == false) hostedEnded()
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
        // ask them all at once, then start with the one that answered first
        val first = Probe.first(p.addresses) { answers(it) }
        val order = if (first == null) emptyList() else listOf(first) + p.addresses.filter { it != first }
        for (addr in order) {
            if (addr != first && !answers(addr)) continue
            val text = try {
                request("/api/pair", "POST", body, at = addr)
            } catch (e: IOException) { continue } // dropped right after answering: try the next address
            val info = runCatching { json.decodeFromString(SessionInfo.serializer(), text) }.getOrNull()
            info?.let { rememberCurrencies(it) }
            val name = info?.user?.display_name
            setServer(addr, p.addresses.filter { it != addr })
            userName = name ?: "you"
            prefs.edit().putString("userName", userName).apply()
            sessionChecked = true
            setLink(true)
            scope.launch { learnAddresses() }
            return
        }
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

    /**
     * Signed out on the phone at once. The server is told in the background and only waited on for a few
     * seconds: when it can't be reached, signing out mustn't hang (the sign-in is gone from the phone anyway).
     */
    suspend fun logout() {
        if (hosted) {
            hosted = false
            signedOut()
            // waiting receipts belong to whoever scanned them: never send them as the next person
            store.clearOutbox()
            pending = store.pending()
            sessionChecked = false
            scope.launch { hostedService.signOut() } // forgotten on the phone at once; the service is told in the background
            return
        }
        val token = sessionToken
        val root = base
        signedOut()
        store.clearSite()
        // waiting receipts belong to whoever scanned them: never send them as the next person
        store.clearOutbox()
        pending = store.pending()
        savedAt = 0
        sessionChecked = false
        CookieManager.getInstance().removeAllCookies(null)
        if (token != null && root != null) scope.launch(Dispatchers.IO) {
            val url = ("$root/api/logout").toHttpUrlOrNull() ?: return@launch
            val req = Request.Builder().url(url).header("X-Requested-With", "hf").header("Cookie", "$SESSION_COOKIE=$token")
                .post("{}".toRequestBody(jsonType)).build()
            runCatching { quick.newCall(req).execute().close() }
        }
    }

    /** Add an address by hand, like the Tailscale one (nas.tailnet.ts.net:30080 or 100.x.x.x:30080). */
    fun addAddress(text: String): Boolean {
        val main = base ?: return false
        val a = PairingCode.normalize(text) ?: return false
        val merged = Probe.merge(main, fallbacks, listOf(a))
        if (merged != fallbacks) setServer(main, merged)
        retry()
        return true
    }
    fun removeAddress(a: String) { base?.let { setServer(it, fallbacks.filter { f -> f != a }) } }

    /** The session as a Cookie header value for a download from the budget itself; null for any other address. */
    fun sessionCookieFor(url: String): String? {
        val u = url.toHttpUrlOrNull() ?: return null
        if (!isBudgetAddress(u)) return null
        return sessionToken?.let { "$SESSION_COOKIE=$it" }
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
        val before = signOuts
        return try {
            request(path).also {
                // signed out while this was on its way: don't save the last person's data
                val kept = synchronized(store) {
                    if (signOuts != before) false
                    else { store.save(it, file); store.synced = System.currentTimeMillis(); true }
                }
                if (kept) savedAt = lastSaved()
            }
        } catch (e: IOException) {
            store.load(file) ?: throw e
        }
    }

    suspend fun receipts(): List<Receipt> = json.decodeFromString(ListSerializer(Receipt.serializer()), cachedGet("/api/receipts", "receipts.json"))
    suspend fun categories(): List<SpendCategory> = json.decodeFromString(ListSerializer(SpendCategory.serializer()), cachedGet("/api/categories", "categories.json"))
    suspend fun buckets(): List<Bucket> = json.decodeFromString(ListSerializer(Bucket.serializer()), cachedGet("/api/buckets", "buckets.json"))

    /** What was saved on the phone last time, without asking the server (empty if nothing yet). */
    private fun <T> saved(file: String, s: kotlinx.serialization.KSerializer<T>): List<T> =
        store.load(file)?.let { runCatching { json.decodeFromString(ListSerializer(s), it) }.getOrNull() } ?: emptyList()
    fun savedReceipts() = saved("receipts.json", Receipt.serializer())
    fun savedCategories() = saved("categories.json", SpendCategory.serializer())
    fun savedBuckets() = saved("buckets.json", Bucket.serializer())

    /**
     * Save a checked receipt: kept on the phone first (so the review can close at once), then sent in the
     * background. The server links it to its bank transaction when one matches; otherwise it can be matched
     * from the receipts list later. A refusal (e.g. "already saved") stays on the waiting item.
     */
    suspend fun saveReceipt(image: ByteArray?, parsed: ParsedReceipt, ocrText: String) {
        withContext(Dispatchers.IO) {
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
                parsed.date?.let { put("date", it.toString()) }
                parsed.total?.let { put("total", it) }
                // another currency: converted on the server (or the household's computer, which always wants to know)
                parsed.currency?.let { if (hosted || it != homeCurrency) put("currency", it) }
                hostedService.session?.takeIf { hosted }?.let { put("hosted_id", Hosted.newId(it.slot)) } // kept on a retry
                image?.let { put("image", Base64.encodeToString(it, Base64.NO_WRAP)) }
            }
            store.addPending(body.toString(), parsed.store, parsed.total, parsed.date?.toString())
        }
        pending = store.pending()
        scope.launch { sendPending() }
    }

    private var sending = false
    /** The waiting receipt being sent right now, if any (it can't be deleted until that's done). */
    var sendingId by mutableStateOf<String?>(null)
        private set
    /** Goes up on every sign-out, so a download that started before one doesn't save the old person's data. */
    @Volatile private var signOuts = 0

    /**
     * Send receipts waiting on the phone. Safe to call often; stops at the first one that can't get through.
     * One the server refused (e.g. "already saved") is only tried again when asked (`retryRefused`, the Send now button).
     */
    private val pausedIds = HashSet<String>()
    private var pausedAt = 0L
    suspend fun sendPending(retryRefused: Boolean = false) {
        if (sending || (base == null && !hosted) || userName == null || store.pending().isEmpty()) return
        sending = true
        var sent = 0
        try {
            if (!hosted && link != Link.Online && !probe()) return
            // read the list again each time, so a receipt saved while these are sending goes too
            val tried = HashSet<String>()
            while (true) {
                // paused (402, the household's hosted plan): tried again by itself every 10 minutes, so receipts go once it's paid
                val pausedRetry = hosted && System.currentTimeMillis() - pausedAt > 10 * 60_000L
                val p = store.pending().firstOrNull { it.id !in tried && (retryRefused || it.lastError == null || (pausedRetry && it.id in pausedIds)) } ?: break
                tried += p.id
                val body = store.body(p)
                if (body == null) { store.remove(p); continue }
                sendingId = p.id
                if (hosted) {
                    try { hostedService.sendReceipt(body); store.remove(p); pausedIds -= p.id; sent++ }
                    catch (e: IOException) { return } // couldn't reach the service: kept for later
                    catch (e: Hosted.Failure) {
                        if (hostedService.session == null) { hostedEnded(); return }
                        store.note(p, e.message ?: "The service refused it.")
                        if (e.code == 402) { pausedIds += p.id; pausedAt = System.currentTimeMillis(); pending = store.pending(); return }
                    }
                    catch (e: Exception) {
                        if (hostedService.session == null) { hostedEnded(); return } // signed out there: kept for the next sign-in
                        store.note(p, e.message ?: "The service refused it.")
                    }
                    pending = store.pending()
                    continue
                }
                try { request("/api/receipts", "POST", body); store.remove(p); sent++ }
                catch (e: IOException) { return }
                catch (e: ApiException.NotSignedIn) { return }
                catch (e: Exception) { store.note(p, e.message ?: "The server refused it.") } // keep it and show why
                pending = store.pending()
            }
        } finally {
            sending = false
            sendingId = null
            pending = store.pending()
            if (sent > 0) sentCount++
        }
    }

    /** A queued scan the server held back because one like it is already saved: send it anyway. */
    suspend fun sendAnyway(p: PendingScan) {
        val data = store.body(p) ?: return
        val obj = json.parseToJsonElement(data).jsonObject
        val body = JsonObject(obj + ("allow_duplicate" to JsonPrimitive(true))).toString()
        sendingId = p.id
        try { request("/api/receipts", "POST", body) } finally { sendingId = null }
        store.remove(p); pending = store.pending(); sentCount++
    }

    fun removePending(p: PendingScan) {
        if (p.id == sendingId) return // already on its way; deleting now wouldn't stop the server saving it
        store.remove(p); pending = store.pending()
    }

    /** Refresh the copy of the budget kept for offline viewing. */
    private var savingSite = false

    suspend fun saveBudgetForOffline() {
        val b = base ?: return
        if (link != Link.Online || savingSite) return
        savingSite = true
        val before = signOuts
        try { if (OfflineSite.refresh(store, http, b) { signOuts == before }) savedAt = lastSaved() } finally { savingSite = false }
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
