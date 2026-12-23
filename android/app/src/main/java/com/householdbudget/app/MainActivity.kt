package com.householdbudget.app

import android.Manifest
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.List
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val api by lazy { Api.get(this) }
    private val askToNotify = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    /** Refresh this person's reminders; the first time there are some, ask to allow notifications. */
    private suspend fun refreshReminders() {
        if (api.refreshReminders() <= 0 || Reminders.canNotify(this) || Build.VERSION.SDK_INT < 33) return
        val prefs = getSharedPreferences("budget", Context.MODE_PRIVATE)
        if (prefs.getBoolean("askedToNotify", false)) return
        prefs.edit().putBoolean("askedToNotify", true).apply()
        askToNotify.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
    private var retryJob: Job? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { BudgetTheme { Root(api) } }

        // Joining or leaving home Wi-Fi, or Tailscale connecting, changes the phone's network: look again even
        // when connected, since the address in use may have just stopped working (the probe switches to one that answers).
        // Coming back online sends the waiting receipts.
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { recheck(2000) } // let the new connection settle first
            override fun onLost(network: Network) { recheck(0) }
        }
        runCatching { cm.registerDefaultNetworkCallback(cb); networkCallback = cb }

        // signing in (or someone else signing in) brings that person's reminders; signing out takes them away
        lifecycleScope.launch { snapshotFlow { api.userName }.distinctUntilChanged().collect { if (it != null) refreshReminders() } }
    }

    private fun recheck(after: Long) {
        lifecycleScope.launch { delay(after); if (api.userName != null) api.recheck() }
    }

    override fun onResume() {
        super.onResume()
        // coming back to the app: look for the server and send anything waiting, then while it's open look
        // again every 15 seconds when offline (Tailscale can connect without the phone's network changing)
        retryJob?.cancel()
        retryJob = lifecycleScope.launch {
            if (api.userName != null && api.probe()) api.sendPending()
            refreshReminders()
            var n = 0
            while (true) {
                delay(15_000); n++
                if (api.userName == null) continue
                if (api.hosted) {
                    // no server to look for: send what's waiting and notice a sign-in that ended, once a minute
                    if (n % 4 == 0) { api.sendPending(); api.checkHosted() }
                } else if (api.link != Link.Online) api.probe()
                // ones that couldn't get through, once a minute (ones the server refused wait for Send now)
                else if (api.pending.isNotEmpty() && n % 4 == 0) api.sendPending()
            }
        }
    }

    override fun onPause() {
        retryJob?.cancel(); retryJob = null
        super.onPause()
    }

    override fun onDestroy() {
        networkCallback?.let { cb -> runCatching { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(cb) } }
        super.onDestroy()
    }
}

@Composable
fun BudgetTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val ctx = LocalContext.current
    val scheme = when {
        Build.VERSION.SDK_INT >= 31 -> if (dark) dynamicDarkColorScheme(ctx) else dynamicLightColorScheme(ctx)
        dark -> darkColorScheme()
        else -> lightColorScheme()
    }
    MaterialTheme(colorScheme = scheme) { Surface(Modifier.fillMaxSize()) { content() } }
}

@Composable
fun Root(api: Api) {
    // signed in before: open straight away with what's saved and check the session in the background
    var checked by remember { mutableStateOf(api.restoreUser()) }
    LaunchedEffect(Unit) { api.checkSession(); checked = true }
    when {
        !checked -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        api.userName == null -> SignInScreen(api)
        else -> MainTabs(api)
    }
    UpdatePrompt()
}

@Composable
fun MainTabs(api: Api) {
    var tab by rememberSaveable { mutableStateOf(0) }
    Scaffold(
        bottomBar = {
            NavigationBar {
                NavigationBarItem(selected = tab == 0, onClick = { tab = 0 }, icon = { Icon(Icons.Default.Home, null) }, label = { Text("Budget") })
                NavigationBarItem(selected = tab == 1, onClick = { tab = 1 }, icon = { Icon(Icons.Default.List, null) }, label = { Text("Receipts") })
            }
        },
    ) { pad ->
        // consumed here so the screens' own top bars don't add the status and navigation bar space a second time
        Box(Modifier.padding(pad).consumeWindowInsets(pad)) {
            if (tab == 0) BudgetScreen(api) else ReceiptsScreen(api)
        }
    }
}

/** "Samsung SM-S921W": how this phone shows up in the computer's list of paired devices. */
fun deviceName(): String {
    val maker = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
    return if (Build.MODEL.startsWith(Build.MANUFACTURER, ignoreCase = true)) Build.MODEL else "$maker ${Build.MODEL}"
}

@Composable
fun SignInScreen(api: Api) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var mode by rememberSaveable { mutableStateOf("pair") } // pair, typed, password, hosted
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var code by rememberSaveable { mutableStateOf("") }
    var address by rememberSaveable { mutableStateOf(api.serverURL.removePrefix("http://")) }
    var username by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    val prefs = remember { ctx.getSharedPreferences("budget", Context.MODE_PRIVATE) }
    var service by rememberSaveable { mutableStateOf(prefs.getString("hostedService", null) ?: Hosted.DEFAULT_SERVICE) }
    var email by rememberSaveable { mutableStateOf("") }

    fun pairWith(p: PairingCode) {
        busy = true; error = null
        scope.launch {
            try { api.pair(p, deviceName()) } catch (e: Exception) { error = e.message }
            busy = false
        }
    }

    fun scan() {
        error = null
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(ctx, options).startScan()
            .addOnSuccessListener { b ->
                val p = b.rawValue?.let { PairingCode.parse(it) }
                if (p == null) error = "That QR code isn't a Budget pairing code. On the computer, open the Budget app and show its pairing code."
                else pairWith(p)
            }
            .addOnFailureListener { e -> error = "The QR code scanner couldn't start: ${e.message}. You can type the code instead." }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Spacer(Modifier.height(32.dp))
        Text("Budget", style = MaterialTheme.typography.headlineLarge)
        when (mode) {
            "pair" -> {
                Text("Pair this phone with your budget. On the computer, open the Budget app and show its pairing code, then scan it here.")
                Button(onClick = { scan() }, enabled = !busy, modifier = Modifier.fillMaxWidth().height(56.dp)) {
                    Text(if (busy) "Pairing…" else "Scan pairing code", style = MaterialTheme.typography.titleMedium)
                }
                TextButton(onClick = { mode = "typed"; error = null }, enabled = !busy) { Text("Can't scan? Type the code instead") }
            }
            "typed" -> {
                Text("Type the 6-digit code and one of the addresses shown under the pairing code on the computer.")
                OutlinedTextField(code, { v -> code = v.filter { it.isDigit() }.take(6) }, label = { Text("Pairing code") },
                    singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(address, { address = it }, label = { Text("Address (e.g. 192.168.1.20:30080)") },
                    singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth())
                Button(onClick = {
                    val a = PairingCode.normalize(address)
                    if (a == null) error = "That address doesn't look right. Example: 192.168.1.20:30080"
                    else pairWith(PairingCode("", listOf(a), code))
                }, enabled = !busy && PairingCode.isCode(code) && address.isNotBlank(), modifier = Modifier.fillMaxWidth()) {
                    Text(if (busy) "Pairing…" else "Pair")
                }
                TextButton(onClick = { mode = "pair"; error = null }, enabled = !busy) { Text("Scan the code instead") }
            }
            "hosted" -> {
                Text("Sign in with the account your household's budget is shared through. Receipts you scan are locked on this phone and sent to your computer through the service.")
                OutlinedTextField(service, { service = it }, label = { Text("Service address") }, singleLine = true,
                    supportingText = { Text("The website you made your account on.") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(email, { email = it }, label = { Text("Email") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(password, { password = it }, label = { Text("Password") }, singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
                Button(onClick = {
                    busy = true; error = null
                    prefs.edit().putString("hostedService", service).apply()
                    scope.launch {
                        try { api.signInHosted(service, email, password) }
                        catch (e: Exception) { error = if (api.isUnreachable(e)) "Couldn't reach the service. Check the address and your connection." else e.message }
                        busy = false
                    }
                }, enabled = !busy && service.isNotBlank() && email.isNotBlank() && password.isNotEmpty(), modifier = Modifier.fillMaxWidth()) {
                    Text(if (busy) "Signing in…" else "Sign in")
                }
            }
            else -> {
                Text("Sign in with the address you open Household Budget at in a browser. At home that's the server's IP with :30080; with Tailscale it's its Tailscale name, which also works away from home.")
                OutlinedTextField(address, { address = it }, label = { Text("Server address") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(username, { username = it }, label = { Text("Username") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(password, { password = it }, label = { Text("Password") }, singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
                Button(onClick = {
                    busy = true; error = null
                    scope.launch {
                        try { api.login(address, username, password) }
                        catch (e: Exception) { error = if (api.isUnreachable(e)) "Couldn't reach that address. Check it, and that you're on the same Wi-Fi or Tailscale." else e.message }
                        busy = false
                    }
                }, enabled = !busy && address.isNotBlank() && username.isNotBlank() && password.isNotEmpty(), modifier = Modifier.fillMaxWidth()) {
                    Text(if (busy) "Signing in…" else "Sign in")
                }
            }
        }
        if (busy && mode != "hosted") Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(20.dp)); Spacer(Modifier.size(8.dp)); Text("Looking for your budget…") }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Spacer(Modifier.height(24.dp))
        if (mode != "password") TextButton(onClick = { mode = "password"; error = null }, enabled = !busy) { Text("Sign in with a password instead") }
        if (mode == "password" || mode == "hosted") TextButton(onClick = { mode = "pair"; error = null }, enabled = !busy) { Text("Pair with a QR code instead") }
        if (mode != "hosted") {
            Spacer(Modifier.height(8.dp))
            Text("No server of your own?", style = MaterialTheme.typography.titleSmall)
            TextButton(onClick = { mode = "hosted"; error = null }, enabled = !busy) { Text("Sign in to the hosted service") }
            Text("Nothing leaves your phone except to your own budget.", style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Start)
        }
    }
}
