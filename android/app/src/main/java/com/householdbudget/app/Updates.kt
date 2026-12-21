package com.householdbudget.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

// Apps installed from a download can't update themselves, so: once a day, look at the newest release's
// latest-android.json and, if it names a newer version, offer to download it.
object Updates {
    private const val BASE = "https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download"
    const val APK = "$BASE/Household-Budget-Android.apk"
    private const val INFO = "$BASE/latest-android.json"
    private const val DAY = 24 * 3600 * 1000L

    /** "1.10.0" is newer than "1.9.2". */
    fun newer(a: String, b: String): Boolean {
        val x = a.removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
        val y = b.removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until 3) {
            val p = x.getOrElse(i) { 0 }; val q = y.getOrElse(i) { 0 }
            if (p != q) return p > q
        }
        return false
    }

    fun current(ctx: Context): String =
        runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: "0"

    // a plain client of its own: the budget's session must never go to GitHub
    private val http by lazy { OkHttpClient.Builder().callTimeout(30, TimeUnit.SECONDS).build() }

    /** The newer version to offer, or null (none, already offered today, or no internet). */
    suspend fun check(ctx: Context): String? = withContext(Dispatchers.IO) {
        val prefs = ctx.getSharedPreferences("updates", Context.MODE_PRIVATE)
        if (System.currentTimeMillis() - prefs.getLong("checked", 0) < DAY) return@withContext null
        runCatching {
            http.newCall(Request.Builder().url(INFO).build()).execute().use { r ->
                if (!r.isSuccessful) return@runCatching null
                val v = JSONObject(r.body?.string() ?: "").optString("version")
                prefs.edit().putLong("checked", System.currentTimeMillis()).apply()
                v.takeIf { it.isNotBlank() && newer(it, current(ctx)) }
            }
        }.getOrNull()
    }
}

@Composable
fun UpdatePrompt() {
    val ctx = LocalContext.current
    var offer by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { offer = Updates.check(ctx) }
    val v = offer ?: return
    AlertDialog(
        onDismissRequest = { offer = null },
        title = { Text("Household Budget $v is available") },
        text = { Text("You have ${Updates.current(ctx)}. Download it, then open the file to install. Your scans and sign-in are kept.") },
        confirmButton = {
            TextButton(onClick = {
                offer = null
                runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Updates.APK))) }
            }) { Text("Download") }
        },
        dismissButton = { TextButton(onClick = { offer = null }) { Text("Later") } },
    )
}
