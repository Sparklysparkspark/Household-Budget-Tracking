package com.householdbudget.app

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The hosted service (docs/hosted.md): instead of talking to your own server, the phone posts each receipt as an
 * encrypted action that the household's computers saves. The service only ever holds locked bytes.
 * Plain helpers here (no Android), so they can be tested on the computer.
 */
object Hosted {
    /** The service the app uses unless another is typed in. */
    const val DEFAULT_SERVICE = "https://householdbudget.app"
    @Serializable data class Session(
        val service: String,
        val token: String,
        val key: String, // household key, base64 (Recoverable households only)
        val device: Long,
        val slot: Int,
        val account: String,
        val name: String,
        val household: String,
    )

    class Failure(message: String, val code: Int = 0) : Exception(message)

    // ---------- encryption: byte 1, then AES-256-GCM's 12-byte nonce, ciphertext and 16-byte tag ----------
    private const val VERSION: Byte = 1
    private const val NONCE = 12
    private const val TAG_BITS = 128
    private val random = SecureRandom()

    fun seal(plain: ByteArray, key: ByteArray): ByteArray {
        val nonce = ByteArray(NONCE).also { random.nextBytes(it) }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, nonce))
        return byteArrayOf(VERSION) + nonce + c.doFinal(plain)
    }

    fun open(box: ByteArray, key: ByteArray): ByteArray {
        if (box.size < 1 + NONCE + TAG_BITS / 8 || box[0] != VERSION) throw Failure("That isn't something this app can unlock.")
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, box, 1, NONCE))
        return c.doFinal(box, 1 + NONCE, box.size - 1 - NONCE)
    }

    fun sha256(d: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(d).joinToString("") { "%02x".format(it) }

    /** An id no other device in the household picks: time since 2025 in ms, times 4096, plus this phone's slot. */
    fun newId(slot: Int, nowMs: Long = System.currentTimeMillis()): Long = (nowMs - 1_735_689_600_000L) * 4096 + slot // 2025-01-01

    /**
     * The entry that carries one receipt: the JSON the app would post to its own server, without the photo (sent
     * on its own as a blob) and without `hosted_id` (which becomes the action's id). Plain JSON, sealed by the caller.
     */
    fun receiptEntry(s: Session, receipt: JsonObject, imageSha: String?): JsonObject {
        // the same receipt sent twice (a lost reply) keeps one id: it was made when the scan was saved
        val id = (receipt["hosted_id"] as? JsonPrimitive)?.longOrNull ?: newId(s.slot)
        val body = JsonObject(receipt - "image" - "hosted_id")
        return buildJsonObject {
            put("v", 1); put("device", s.device); put("kind", "changes")
            put("changes", buildJsonArray {})
            put("actions", buildJsonArray {
                add(buildJsonObject {
                    put("type", "receipt"); put("id", id); put("account", s.account)
                    imageSha?.let { put("image", it) }
                    put("body", body)
                })
            })
        }
    }

    /** "example.com/" -> "https://example.com" */
    fun cleanService(raw: String): String {
        var s = raw.trim()
        if (!s.contains("://")) s = "https://$s"
        while (s.endsWith("/")) s = s.dropLast(1)
        return s
    }

    /** Read the sign-in reply, with the same messages as the iPhone app when this phone can't join. */
    fun sessionFrom(service: String, email: String, text: String): Session {
        val j = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
        val token = (j?.get("token") as? JsonPrimitive)?.contentOrNull
        val account = j?.get("account") as? JsonObject
        val device = j?.get("device") as? JsonObject
        if (token == null || account == null || device == null) throw Failure("The service gave an answer this app doesn't understand.")
        val hid = ((j["household"] as? JsonObject)?.get("id") as? JsonPrimitive)?.contentOrNull
            ?: throw Failure("This account isn't in a household yet. Share a budget from your computer, or accept the invite email, then sign in here.")
        val key = (j["key"] as? JsonPrimitive)?.contentOrNull
            ?: throw Failure("This household keeps its key on its devices only (Private). Phones can't join a Private household yet.")
        val s = Session(
            service = service, token = token, key = key,
            device = (device["id"] as? JsonPrimitive)?.longOrNull ?: 0, slot = (device["slot"] as? JsonPrimitive)?.intOrNull ?: 0,
            account = (account["id"] as? JsonPrimitive)?.contentOrNull ?: "",
            name = (account["name"] as? JsonPrimitive)?.contentOrNull ?: email, household = hid,
        )
        if (s.slot <= 0) throw Failure("The service didn't give this phone a place in the household. Try again.")
        return s
    }
}

/**
 * The hosted sign-in and household key, kept on the phone locked with a key in the Android Keystore
 * (which never leaves the phone's secure hardware), and the calls to the service.
 */
class HostedService(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences("hosted", Context.MODE_PRIVATE)
    private val client = OkHttpClient.Builder().cookieJar(CookieJar.NO_COOKIES).retryOnConnectionFailure(true)
        .callTimeout(60, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()

    // ---------- the session, locked with the Keystore ----------
    private val alias = "hosted-session"
    private var cached: Hosted.Session? = null
    private var loaded = false

    private fun keystoreKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build())
        return gen.generateKey()
    }

    @get:Synchronized @set:Synchronized
    var session: Hosted.Session?
        get() {
            if (!loaded) {
                loaded = true
                cached = prefs.getString("session", null)?.let { saved ->
                    runCatching {
                        val box = Base64.getDecoder().decode(saved)
                        val c = Cipher.getInstance("AES/GCM/NoPadding")
                        c.init(Cipher.DECRYPT_MODE, keystoreKey(), GCMParameterSpec(128, box, 0, 12))
                        json.decodeFromString(Hosted.Session.serializer(), String(c.doFinal(box, 12, box.size - 12)))
                    }.getOrNull()
                }
            }
            return cached
        }
        set(v) {
            loaded = true
            cached = v
            if (v == null) { prefs.edit().remove("session").apply(); return }
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.ENCRYPT_MODE, keystoreKey()) // the Keystore picks the nonce
            val box = c.iv + c.doFinal(json.encodeToString(Hosted.Session.serializer(), v).toByteArray())
            prefs.edit().putString("session", Base64.getEncoder().encodeToString(box)).apply()
        }

    // ---------- the service ----------
    private val jsonType = "application/json".toMediaType()
    private val bytesType = "application/octet-stream".toMediaType()

    /** One call. Throws IOException when the service can't be reached, Hosted.Failure when it says no. */
    private suspend fun call(base: String, path: String, method: String = "GET", token: String? = null, body: RequestBody? = null, kind: String? = null): String =
        withContext(Dispatchers.IO) {
            val url = (base + path).toHttpUrlOrNull() ?: throw Hosted.Failure("That service address isn't valid.")
            val req = Request.Builder().url(url).method(method, body).apply {
                token?.let { header("Authorization", "Bearer $it") }
                kind?.let { header("X-Kind", it) }
            }.build()
            val (code, text) = client.newCall(req).execute().use { it.code to (it.body?.string() ?: "") }
            if (code !in 200..299) {
                val msg = runCatching { (json.parseToJsonElement(text).jsonObject["error"] as? JsonPrimitive)?.contentOrNull }.getOrNull()
                if (code == 401 && path != "/v1/login") session = null // signed out on the service's side
                throw Hosted.Failure(msg ?: "The service answered $code.", code)
            }
            text
        }

    /** Sign in with the account made on the service's website. The account has to be in a household already. */
    suspend fun signIn(service: String, email: String, password: String, device: String): Hosted.Session {
        val base = Hosted.cleanService(service)
        val body = buildJsonObject {
            put("email", email.trim()); put("password", password)
            put("device", buildJsonObject { put("name", device); put("kind", "phone") })
        }.toString().toRequestBody(jsonType)
        val s = Hosted.sessionFrom(base, email.trim(), call(base, "/v1/login", "POST", body = body))
        session = s
        return s
    }

    /** Forget the sign-in on the phone at once, then tell the service (best effort). */
    suspend fun signOut() {
        val s = session ?: return
        session = null
        runCatching { call(s.service, "/v1/logout", "POST", s.token, "{}".toRequestBody(jsonType)) }
    }

    /**
     * Send a receipt (the JSON the app would post to its own server): the photo as an encrypted blob, the rest as
     * an encrypted action for the household's computers. Throws IOException when the service can't be reached, so it stays queued.
     */
    suspend fun sendReceipt(bodyJson: String) {
        val s = session ?: throw Hosted.Failure("Not signed in to the hosted service.")
        val key = Base64.getDecoder().decode(s.key)
        val receipt = json.parseToJsonElement(bodyJson).jsonObject
        var imageSha: String? = null
        (receipt["image"] as? JsonPrimitive)?.contentOrNull?.let { b64 ->
            val photo = runCatching { Base64.getDecoder().decode(b64) }.getOrNull() ?: return@let
            val sha = Hosted.sha256(photo)
            call(s.service, "/v1/blobs/$sha", "PUT", s.token, Hosted.seal(photo, key).toRequestBody(bytesType))
            imageSha = sha
        }
        val entry = Hosted.receiptEntry(s, receipt, imageSha).toString().toByteArray()
        call(s.service, "/v1/entries", "POST", s.token, Hosted.seal(entry, key).toRequestBody(bytesType), kind = "changes")
    }

    /**
     * Whether the sign-in still works (it ends when the password is reset or the phone is removed on the website).
     * Null: couldn't reach the service.
     */
    suspend fun check(): Boolean? {
        val s = session ?: return false
        return try { call(s.service, "/v1/me", token = s.token); true }
        catch (e: Hosted.Failure) { if (session == null) false else null }
        catch (e: Exception) { null }
    }
}
