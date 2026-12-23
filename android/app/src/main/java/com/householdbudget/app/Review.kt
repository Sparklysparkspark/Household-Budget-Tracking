package com.householdbudget.app

import android.app.DatePickerDialog
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.LocalDate

private val green = Color(0xFF2E7D32)

/** A full-screen sheet with a title bar, like the iPhone app's sheets. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FullSheet(title: String, onClose: () -> Unit, closeLabel: String = "Cancel", action: (@Composable () -> Unit)? = null, content: @Composable (Modifier) -> Unit) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize()) {
            Scaffold(topBar = {
                TopAppBar(
                    title = { Text(title, maxLines = 1) },
                    navigationIcon = { TextButton(onClick = onClose) { Text(closeLabel) } },
                    actions = { action?.invoke() },
                )
            }) { pad -> content(Modifier.padding(pad).imePadding()) }
        }
    }
}

/** "1,299.99": the comma groups thousands. "12,99": the comma is the decimal point. */
private fun parseAmount(s: String): Double? {
    val t = s.replace("$", "").trim()
    return (if ('.' in t) t.replace(",", "") else t.replace(",", ".")).toDoubleOrNull()
}

/** Currencies to choose from: the budget's, this person's usual one, then every other in code order, no repeats. */
fun currencyChoices(home: String, mine: String): List<String> =
    (listOf(home, mine) + java.util.Currency.getAvailableCurrencies().map { it.currencyCode }.sorted()).distinct()

/** "EUR · Euro" */
private fun currencyLabel(code: String) = runCatching { "$code · ${java.util.Currency.getInstance(code).displayName}" }.getOrDefault(code)

/** An amount written in the receipt's own currency. */
private fun amountIn(v: Double, code: String): String = runCatching {
    java.text.NumberFormat.getCurrencyInstance().apply { currency = java.util.Currency.getInstance(code) }.format(v)
}.getOrDefault("%.2f %s".format(v, code))

/** One item while it's being checked: text fields keep exactly what's typed. */
private data class EditItem(
    val id: String, val name: String, val amountText: String, val code: String?,
    val bucket: String?, val chosen: Boolean, val categoryId: Int?, val categoryName: String?,
)

/** Check and fix what was read, then send it. */
@Composable
fun ReviewScreen(api: Api, scan: Scan, onDone: () -> Unit, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var store by remember { mutableStateOf(scan.parsed.store) }
    var hasDate by remember { mutableStateOf(scan.parsed.date != null) }
    var date by remember { mutableStateOf(scan.parsed.date ?: LocalDate.now()) }
    var totalText by remember { mutableStateOf(scan.parsed.total?.let { "%.2f".format(java.util.Locale.US, it) } ?: "") }
    val items = remember {
        mutableStateListOf(*scan.parsed.items.map {
            EditItem(it.id, it.name, "%.2f".format(java.util.Locale.US, it.amount), it.code, it.bucket, it.chosen, it.categoryId, it.categoryName)
        }.toTypedArray())
    }
    // the receipt's currency: the one this person usually pays in, unless changed here
    var currency by remember { mutableStateOf(api.myCurrency) }
    var currencyOpen by remember { mutableStateOf(false) }
    val currencies = remember { currencyChoices(api.homeCurrency, api.myCurrency) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    // items whose amount can't be read: marked, and the receipt isn't saved until they're fixed
    var badAmounts by remember { mutableStateOf(emptySet<String>()) }
    // the saved lists at once, so choosing works offline; then the server's, if it answers
    var buckets by remember { mutableStateOf(api.savedBuckets()) }
    var categories by remember { mutableStateOf(api.savedCategories()) }

    LaunchedEffect(Unit) {
        runCatching { api.categories() }.getOrNull()?.let { categories = it }
        runCatching { api.buckets() }.getOrNull()?.let { buckets = it }
    }

    // kept on the phone and the review closes at once; it's sent in the background (Receipts shows it until then)
    fun save() {
        badAmounts = items.filter { it.name.isNotBlank() && parseAmount(it.amountText) == null }.map { it.id }.toSet()
        if (badAmounts.isNotEmpty()) { error = "Some amounts can't be read. Fix the ones marked in red, then save."; return }
        saving = true; error = null
        // read now, right after the check above, so every amount here is one that could be read
        val p = ParsedReceipt(
            store = store,
            date = if (hasDate) date else null,
            total = parseAmount(totalText),
            items = items.filter { it.name.isNotBlank() }.mapNotNull { e ->
                parseAmount(e.amountText)?.let { ParsedItem(e.name.trim(), it, e.code, e.bucket, e.chosen, e.categoryId, e.categoryName) }
            }.toMutableList(),
            currency = currency,
        )
        scope.launch {
            try {
                val jpeg = withContext(Dispatchers.Default) { Images.uploadJPEG(scan.image) }
                api.saveReceipt(jpeg, p, scan.lines.joinToString("\n"))
                onDone(); onClose()
            } catch (e: Exception) {
                error = "Couldn't save it on this phone: ${e.message}"
                saving = false
            }
        }
    }

    val itemsSum = items.sumOf { parseAmount(it.amountText) ?: 0.0 }

    FullSheet("Check receipt", onClose, action = {
        TextButton(onClick = { save() }, enabled = !saving) { Text(if (saving) "Saving…" else "Save", fontWeight = FontWeight.Bold) }
    }) { mod ->
        LazyColumn(mod.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            item {
                Image(scan.image.asImageBitmap(), "Receipt photo", Modifier.fillMaxWidth().heightIn(max = 220.dp), contentScale = ContentScale.Fit)
            }
            item { SectionTitle("Receipt") }
            item { OutlinedTextField(store, { store = it }, label = { Text("Store") }, singleLine = true, modifier = Modifier.fillMaxWidth()) }
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Has a date", Modifier.weight(1f)); Switch(hasDate, { hasDate = it })
                }
                if (hasDate) OutlinedButton(onClick = {
                    DatePickerDialog(ctx, { _, y, m, d -> date = LocalDate.of(y, m + 1, d) }, date.year, date.monthValue - 1, date.dayOfMonth).show()
                }) { Text("Date: $date") }
            }
            item {
                OutlinedTextField(totalText, { totalText = it }, label = { Text("Total") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), modifier = Modifier.fillMaxWidth())
            }
            item {
                Box {
                    OutlinedButton(onClick = { currencyOpen = true }) { Text("Currency: ${currencyLabel(currency)}") }
                    DropdownMenu(currencyOpen, { currencyOpen = false }) {
                        for (c in currencies) DropdownMenuItem(text = { Text(currencyLabel(c)) }, onClick = { currency = c; currencyOpen = false })
                    }
                }
                if (currency != api.homeCurrency) Text("Converted to ${api.homeCurrency} when it reaches your budget, at that day's rate.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            item { SectionTitle("Items (${items.size})") }
            items(items, key = { it.id }) { item ->
                val i = items.indexOfFirst { it.id == item.id }
                Card {
                    Column(Modifier.padding(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(item.name, { v -> items[i] = item.copy(name = v) }, label = { Text("Item") }, singleLine = true, modifier = Modifier.weight(1f))
                            Spacer(Modifier.width(8.dp))
                            OutlinedTextField(item.amountText, { v -> items[i] = item.copy(amountText = v); badAmounts = badAmounts - item.id }, label = { Text("Amount") }, singleLine = true,
                                isError = item.id in badAmounts,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text), modifier = Modifier.width(100.dp))
                            IconButton(onClick = { items.removeAt(i) }) { Icon(Icons.Default.Delete, "Remove item") }
                        }
                        if (buckets.isNotEmpty()) {
                            var open by remember { mutableStateOf(false) }
                            Box {
                                TextButton(onClick = { open = true }) {
                                    if (item.chosen) { Icon(Icons.Default.CheckCircle, null, Modifier.padding(end = 4.dp)) }
                                    Text(item.categoryName ?: item.bucket ?: "Choose a bucket or category")
                                }
                                DropdownMenu(open, { open = false }) {
                                    DropdownMenuItem(text = { Text("Grocery buckets", style = MaterialTheme.typography.labelMedium) }, onClick = {}, enabled = false)
                                    for (b in buckets) DropdownMenuItem(text = { Text(b.name) }, onClick = {
                                        items[i] = item.copy(bucket = b.name, categoryId = null, categoryName = null, chosen = true); open = false
                                    })
                                    if (categories.isNotEmpty()) {
                                        HorizontalDivider()
                                        DropdownMenuItem(text = { Text("Spending categories", style = MaterialTheme.typography.labelMedium) }, onClick = {}, enabled = false)
                                        for (c in categories) DropdownMenuItem(text = { Text(c.name) }, onClick = {
                                            items[i] = item.copy(categoryId = c.id, categoryName = c.name, chosen = true); open = false
                                        })
                                    }
                                }
                            }
                        }
                    }
                }
            }
            item {
                TextButton(onClick = { items.add(EditItem(java.util.UUID.randomUUID().toString(), "", "0.00", null, null, false, null, null)) }) { Text("Add item") }
                parseAmount(totalText)?.let { t ->
                    Text("Items add up to ${amountIn(itemsSum, currency)}. The rest of the ${amountIn(t, currency)} total is usually tax.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            error?.let { item { Text(it, color = MaterialTheme.colorScheme.error) } }
        }
    }
}

/** Shows which expense the receipt was matched to, or lets you pick one. */
@Composable
fun MatchScreen(api: Api, receipt: Receipt, initial: List<Candidate>? = null, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var cands by remember { mutableStateOf(initial ?: emptyList()) }
    var linked by remember { mutableStateOf(receipt.tx_id) }
    var paidCash by remember { mutableStateOf(false) }
    var addingTx by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        if (initial == null) cands = runCatching { api.candidates(receipt.id) }.getOrDefault(emptyList())
    }

    FullSheet(receipt.store.ifEmpty { "Receipt" }, onClose = onDone, closeLabel = "Done") { mod ->
        LazyColumn(mod.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            val c = cands.firstOrNull { it.id == linked }
            when {
                c != null -> item { Matched("Matched to ${c.description}", "Wrong one? Pick another below.") }
                linked != null -> item { Matched("Matched to an expense", "To change it, pick one below.") }
                cands.isEmpty() -> item { Text("No expense matches yet. It's kept, and matched automatically once the bank transaction is imported.") }
            }
            if (linked == null && !paidCash) item {
                Column {
                    OutlinedButton(onClick = {
                        scope.launch { try { api.markCash(receipt.id); paidCash = true } catch (e: Exception) { error = e.message } }
                    }, modifier = Modifier.fillMaxWidth()) { Text("Paid cash: add the expense") }
                    OutlinedButton(onClick = { addingTx = true }, modifier = Modifier.fillMaxWidth()) { Text("Add as a transaction…") }
                    Text("For cash, or anything that won't show up in a bank import. \"Add as a transaction\" lets you set the date, category, account and a label.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else if (paidCash) item { Matched("Added as an expense", null) }
            item { SectionTitle("Expenses around that date") }
            items(cands, key = { it.id }) { cand ->
                Row(Modifier.fillMaxWidth().clickable {
                    scope.launch { try { api.link(receipt.id, cand.id); linked = cand.id } catch (e: Exception) { error = e.message } }
                }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(cand.description, maxLines = 1)
                        Text(if (cand.far == true) "${cand.date} · same amount, different date" else cand.date,
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text(money(cand.amount))
                    if (cand.id == linked) Icon(Icons.Default.CheckCircle, "Matched", tint = green, modifier = Modifier.padding(start = 6.dp))
                }
                HorizontalDivider()
            }
            error?.let { item { Text(it, color = MaterialTheme.colorScheme.error) } }
        }
    }
    if (addingTx) ExpenseForm(api, receipt, onDone = { paidCash = true }, onClose = { addingTx = false })
}

@Composable
private fun Matched(text: String, footer: String?) {
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.CheckCircle, null, tint = green); Spacer(Modifier.width(8.dp)); Text(text, color = green)
        }
        footer?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

/** Add an expense as a regular transaction: on its own, or from a receipt (then linked to it). */
@Composable
fun ExpenseForm(api: Api, receipt: Receipt?, onDone: () -> Unit, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var description by remember { mutableStateOf(receipt?.store ?: "") }
    var amountText by remember { mutableStateOf(receipt?.total?.let { "%.2f".format(java.util.Locale.US, it) } ?: "") }
    var date by remember { mutableStateOf(receipt?.date?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: LocalDate.now()) }
    var categoryId by remember { mutableStateOf<Int?>(null) }
    var account by remember { mutableStateOf(api.lastAccount) }
    var note by remember { mutableStateOf("") }
    var categories by remember { mutableStateOf(api.savedCategories()) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var catOpen by remember { mutableStateOf(false) }
    val amount = parseAmount(amountText)

    LaunchedEffect(Unit) { runCatching { api.categories() }.getOrNull()?.let { categories = it } }

    FullSheet(if (receipt == null) "Add an expense" else "Add as a transaction", onClose, action = {
        TextButton(onClick = {
            val a = amount ?: return@TextButton
            saving = true; error = null
            api.lastAccount = account
            scope.launch {
                try {
                    if (receipt != null) api.addTransaction(fromReceipt = receipt.id, date = date.toString(), description = description, categoryId = categoryId, account = account, note = note)
                    else api.addTransaction(date = date.toString(), description = description, amount = a, categoryId = categoryId, account = account, note = note)
                    onDone(); onClose()
                } catch (e: Exception) { error = e.message }
                saving = false
            }
        }, enabled = !saving && amount != null && description.isNotBlank()) { Text(if (saving) "Saving…" else "Save", fontWeight = FontWeight.Bold) }
    }) { mod ->
        Column(mod.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(description, { description = it }, label = { Text("What it was (e.g. weekly grocery shop)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(amountText, { amountText = it }, label = { Text("Amount") }, singleLine = true, enabled = receipt == null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text), modifier = Modifier.fillMaxWidth())
            OutlinedButton(onClick = {
                DatePickerDialog(ctx, { _, y, m, d -> date = LocalDate.of(y, m + 1, d) }, date.year, date.monthValue - 1, date.dayOfMonth).show()
            }) { Text("Date: $date") }
            Text("The date decides which month it counts in. A refund is a negative amount.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Box {
                OutlinedButton(onClick = { catOpen = true }) { Text("Category: " + (categories.firstOrNull { it.id == categoryId }?.name ?: "Choose…")) }
                DropdownMenu(catOpen, { catOpen = false }) {
                    DropdownMenuItem(text = { Text("Choose…") }, onClick = { categoryId = null; catOpen = false })
                    for (c in categories) DropdownMenuItem(text = { Text(c.name) }, onClick = { categoryId = c.id; catOpen = false })
                }
            }
            OutlinedTextField(account, { account = it }, label = { Text("Account (e.g. Visa, Chequing)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(note, { note = it }, label = { Text("Note") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            if (receipt != null) Text("The receipt is attached to it. If the same purchase later arrives in a bank import, it's skipped only if the details match, so check for doubles.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}
