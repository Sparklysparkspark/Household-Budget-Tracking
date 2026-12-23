package com.householdbudget.app

import android.app.Activity
import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextButton
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date
import java.util.Locale

/** A photo taken or picked, read on the phone, waiting for review. */
class Scan(val image: Bitmap, val lines: List<String>, val parsed: ParsedReceipt)

private val cad: NumberFormat = NumberFormat.getCurrencyInstance(Locale.CANADA)
fun money(v: Double, hide: Boolean = false) = if (hide) "$•••" else cad.format(v)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReceiptsScreen(api: Api) {
    val ctx = LocalContext.current
    val uri = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    var receipts by remember { mutableStateOf(api.savedReceipts()) } // the last list straight away, then the live one
    var refreshing by remember { mutableStateOf(false) }
    var reading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var scan by remember { mutableStateOf<Scan?>(null) }
    val queue = remember { mutableStateListOf<Bitmap>() } // separate receipts still to review
    var scannedPages by remember { mutableStateOf<List<Bitmap>>(emptyList()) } // several pages: ask how to treat them
    var deleting by remember { mutableStateOf<Receipt?>(null) }
    var matching by remember { mutableStateOf<Receipt?>(null) }
    var addingExpense by remember { mutableStateOf(false) }
    var hide by remember { mutableStateOf(api.hideAmounts) }
    var accountMenu by remember { mutableStateOf(false) }
    var addresses by remember { mutableStateOf(false) }
    var confirmSignOut by remember { mutableStateOf(false) }

    suspend fun load() {
        if (api.hosted) return // the household's computer keeps the receipts; the service can't show them
        try { receipts = api.receipts(); error = null }
        catch (e: Exception) { if (!api.isUnreachable(e)) error = e.message } // offline: the banner says so; keep the last list
    }

    suspend fun read(img: Bitmap) {
        reading = true
        try {
            val lines = Ocr.lines(img)
            scan = Scan(img, lines, ReceiptParser.parse(lines))
        } catch (e: Exception) { error = "Couldn't read that photo: ${e.message}" }
        reading = false
    }

    /** Review the next receipt in the queue, if any. */
    fun next() {
        if (scan != null || queue.isEmpty()) return
        val img = queue.removeAt(0)
        scope.launch { read(img) }
    }

    val scanLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { res ->
        if (res.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val pages = GmsDocumentScanningResult.fromActivityResultIntent(res.data)?.pages ?: return@rememberLauncherForActivityResult
        scope.launch {
            reading = true
            val imgs = pages.mapNotNull { Images.load(ctx, it.imageUri) }
            reading = false
            if (imgs.size > 1) scannedPages = imgs else imgs.firstOrNull()?.let { read(it) }
        }
    }
    val pickLauncher = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch { Images.load(ctx, uri)?.let { read(it) } ?: run { error = "Couldn't open that photo." } }
    }

    fun startScan() {
        error = null
        val options = GmsDocumentScannerOptions.Builder()
            .setGalleryImportAllowed(true)
            .setPageLimit(10)
            .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
            .build()
        val activity = ctx as? Activity ?: return
        GmsDocumentScanning.getClient(options).getStartScanIntent(activity)
            .addOnSuccessListener { scanLauncher.launch(IntentSenderRequest.Builder(it).build()) }
            .addOnFailureListener { e -> error = "The scanner couldn't start (${e.message}). Choose a photo instead." }
    }

    // again when the server is back, and after waiting receipts were sent
    LaunchedEffect(api.onlineCount, api.sentCount) { load() }

    if (addresses) AddressesDialog(api) { addresses = false }
    Scaffold(topBar = {
        TopAppBar(
            title = { Text("Receipts") },
            actions = {
                TextButton(onClick = { hide = !hide; api.hideAmounts = hide }) { Text(if (hide) "Show $" else "Hide $") }
                // adding an expense needs a budget server to answer; the hosted service only carries receipts
                if (!api.hosted) IconButton(onClick = { addingExpense = true }) { Icon(Icons.Default.Add, "Add an expense") }
                Box {
                    IconButton(onClick = { accountMenu = true }) { Icon(Icons.Default.AccountCircle, "Account") }
                    DropdownMenu(accountMenu, { accountMenu = false }) {
                        DropdownMenuItem(text = { Text(if (api.hosted) "${api.userName ?: ""} · hosted service" else "Signed in as ${api.userName ?: ""}") }, onClick = {}, enabled = false)
                        if (!api.hosted) DropdownMenuItem(text = { Text("Server addresses") }, onClick = { accountMenu = false; addresses = true })
                        // the account page on the service's website: deleting there asks for the password again
                        api.hostedSite?.let { site ->
                            DropdownMenuItem(text = { Text("Manage or delete account") }, onClick = {
                                accountMenu = false; runCatching { uri.openUri("$site/account.html#delete") }
                            })
                        }
                        DropdownMenuItem(text = { Text("Sign out", color = MaterialTheme.colorScheme.error) }, onClick = {
                            accountMenu = false
                            // receipts still waiting are deleted by signing out: ask first
                            if (api.pending.isNotEmpty()) confirmSignOut = true else scope.launch { api.logout() }
                        })
                    }
                }
            },
        )
    }) { pad ->
        Column(Modifier.padding(pad)) {
        ConnectionBanner(api)
        PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; api.sendPending(); load(); refreshing = false } }, modifier = Modifier.weight(1f)) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (api.pending.isNotEmpty()) {
                    item { SectionTitle("Waiting to send (${api.pending.size})") }
                    items(api.pending, key = { it.id }) { p ->
                        Card {
                            Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(p.store.ifEmpty { "Receipt" }, fontWeight = FontWeight.Medium)
                                    Text(p.lastError ?: "Scanned ${DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(p.savedAt))}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (p.lastError == null) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error)
                                    if (p.lastError?.contains("already saved") == true) TextButton(onClick = {
                                        scope.launch { try { api.sendAnyway(p) } catch (e: Exception) { error = e.message } }
                                    }) { Text("Save anyway") }
                                }
                                p.total?.let { Text(money(it, hide)) }
                                // the one being sent right now can't be deleted: the server would save it anyway
                                if (p.id == api.sendingId) CircularProgressIndicator(Modifier.padding(12.dp).size(20.dp), strokeWidth = 2.dp)
                                else IconButton(onClick = { api.removePending(p) }) { Icon(Icons.Default.Delete, "Delete") }
                            }
                        }
                    }
                    item {
                        OutlinedButton(onClick = { scope.launch { api.sendPending(retryRefused = true) } }) { Icon(Icons.Default.Refresh, null); Spacer(Modifier.width(6.dp)); Text("Send now") }
                        Text("These go to your budget automatically once it can be reached.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { startScan() }, modifier = Modifier.fillMaxWidth()) { Text("Scan a receipt", style = MaterialTheme.typography.titleMedium) }
                        OutlinedButton(onClick = {
                            error = null
                            pickLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        }, modifier = Modifier.fillMaxWidth()) { Text("Choose a photo or screenshot") }
                        if (reading) Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(18.dp)); Spacer(Modifier.width(8.dp)); Text("Reading the receipt…") }
                        if (queue.isNotEmpty()) Text("${queue.size} more receipt${if (queue.size == 1) "" else "s"} to review after this one", style = MaterialTheme.typography.bodySmall)
                        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                        Text("Works with a screenshot of an emailed receipt too. It is read and saved on this phone, sent to your budget, and matched to its expense, now or once the bank transaction is imported.",
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                item { SectionTitle("Recent receipts") }
                if (receipts.isEmpty()) item { Text("None yet.", color = MaterialTheme.colorScheme.onSurfaceVariant) }
                items(receipts, key = { it.id }) { r ->
                    Row(Modifier.fillMaxWidth().clickable { matching = r }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(r.store.ifEmpty { "Receipt" }, fontWeight = FontWeight.Medium)
                            Text("${r.date ?: "No date"} · ${r.items.size} items", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            r.total?.let { Text(money(it, hide)) }
                            Text(if (r.tx_id == null) "Needs a match" else "Matched", style = MaterialTheme.typography.bodySmall,
                                color = if (r.tx_id == null) androidx.compose.ui.graphics.Color(0xFFC77700) else androidx.compose.ui.graphics.Color(0xFF2E7D32))
                        }
                        IconButton(onClick = { deleting = r }) { Icon(Icons.Default.Delete, "Delete receipt") }
                    }
                    HorizontalDivider()
                }
            }
        }
        }
    }

    scan?.let { s ->
        ReviewScreen(api, s, onDone = { scope.launch { load() } }, onClose = { scan = null; next() })
    }
    matching?.let { r -> MatchScreen(api, r, onDone = { matching = null; scope.launch { load() } }) }
    if (addingExpense) ExpenseForm(api, null, onDone = { scope.launch { load() } }, onClose = { addingExpense = false })
    deleting?.let { r ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete this receipt?") },
            text = { Text("${r.store.ifEmpty { "This receipt" }} and its photo are removed. Any matched transaction stays.") },
            confirmButton = { TextButton(onClick = {
                deleting = null
                scope.launch { try { api.deleteReceipt(r.id); load() } catch (e: Exception) { error = e.message } }
            }) { Text("Delete", color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
    if (confirmSignOut) {
        val n = api.pending.size
        AlertDialog(
            onDismissRequest = { confirmSignOut = false },
            title = { Text("Sign out?") },
            text = { Text(if (n == 1) "1 receipt hasn't been sent yet. Signing out deletes it." else "$n receipts haven't been sent yet. Signing out deletes them.") },
            confirmButton = { TextButton(onClick = { confirmSignOut = false; scope.launch { api.logout() } }) { Text("Sign out", color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { confirmSignOut = false }) { Text("Cancel") } },
        )
    }
    if (scannedPages.isNotEmpty()) {
        val n = scannedPages.size
        AlertDialog(
            onDismissRequest = { scannedPages = emptyList() },
            title = { Text("You scanned $n pages") },
            text = {
                Column {
                    Text("Separate receipts are reviewed one after another.")
                    TextButton(onClick = { queue.addAll(scannedPages); scannedPages = emptyList(); next() }) { Text("$n separate receipts") }
                    TextButton(onClick = {
                        val pages = scannedPages; scannedPages = emptyList()
                        Images.stacked(pages)?.let { scope.launch { read(it) } }
                    }) { Text("One long receipt") }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { scannedPages = emptyList() }) { Text("Cancel") } },
        )
    }
}

@Composable
fun SectionTitle(text: String) {
    Text(text, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(top = 8.dp))
}

/**
 * Where the phone looks for your budget: the address in use and the others it tries (home network, Tailscale).
 * All are tried at once and whichever answers is used, so it switches on its own.
 */
@Composable
fun AddressesDialog(api: Api, onDone: () -> Unit) {
    var adding by remember { mutableStateOf("") }
    var bad by remember { mutableStateOf(false) }
    AlertDialog(onDismissRequest = onDone, confirmButton = { TextButton(onClick = onDone) { Text("Done") } },
        dismissButton = { TextButton(onClick = { api.retry() }) { Text("Check now") } },
        title = { Text("Server addresses") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(when (api.link) { Link.Online -> "Connected"; Link.Checking -> "Connecting…"; Link.Offline -> "Can't reach your budget" }, fontWeight = FontWeight.SemiBold)
                Text("In use", style = MaterialTheme.typography.labelMedium)
                Text(api.serverURL.ifEmpty { "None" })
                Text("Also tried", style = MaterialTheme.typography.labelMedium)
                if (api.fallbacks.isEmpty()) Text("None yet", color = MaterialTheme.colorScheme.onSurfaceVariant)
                for (a in api.fallbacks) Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(a, Modifier.weight(1f))
                    IconButton(onClick = { api.removeAddress(a) }) { Icon(Icons.Default.Delete, "Remove $a") }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(adding, { adding = it }, Modifier.weight(1f), singleLine = true, label = { Text("Add an address") },
                        placeholder = { Text("nas.your-tailnet.ts.net:30080") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
                    TextButton(onClick = { bad = !api.addAddress(adding); if (!bad) adding = "" }, enabled = adding.isNotBlank()) { Text("Add") }
                }
                if (bad) Text("That isn't an address. Type it like 100.64.1.2:30080 or nas.your-tailnet.ts.net:30080.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                Text("When the address in use doesn't answer, these are tried too, all at once, and the first that answers is used. Add your Tailscale address (the NAS's Tailscale name or 100.x.x.x address, with :30080) and the app switches to it on its own when you're away from home, and back at home.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        })
}
