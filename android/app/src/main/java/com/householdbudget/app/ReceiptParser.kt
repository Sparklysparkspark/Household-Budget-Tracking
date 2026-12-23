package com.householdbudget.app

import java.time.LocalDate
import java.util.UUID
import kotlin.math.abs
import kotlin.math.roundToLong

/** What we could read off a receipt. Everything is editable before upload. */
data class ParsedReceipt(
    var store: String = "",
    var date: LocalDate? = null,
    var total: Double? = null,
    var items: MutableList<ParsedItem> = mutableListOf(),
    /** The receipt's currency (ISO code), picked on the review; null means the budget's own. */
    var currency: String? = null,
)

class ParsedItem(
    var name: String,
    var amount: Double,
    /** The store's own item number (Costco prints one on every line), if any. */
    var code: String? = null,
    /** Bucket picked by hand. */
    var bucket: String? = null,
    /** True when you picked the bucket yourself (it's then remembered). */
    var chosen: Boolean = false,
    /** A normal spending category (e.g. Clothing) instead of a grocery bucket. */
    var categoryId: Int? = null,
    var categoryName: String? = null,
    val id: String = UUID.randomUUID().toString(),
) {
    fun copy(
        name: String = this.name, amount: Double = this.amount, code: String? = this.code, bucket: String? = this.bucket,
        chosen: Boolean = this.chosen, categoryId: Int? = this.categoryId, categoryName: String? = this.categoryName,
    ) = ParsedItem(name, amount, code, bucket, chosen, categoryId, categoryName, id)

    override fun equals(other: Any?) =
        other is ParsedItem && other.name == name && other.code == code && abs(other.amount - amount) < 0.001

    override fun hashCode() = name.hashCode() * 31 + (code?.hashCode() ?: 0)
    override fun toString() = "ParsedItem($name, $amount, $code)"
}

/**
 * Turns receipt text lines (top to bottom) into store, date, total and items.
 * Rules are deliberately simple and forgiving; the review screen fixes the rest.
 * A port of the iPhone app's ReceiptParser: keep the two in step.
 */
object ReceiptParser {
    val knownStores = listOf(
        "costco" to "Costco", "walmart" to "Walmart", "superstore" to "Real Canadian Superstore",
        "no frills" to "No Frills", "nofrills" to "No Frills", "save-on" to "Save-On-Foods", "save on" to "Save-On-Foods",
        "safeway" to "Safeway", "sobeys" to "Sobeys", "t&t" to "T&T Supermarket", "shoppers" to "Shoppers Drug Mart",
        "london drugs" to "London Drugs", "canadian tire" to "Canadian Tire", "dollarama" to "Dollarama",
        "wholesale club" to "Wholesale Club", "co-op" to "Co-op", "whole foods" to "Whole Foods", "rexall" to "Rexall",
        "winners" to "Winners", "home depot" to "Home Depot", "ikea" to "IKEA", "staples" to "Staples", "best buy" to "Best Buy",
    )

    /** Lines with these words are never items. */
    val notItems = listOf(
        "subtotal", "sub total", "sub-total", "total", "tax", "gst", "pst", "hst", "qst", "change due", "change",
        "cash", "visa", "mastercard", "master card", "debit", "credit", "amex", "balance", "tender", "payment",
        "approved", "auth", "card", "points", "rounding", "member", "account", "terminal", "invoice", "receipt",
        "thank you", "items sold", "number of items", "you saved", "total savings", "refund", "trans", "ref #",
        "aid:", "tvr", "pin verified", "customer copy", "merchant", "amount", "pump", "litre", "price/l",
    )

    // "1,299.99" (thousands comma) is tried first, so it isn't read as 299.99; then "12.99" or "12,99"
    private val priceAtEnd = Regex("""(-?)\$?\s?(\d{1,3}(?:,\d{3})+\.\d{2}|\d{1,5}[.,]\d{2})\s*(-)?\s*(?:[A-Z*]{1,3})?\s*$""")
    private val weighLine = Regex("""(@|/\s?kg|/\s?lb|\bkg\b|\blb\b|^\s*\d+\s*[xX]\s)""")

    private fun String.letters() = count { it.isLetter() }
    private fun String.digits() = count { it.isDigit() }
    private fun round2(v: Double) = (v * 100).roundToLong() / 100.0

    fun parse(raw: List<String>): ParsedReceipt {
        val lines = raw.map { it.trim() }.filter { it.isNotEmpty() }
        val r = ParsedReceipt()
        r.store = store(lines)
        r.date = lines.firstNotNullOfOrNull { date(it) }
        r.total = total(lines)

        var pendingName: String? = null
        for (line in lines) {
            val low = line.lowercase()
            // items end at the subtotal / total; after that it's tax and payment lines
            if (low.contains("subtotal") || low.contains("sub total") || low.contains("sub-total") ||
                (low.contains("total") && !low.contains("items") && !low.contains("saving") && r.items.isNotEmpty())) break
            if (notItems.any { low.contains(it) }) { pendingName = null; continue }
            val p = price(line)
            if (p == null) {
                // a name on its own line; its price may be on the next (weighed items)
                val letters = line.letters()
                pendingName = if (letters >= 3 && line.digits() < letters) cleanName(line) else null
                continue
            }
            val (amount, rest) = p
            // a discount line (e.g. Costco "TPD/445566 3.00-") comes right after the item it's for
            if (amount < 0 && pendingName == null && r.items.isNotEmpty() && r.items.last().amount + amount >= 0) {
                r.items.last().amount = round2(r.items.last().amount + amount)
                continue
            }
            val (code, restNoCode) = itemCode(rest)
            var name = cleanName(restNoCode)
            val isWeigh = weighLine.containsMatchIn(rest)
            if ((name.letters() < 2 || isWeigh) && pendingName != null) name = pendingName
            pendingName = null
            if (name.letters() < 2) continue
            r.items.add(ParsedItem(name, amount, code))
        }
        // a return: the items are refunds, so the total is money back (negative)
        val isReturn = lines.any { val l = it.lowercase(); l.contains("refund") || l.contains("return") } ||
            (r.items.isNotEmpty() && r.items.all { it.amount < 0 })
        val t0 = r.total
        if (isReturn && t0 != null && t0 > 0 && r.items.sumOf { it.amount } < 0) r.total = -t0
        // drop anything bigger than the total (usually a misread)
        val t = r.total
        if (t != null && t > 0) r.items.removeAll { it.amount > t + 0.01 }
        return r
    }

    /** Price at the end of a line, and the text before it. "3.00-" and "-3.00" are negative. */
    fun price(line: String): Pair<Double, String>? {
        val m = priceAtEnd.find(line) ?: return null
        val n = m.groupValues[2]
        // with a dot, commas are thousands separators; without one, a comma is the decimal point
        var v = (if ('.' in n) n.replace(",", "") else n.replace(",", ".")).toDoubleOrNull() ?: return null
        val negBefore = m.groupValues[1].isNotEmpty()
        val negAfter = !m.groups[3]?.value.isNullOrEmpty()
        if (negBefore || negAfter) v = -v
        return v to line.substring(0, m.range.first)
    }

    private val codeRe = Regex("""^E?\s*(\d{3,10})\s+(?=\S*[A-Za-z])""")

    /** A store item number at the start of the line ("1615718 KS S'MORES"). */
    fun itemCode(s: String): Pair<String?, String> {
        val t = s.trim()
        val m = codeRe.find(t) ?: return null to s
        return m.value.filter { it.isDigit() } to t.substring(m.range.last + 1)
    }

    private fun isTrimmable(c: Char): Boolean {
        if (c.isWhitespace()) return true
        if (c == '%') return false
        return when (Character.getType(c).toByte()) {
            Character.CONNECTOR_PUNCTUATION, Character.DASH_PUNCTUATION, Character.START_PUNCTUATION,
            Character.END_PUNCTUATION, Character.INITIAL_QUOTE_PUNCTUATION, Character.FINAL_QUOTE_PUNCTUATION,
            Character.OTHER_PUNCTUATION -> true
            else -> false
        }
    }

    fun cleanName(s: String): String {
        var t = s
        // leading item numbers (Costco, Superstore) and stray symbols
        t = t.replace(Regex("""^\s*[E]?\s*\d{4,}\s*"""), "")
        t = t.replace(Regex("""\s+\d+\s*@.*$"""), "")
        t = t.replace(Regex("""[$*]+"""), " ")
        t = t.replace(Regex("""\s{2,}"""), " ")
        return t.trim { isTrimmable(it) }
    }

    private fun capitalized(s: String): String {
        val sb = StringBuilder()
        var start = true
        for (c in s.lowercase()) {
            sb.append(if (start && c.isLetter()) c.uppercaseChar() else c)
            start = !c.isLetterOrDigit() && c != '\''
        }
        return sb.toString()
    }

    fun store(lines: List<String>): String {
        val top = lines.take(8).map { it.lowercase() }
        for ((key, name) in knownStores) if (top.any { it.contains(key) }) return name
        for (line in lines.take(5)) {
            val letters = line.letters()
            if (letters >= 3 && letters.toDouble() / maxOf(1, line.length) > 0.5 && !line.lowercase().contains("welcome")) {
                return capitalized(line)
            }
        }
        return ""
    }

    fun total(lines: List<String>): Double? {
        // last line saying TOTAL (not subtotal / savings / items) wins
        var found: Double? = null
        for (line in lines) {
            val low = line.lowercase()
            if (!(low.contains("total") || low.contains("balance due") || low.contains("amount due"))) continue
            if (low.contains("sub") || low.contains("saving") || low.contains("items") || low.contains("tax")) continue
            val p = price(line)
            if (p != null && p.first != 0.0) found = p.first // negative on a return
        }
        if (found != null) return found
        // otherwise: the amount charged to the card
        for (line in lines.reversed()) {
            val low = line.lowercase()
            if (listOf("visa", "mastercard", "debit", "amount", "interac").any { low.contains(it) }) {
                val p = price(line)
                if (p != null && p.first != 0.0) return abs(p.first)
            }
        }
        return null
    }

    /** "Now", replaceable in tests. */
    var today: () -> LocalDate = { LocalDate.now() }

    private val monthNames = listOf("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")

    private fun make(y: Int, m: Int, d: Int): LocalDate? {
        val year = if (y < 100) 2000 + y else y
        if (m !in 1..12 || d !in 1..31 || year !in 2000..2100) return null
        return runCatching { LocalDate.of(year, m, d) }.getOrNull()
    }

    fun date(line: String): LocalDate? {
        val s = line.lowercase()
        fun groups(pattern: String): List<String>? = Regex(pattern).find(s)?.groupValues?.drop(1)
        groups("""\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b""")?.let { g -> return make(g[0].toInt(), g[1].toInt(), g[2].toInt()) }
        groups("""\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b""")?.let { g ->
            val a = g[0].toInt(); val b = g[1].toInt(); val c = g[2].toInt()
            // 26/08/30 can be day/month/year (2030), month/day/year, or year/month/day as Superstore
            // prints it (2026-08-30). A receipt can't be from the future, so take the most recent
            // reading that isn't; month/day order wins a tie only when both are possible.
            val readings = mutableListOf(make(c, b, a), make(c, a, b))
            if (g[2].length == 2) readings.add(make(a, b, c))
            val latest = today().plusDays(1)
            return readings.filterNotNull().filter { !it.isAfter(latest) }.maxOrNull()
        }
        groups("""\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})\b,?\s*(20\d{2}|\d{2})\b""")?.let { g ->
            val m = monthNames.indexOf(g[0]); if (m >= 0) return make(g[2].toInt(), m + 1, g[1].toInt())
        }
        groups("""\b(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s*(20\d{2}|\d{2})\b""")?.let { g ->
            val m = monthNames.indexOf(g[1]); if (m >= 0) return make(g[2].toInt(), m + 1, g[0].toInt())
        }
        return null
    }
}
