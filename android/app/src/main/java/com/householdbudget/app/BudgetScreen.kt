package com.householdbudget.app

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

/** The website's own pages (overview, charts, suggestions), shown inside the app and already signed in. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BudgetScreen(api: Api) {
    val scope = rememberCoroutineScope()
    /** null while checking; true = live from the server; false = the copy saved on this phone */
    var live by remember { mutableStateOf<Boolean?>(null) }
    var reloadToken by remember { mutableIntStateOf(0) }

    suspend fun check() {
        api.checkSession()
        live = !api.offline
    }
    LaunchedEffect(Unit) { check() }

    Scaffold(topBar = {
        TopAppBar(title = { Text("Budget") }, actions = {
            IconButton(onClick = { scope.launch { check(); reloadToken++ } }) { Icon(Icons.Default.Refresh, "Reload") }
        })
    }) { pad ->
        Box(Modifier.padding(pad).fillMaxSize(), contentAlignment = Alignment.Center) {
            val base = api.base
            when {
                base == null -> Text("No server address set.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                live == null -> CircularProgressIndicator()
                live == true -> key("live", base) {
                    WebPage(api, base + "/", reloadToken, savedAt = null) { scope.launch { api.saveBudgetForOffline() } }
                }
                OfflineSite.available(api.store) -> key("saved") { WebPage(api, OfflineSite.URL, reloadToken, savedAt = api.store.siteSaved) }
                else -> Column(Modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("Can't reach your budget", style = MaterialTheme.typography.titleMedium)
                    Text("Nothing is saved on this phone yet. Open this tab once at home (or on Tailscale) and your numbers are kept for when you're away.",
                        textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun WebPage(api: Api, url: String, reloadToken: Int, savedAt: Long?, onLoaded: (() -> Unit)? = null) {
    var web by remember { mutableStateOf<WebView?>(null) }
    var canGoBack by remember { mutableStateOf(false) }
    var lastToken by remember { mutableIntStateOf(reloadToken) }
    // file inputs on the website (bank statement imports, documents)
    var fileCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        fileCallback?.onReceiveValue(uris.toTypedArray()); fileCallback = null
    }

    BackHandler(enabled = canGoBack) { web?.goBack() }

    AndroidView(modifier = Modifier.fillMaxSize(), factory = { ctx ->
        WebView(ctx).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                    if (savedAt != null) OfflineSite.serve(api.store, request) else null

                override fun onPageStarted(view: WebView, u: String?, favicon: Bitmap?) { canGoBack = view.canGoBack() }

                override fun onPageFinished(view: WebView, u: String?) {
                    canGoBack = view.canGoBack()
                    if (savedAt != null) {
                        val note = "Offline: your numbers as of ${DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(savedAt))}. Changes need a connection to home."
                        val js = "(function(){if(document.getElementById('hb-offline'))return;var b=document.createElement('div');b.id='hb-offline';b.textContent=${org.json.JSONObject.quote(note)};" +
                            "b.style.cssText='position:sticky;top:0;z-index:9999;padding:8px 12px;background:#5a4300;color:#fff;font:600 13px sans-serif;text-align:center';document.body.prepend(b);})();"
                        view.evaluateJavascript(js, null)
                    } else onLoaded?.invoke()
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                    fileCallback?.onReceiveValue(null)
                    fileCallback = callback
                    val type = params.acceptTypes.firstOrNull { it.isNotBlank() && it.contains('/') } ?: "*/*"
                    runCatching { picker.launch(type) }.onFailure { fileCallback = null; callback.onReceiveValue(null) }
                    return true
                }
            }
            if (savedAt == null) api.shareSessionWithWebView() // opens signed in with the app's session
            loadUrl(url)
            web = this
        }
    }, update = {
        if (lastToken != reloadToken) { lastToken = reloadToken; it.reload() }
    })
}
