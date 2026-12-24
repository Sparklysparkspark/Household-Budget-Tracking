import Foundation

/// What we could read off a receipt. Everything is editable before upload.
struct ParsedReceipt: Equatable {
    var store: String = ""
    var date: Date? = nil
    var total: Double? = nil
    var items: [ParsedItem] = []
    /// The currency the receipt is in, when it isn't the budget's own.
    var currency: String? = nil
    /// Tax lines as printed ("GST 5%" 0.40), shown on their own under the items.
    var taxes: [ParsedTax] = []
}

struct ParsedTax: Equatable, Identifiable {
    var id = UUID()
    var name: String
    var amount: Double
    static func == (a: ParsedTax, b: ParsedTax) -> Bool { a.name == b.name && abs(a.amount - b.amount) < 0.001 }
}

struct ParsedItem: Equatable, Identifiable {
    var id = UUID()
    var name: String
    var amount: Double
    /// The store's own item number (Costco prints one on every line), if any.
    var code: String? = nil
    /// Bucket suggested by the on-phone model, or picked by hand.
    var bucket: String? = nil
    /// True when you picked the bucket yourself (it's then remembered).
    var chosen = false
    /// A normal spending category (e.g. Clothing) instead of a grocery bucket.
    var categoryId: Int? = nil
    var categoryName: String? = nil
    /// The name as printed, when it was translated (an Arabic receipt).
    var original: String? = nil

    static func == (a: ParsedItem, b: ParsedItem) -> Bool { a.name == b.name && a.code == b.code && abs(a.amount - b.amount) < 0.001 }
}

/// Turns receipt text lines (top to bottom) into store, date, total and items.
/// Rules are deliberately simple and forgiving; the review screen fixes the rest.
enum ReceiptParser {
    static let knownStores: [(String, String)] = [
        ("costco", "Costco"), ("walmart", "Walmart"), ("superstore", "Real Canadian Superstore"),
        ("no frills", "No Frills"), ("nofrills", "No Frills"), ("save-on", "Save-On-Foods"), ("save on", "Save-On-Foods"),
        ("safeway", "Safeway"), ("sobeys", "Sobeys"), ("t&t", "T&T Supermarket"), ("shoppers", "Shoppers Drug Mart"),
        ("london drugs", "London Drugs"), ("canadian tire", "Canadian Tire"), ("dollarama", "Dollarama"),
        ("wholesale club", "Wholesale Club"), ("co-op", "Co-op"), ("whole foods", "Whole Foods"), ("rexall", "Rexall"),
        ("winners", "Winners"), ("home depot", "Home Depot"), ("ikea", "IKEA"), ("staples", "Staples"), ("best buy", "Best Buy"),
        ("carrefour", "Carrefour"), ("spinneys", "Spinneys"), ("seoudi", "Seoudi"), ("hyperone", "HyperOne"), ("hyper one", "HyperOne"),
        ("kazyon", "Kazyon"), ("metro market", "Metro Market"), ("gourmet", "Gourmet"), ("lulu", "LuLu"),
    ]

    // Arabic receipts: words for the total, the subtotal, and lines that are never items
    static let arTotal = ["الإجمالي", "الاجمالي", "إجمالي", "اجمالي", "المجموع", "الصافي", "المطلوب", "المستحق"]
    static let arSubtotal = ["المجموع الفرعي", "الفرعي", "قبل الضريبة"]
    static let arNotItems = ["ضريبة", "ض.ق.م", "القيمة المضافة", "نقدا", "نقداً", "نقدي", "الباقي", "المتبقي", "فيزا", "بطاقة", "مدى",
                             "فاتورة", "شكرا", "شكراً", "كاشير", "التاريخ", "الوقت", "عدد الأصناف", "عدد الاصناف", "رقم", "خدمة"]
    static func hasArabic(_ s: String) -> Bool { s.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) } }

    /// Arabic-Indic digits become 0-9 and Arabic separators . and , ; currency marks are dropped; and on an Arabic
    /// line, a price printed on the left (read first) moves to the end, where the rest of the parser looks for it.
    static func normalize(_ line: String) -> String {
        var t = String.UnicodeScalarView()
        for u in line.unicodeScalars {
            switch u.value {
            case 0x0660...0x0669: t.append(UnicodeScalar(u.value - 0x0660 + 48)!)
            case 0x06F0...0x06F9: t.append(UnicodeScalar(u.value - 0x06F0 + 48)!)
            case 0x066B: t.append(".")
            case 0x066C: t.append(",")
            default: t.append(u)
            }
        }
        var s = String(t).replacingOccurrences(of: #"(?<![\x{0600}-\x{06FF}])(ج\.?\s?م\.?|جنيه|ر\.?\s?س\.?|د\.?\s?إ\.?)(?![\x{0600}-\x{06FF}])|\bL\.E\.?|\bEGP\b"#, with: " ", options: .regularExpression)
        s = s.trimmingCharacters(in: .whitespaces)
        if hasArabic(s), price(in: s) == nil,
           let m = s.range(of: #"^-?(\d{1,3}(?:[.,]\d{3})+[.,]\d{2}|\d{1,5}[.,]\d{2})(?=\s)"#, options: .regularExpression) {
            s = String(s[m.upperBound...]).trimmingCharacters(in: .whitespaces) + "  " + s[m]
        }
        // faded print: a price after an item code read in pieces ("1  .50", "1.  50", or "1  75 F" with its tax letter)
        s = s.replacingOccurrences(of: #"(\d{8,}\s+)(\d{1,3})\s*(?:\.\s+|\s+\.\s*)(\d{2})((?:\s+[A-Z]{1,2}_?)?)\s*$"#, with: "$1$2.$3$4", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(\d{8,}\s+)(\d{1,3})\s+(\d{2})(\s+[A-Z]{1,2}_?)\s*$"#, with: "$1$2.$3$4", options: .regularExpression)
        return s
    }

    /// Lines with these words are never items.
    static let notItems = ["subtotal", "sub total", "sub-total", "total", "tax", "gst", "pst", "hst", "qst", "change due", "change",
                           "cash", "visa", "mastercard", "master card", "debit", "credit", "amex", "balance", "tender", "payment",
                           "approved", "auth", "card", "points", "rounding", "member", "account", "terminal", "invoice", "receipt",
                           "thank you", "items sold", "number of items", "you saved", "total savings", "refund", "trans", "ref #",
                           "aid:", "tvr", "pin verified", "customer copy", "merchant", "amount", "pump", "litre", "price/l"]

    static let priceAtEnd = try! NSRegularExpression(pattern: #"(-?)\$?\s?(\d{1,3}(?:[.,]\d{3})+[.,]\d{2}|\d{1,5}[.,]\d{2})\s*(-)?\s*(?:[A-Z*]{1,3})?\s*$"#)
    static let weighLine = try! NSRegularExpression(pattern: #"(@|/\s?kg|/\s?lb|\bkg\b|\blb\b|^\s*\d+\s*[xX]\s)"#)

    static func parse(lines raw: [String]) -> ParsedReceipt {
        let lines = raw.map { normalize($0) }.filter { !$0.isEmpty }
        var r = ParsedReceipt()
        r.store = store(from: lines)
        r.date = lines.lazy.compactMap { date(in: $0) }.first
        r.total = total(from: lines)

        var pendingName: String? = nil
        for line in lines {
            let low = line.lowercased()
            // items end at the subtotal / total; after that it's tax and payment lines
            if low.contains("subtotal") || low.contains("sub total") || low.contains("sub-total") || arSubtotal.contains(where: { line.contains($0) })
                || ((low.contains("total") || arTotal.contains(where: { line.contains($0) })) && !low.contains("items") && !low.contains("saving") && !r.items.isEmpty) { break }
            if notItems.contains(where: { low.contains($0) }) || arNotItems.contains(where: { line.contains($0) }) { pendingName = nil; continue }
            guard let (amount, rest) = price(in: line) else {
                // a name on its own line; its price may be on the next (weighed items)
                let letters = line.filter(\.isLetter).count
                pendingName = letters >= 3 && line.filter(\.isNumber).count < letters ? cleanName(line) : nil
                continue
            }
            // a discount line (e.g. Costco "TPD/445566 3.00-") comes right after the item it's for
            if amount < 0, pendingName == nil, !r.items.isEmpty, r.items[r.items.count - 1].amount + amount >= 0 {
                r.items[r.items.count - 1].amount = ((r.items[r.items.count - 1].amount + amount) * 100).rounded() / 100
                continue
            }
            let (code, restNoCode) = itemCode(rest)
            var name = cleanName(restNoCode)
            let isWeigh = weighLine.firstMatch(in: rest, range: NSRange(rest.startIndex..., in: rest)) != nil
            if (name.filter(\.isLetter).count < 2 || isWeigh), let p = pendingName { name = p }
            pendingName = nil
            // an item whose name didn't read, but whose store code and price did, still counts toward the total
            if name.filter(\.isLetter).count < 2, code != nil { name = "Item" }
            if name.filter(\.isLetter).count < 2 { continue }
            r.items.append(ParsedItem(name: name, amount: amount, code: code))
        }
        // a return: the items are refunds, so the total is money back (negative)
        let isReturn = lines.contains { let l = $0.lowercased(); return l.contains("refund") || l.contains("return") }
            || (!r.items.isEmpty && r.items.allSatisfy { $0.amount < 0 })
        if isReturn, let t = r.total, t > 0, r.items.reduce(0, { $0 + $1.amount }) < 0 { r.total = -t }
        r.taxes = taxes(in: lines, total: r.total)
        // drop anything bigger than the total (usually a misread)
        if let t = r.total, t > 0 { r.items.removeAll { $0.amount > t + 0.01 } }
        return r
    }

    static let taxWord = try! NSRegularExpression(pattern: #"\b(gst|hst|pst|qst|rst|tps|tvq|tvh|vat|tva|tax|taxes)\b"#, options: .caseInsensitive)

    /// Tax lines: "GST 5%  $0.40", "HST 13% 2.60", "ضريبة القيمة المضافة 14.00". Not the store's tax number
    /// (no amount), not lines about the total ("TOTAL TAX", "BEFORE TAX"), and never more than the total.
    static func taxes(in lines: [String], total: Double?) -> [ParsedTax] {
        var out: [ParsedTax] = []
        for line in lines {
            let low = line.lowercased()
            let isTax = taxWord.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil
                || ["ضريبة", "ض.ق.م", "القيمة المضافة"].contains(where: { line.contains($0) })
            guard isTax, !low.contains("total"), !low.contains("before"), !low.contains("incl"), !low.contains("exempt"),
                  let (amount, rest) = price(in: line), amount > 0, amount < (total ?? .infinity) else { continue }
            let name = rest.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: #"\s*\$\s*$"#, with: "", options: .regularExpression)
            out.append(ParsedTax(name: name.isEmpty ? "Tax" : name, amount: amount))
        }
        return out
    }

    /// Price at the end of a line, and the text before it. "3.00-" and "-3.00" are negative.
    static func price(in line: String) -> (Double, String)? {
        let ns = line as NSString
        guard let m = priceAtEnd.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) else { return nil }
        var num = ns.substring(with: m.range(at: 2))
        // the mark before the last two digits is the decimal point; any others group thousands:
        // "1,299.99", "12,99", "1.250,00", and "1,415,50" (an Arabic receipt's ٫ read as a comma)
        num = num.dropLast(3).filter(\.isNumber) + "." + num.suffix(2)
        guard var v = Double(num) else { return nil }
        let negBefore = m.range(at: 1).length > 0, negAfter = m.range(at: 3).location != NSNotFound && m.range(at: 3).length > 0
        if negBefore || negAfter { v = -v }
        let rest = ns.substring(to: m.range.location)
        return (v, rest)
    }

    /// A store item number at the start of the line ("1615718 KS S'MORES").
    static func itemCode(_ s: String) -> (String?, String) {
        let t = s.trimmingCharacters(in: .whitespaces)
        // a barcode after the name ("GIFT BAG  667888645367", Dollarama), or on its own; a smudge after
        // it can read as a few accented letters ("667888022403šŚ")
        if let m = t.range(of: #"(?:^|\s)(\d{8,14})[^\x00-\x7F]{0,3}$"#, options: .regularExpression) {
            return (String(t[m].filter(\.isNumber)), String(t[..<m.lowerBound]))
        }
        guard let m = t.range(of: #"^E?\s*(\d{3,10})\s+(?=\S*[A-Za-z])"#, options: .regularExpression) else { return (nil, s) }
        let code = t[m].filter(\.isNumber)
        return (String(code), String(t[m.upperBound...]))
    }

    static func cleanName(_ s: String) -> String {
        var t = s
        // leading item numbers (Costco, Superstore) and stray symbols
        t = t.replacingOccurrences(of: #"^\s*[E]?\s*\d{4,}\s*"#, with: "", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s+\d+\s*@.*$"#, with: "", options: .regularExpression)
        t = t.replacingOccurrences(of: #"[\$*]+"#, with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
        return t.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters.subtracting(CharacterSet(charactersIn: "%"))))
    }

    static func store(from lines: [String]) -> String {
        let top = lines.prefix(8).map { $0.lowercased() }
        for (key, name) in knownStores where top.contains(where: { $0.contains(key) }) { return name }
        for line in lines.prefix(5) {
            let letters = line.filter(\.isLetter).count
            if letters >= 3 && Double(letters) / Double(max(1, line.count)) > 0.5 && !line.lowercased().contains("welcome") {
                return line.capitalized
            }
        }
        return ""
    }

    static func total(from lines: [String]) -> Double? {
        // last line saying TOTAL (not subtotal / savings / items) wins
        var found: Double? = nil
        for line in lines {
            let low = line.lowercased()
            guard low.contains("total") || low.contains("balance due") || low.contains("amount due") || arTotal.contains(where: { line.contains($0) }) else { continue }
            if low.contains("sub") || low.contains("saving") || low.contains("items") || low.contains("tax")
                || arSubtotal.contains(where: { line.contains($0) }) || line.contains("ضريبة") { continue }
            if let (v, _) = price(in: line), v != 0 { found = v }   // negative on a return
        }
        if found != nil { return found }
        // otherwise: the amount charged to the card
        for line in lines.reversed() {
            let low = line.lowercased()
            if ["visa", "mastercard", "debit", "amount", "interac"].contains(where: { low.contains($0) }), let (v, _) = price(in: line), v != 0 { return abs(v) }
        }
        return nil
    }

    /// "Now", replaceable in tests.
    static var today: () -> Date = { Date() }

    static let monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]

    static func date(in line: String) -> Date? {
        let s = line.lowercased()
        func make(_ y: Int, _ m: Int, _ d: Int) -> Date? {
            let year = y < 100 ? 2000 + y : y
            guard (1...12).contains(m), (1...31).contains(d), (2000...2100).contains(year) else { return nil }
            var c = DateComponents(); c.year = year; c.month = m; c.day = d; c.hour = 12
            var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
            return cal.date(from: c)
        }
        func groups(_ pattern: String) -> [String]? {
            guard let re = try? NSRegularExpression(pattern: pattern), let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { return nil }
            return (1..<m.numberOfRanges).map { i in Range(m.range(at: i), in: s).map { String(s[$0]) } ?? "" }
        }
        if let g = groups(#"\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b"#) { return make(Int(g[0])!, Int(g[1])!, Int(g[2])!) }
        if let g = groups(#"\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b"#) {
            let a = Int(g[0])!, b = Int(g[1])!, c = Int(g[2])!
            // 26/08/30 can be day/month/year (2030), month/day/year, or year/month/day as Superstore
            // prints it (2026-08-30). A receipt can't be from the future, so take the most recent
            // reading that isn't; month/day order wins a tie only when both are possible.
            var readings = [make(c, b, a), make(c, a, b)]
            if g[2].count == 2 { readings.append(make(a, b, c)) }
            let latest = Calendar(identifier: .gregorian).date(byAdding: .day, value: 1, to: today())!
            return readings.compactMap { $0 }.filter { $0 <= latest }.max()
        }
        if let g = groups(#"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})\b,?\s*(20\d{2}|\d{2})\b"#),
           let m = monthNames.firstIndex(of: g[0]) { return make(Int(g[2])!, m + 1, Int(g[1])!) }
        if let g = groups(#"\b(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s*(20\d{2}|\d{2})\b"#),
           let m = monthNames.firstIndex(of: g[1]) { return make(Int(g[2])!, m + 1, Int(g[0])!) }
        return nil
    }
}
