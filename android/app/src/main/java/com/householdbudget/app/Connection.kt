package com.householdbudget.app

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** Whether the budget server can be reached right now. */
enum class Link { Checking, Online, Offline }

object Probe {
    private fun obj(text: String) = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull()
    /** The budget's /api/session reply always says whether it needs setting up; the NAS's own admin page doesn't. */
    fun isBudgetSession(text: String) = (obj(text)?.get("needsSetup") as? JsonPrimitive)?.booleanOrNull != null
    /**
     * "Please sign in" from the budget itself (its JSON error for a missing or expired session), not a 401 from some
     * other page at that address or a different refusal.
     */
    fun isBudgetSignIn(text: String) = (obj(text)?.get("error") as? JsonPrimitive)?.let { it.isString && it.content == "Please sign in" } == true

    /** How long the address in use is asked on its own before the others are asked too. */
    const val HEAD_START_MS = 400L
    /** How long one address gets to answer before it counts as not there. */
    const val TIMEOUT_MS = 3_000L
    /** How long an "offline" answer is trusted, so reads fail at once instead of each waiting for a timeout. */
    const val TRUST_OFFLINE_MS = 15_000L

    /**
     * Ask every address at once and return the first that answers (or null if none do). Away from home the
     * home address often gets no answer at all, so asking one after another would add up the waits.
     * The `preferred` address (the one in use) gets a short head start, so it wins whenever it answers promptly.
     */
    suspend fun first(addresses: List<String>, preferred: String? = null, headStartMs: Long = HEAD_START_MS, answers: suspend (String) -> Boolean): String? = coroutineScope {
        if (addresses.isEmpty()) return@coroutineScope null
        val winner = CompletableDeferred<String?>()
        val tries = addresses.distinct().map { a ->
            launch {
                if (preferred != null && a != preferred) delay(headStartMs)
                if (runCatching { answers(a) }.getOrDefault(false)) winner.complete(a)
            }
        }
        launch { tries.joinAll(); winner.complete(null) }
        winner.await().also { coroutineContext.cancelChildren() } // stop the slower ones
    }

    /**
     * The saved other addresses plus the ones the server says it has been reached at (home, Tailscale, ...):
     * written like the pairing code's, without the one in use, no repeats, at most 8 addresses in all.
     */
    fun merge(current: String, saved: List<String>, reported: List<String>): List<String> =
        (saved + reported).mapNotNull { PairingCode.normalize(it) }.distinct().filter { it != current }.take(7)
}

/** The last probe's answer, and whether it still says "offline" (so a read can give up without trying). */
class ProbeMemory(private val trustOfflineMs: Long = Probe.TRUST_OFFLINE_MS) {
    var online: Boolean? = null
        private set
    var at: Long = 0
        private set

    fun record(online: Boolean, now: Long) { this.online = online; at = now }
    fun failFast(now: Long) = online == false && now - at < trustOfflineMs
}

object Banner {
    /** "just now", "5 minutes ago", "yesterday", "3 days ago". */
    fun ago(then: Long, now: Long): String {
        val mins = ((now - then).coerceAtLeast(0)) / 60_000
        return when {
            mins < 1 -> "just now"
            mins < 60 -> if (mins == 1L) "1 minute ago" else "$mins minutes ago"
            mins < 24 * 60 -> (mins / 60).let { if (it == 1L) "1 hour ago" else "$it hours ago" }
            mins < 48 * 60 -> "yesterday"
            else -> "${mins / (24 * 60)} days ago"
        }
    }

    /** The banner's main line, or null when connected (no banner). */
    fun text(link: Link, savedAt: Long, now: Long): String? = when (link) {
        Link.Online -> null
        Link.Checking -> "Connecting to your budget…"
        Link.Offline -> if (savedAt > 0) "Can't reach your budget. Showing what was saved ${ago(savedAt, now)}. Trying again…"
        else "Can't reach your budget. Nothing is saved on this phone yet. Trying again…"
    }

    fun waiting(n: Int): String? = when (n) {
        0 -> null
        1 -> "1 receipt waiting to send"
        else -> "$n receipts waiting to send"
    }
}

/** One small strip at the top of the Budget and Receipts screens; nothing at all when connected. */
@Composable
fun ConnectionBanner(api: Api) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(30_000); now = System.currentTimeMillis() } } // keep "5 minutes ago" current
    val text = Banner.text(api.link, api.savedAt, maxOf(now, System.currentTimeMillis())) ?: return
    val offline = api.link == Link.Offline
    val bg = if (offline) MaterialTheme.colorScheme.tertiaryContainer else MaterialTheme.colorScheme.surfaceVariant
    val fg = if (offline) MaterialTheme.colorScheme.onTertiaryContainer else MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().background(bg).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        if (!offline) { CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = fg); Spacer(Modifier.width(8.dp)) }
        Column(Modifier.weight(1f)) {
            Text(text, style = MaterialTheme.typography.bodySmall, color = fg)
            Banner.waiting(api.pending.size)?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = fg) }
        }
        if (offline) TextButton(onClick = { api.retry() }) { Text("Retry") }
    }
}
