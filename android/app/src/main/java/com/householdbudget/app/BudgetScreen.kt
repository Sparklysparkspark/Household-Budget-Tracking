package com.householdbudget.app

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.webkit.URLUtil
import android.widget.Toast
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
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
import androidx.compose.foundation.layout.fillMaxWidth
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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * The website's own pages (overview, charts, suggestions), shown inside the app and already signed in.
 * The copy saved on this phone shows straight away while connecting, and stays when the server can't be reached.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BudgetScreen(api: Api) {
    var reloadToken by remember { mutableIntStateOf(0) }
    val saved = remember(api.savedAt) { OfflineSite.available(api.store) }

    Scaffold(topBar = {
        TopAppBar(title = { Text("Budget") }, actions = {
            if (!api.hosted) IconButton(onClick = {
                // reloading also asks the server, so a page stuck on a silent address gives way to the saved copy within seconds
                if (api.link == Link.Online) { reloadToken++; api.recheck() } else api.retry()
            }) { Icon(Icons.Default.Refresh, "Reload") }
        })
    }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            ConnectionBanner(api)
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                val base = api.base
                when {
                    // the hosted service keeps no readable budget: the household's computer has it
                    api.hosted -> Column(Modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("Your budget is on your computer", style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
                        Text("With the hosted service, this phone sends receipts to your household's computer, which keeps the budget. Open the app there to see it.",
                            textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    base == null -> Text("No server address set.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    api.link == Link.Online -> key("live", base) {
                        WebPage(api, base + "/", reloadToken, saved = false, onLoaded = { scope -> scope.launch { api.saveBudgetForOffline() } })
                    }
                    saved -> key("saved") { WebPage(api, OfflineSite.URL, reloadToken, saved = true) }
                    api.link == Link.Checking -> CircularProgressIndicator()
                    else -> Column(Modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("Nothing saved yet", style = MaterialTheme.typography.titleMedium)
                        Text("Open this tab once at home (or on Tailscale) and your numbers are kept for when you're away.",
                            textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun WebPage(api: Api, url: String, reloadToken: Int, saved: Boolean, onLoaded: ((CoroutineScope) -> Unit)? = null) {
    val scope = rememberCoroutineScope()
    var web by remember { mutableStateOf<WebView?>(null) }
    var canGoBack by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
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
                    if (saved) OfflineSite.serve(api.store, request) else null

                override fun onPageStarted(view: WebView, u: String?, favicon: Bitmap?) { canGoBack = view.canGoBack() }

                override fun onPageFinished(view: WebView, u: String?) {
                    canGoBack = view.canGoBack()
                    if (!saved && !failed) onLoaded?.invoke(scope)
                }

                // the live page couldn't load (connection dropped): mark offline, which swaps in the saved copy
                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (!saved && request.isForMainFrame) { failed = true; api.lostConnection() }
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
            // documents, receipt photos and CSV exports: handed to Android's downloads (with a notification when done)
            setDownloadListener { u, userAgent, disposition, mime, _ -> download(ctx, api, u, userAgent, disposition, mime) }
            if (!saved) api.shareSessionWithWebView() // opens signed in with the app's session
            loadUrl(url)
            web = this
        }
    }, update = {
        if (lastToken != reloadToken) { lastToken = reloadToken; it.reload() }
    })
}

/**
 * Download a file the budget page links to. The session goes along only when it's the budget's own address.
 * Files the page makes itself (blob: links) and the saved offline copy can't be handed over: say so instead.
 */
private fun download(ctx: Context, api: Api, url: String, userAgent: String?, disposition: String?, mime: String?) {
    val uri = Uri.parse(url)
    if (uri.scheme != "http" && uri.scheme != "https" || uri.host == OfflineSite.HOST) {
        Toast.makeText(ctx, "That file can't be downloaded here. Open the budget in a browser to get it.", Toast.LENGTH_LONG).show()
        return
    }
    val name = URLUtil.guessFileName(url, disposition, mime)
    val req = DownloadManager.Request(uri)
        .setTitle(name)
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
    mime?.takeIf { it.isNotBlank() }?.let { req.setMimeType(it) }
    userAgent?.let { req.addRequestHeader("User-Agent", it) }
    api.sessionCookieFor(url)?.let { req.addRequestHeader("Cookie", it) }
    // Android 10 and later: the shared Downloads folder needs no permission; before that, the app's own folder
    if (Build.VERSION.SDK_INT >= 29) req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
    else req.setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, name)
    runCatching { (ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(req) }
        .onSuccess { Toast.makeText(ctx, "Downloading $name", Toast.LENGTH_SHORT).show() }
        .onFailure { Toast.makeText(ctx, "Couldn't download that file.", Toast.LENGTH_LONG).show() }
}
