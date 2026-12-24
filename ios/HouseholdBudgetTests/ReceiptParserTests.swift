import XCTest
@testable import HouseholdBudget

@MainActor
final class ReceiptParserTests: XCTestCase {
    func day(_ d: Date?) -> String? { d.map { Api.day.string(from: $0) } }

    /// A thousands comma: "1,299.99" is $1,299.99, not $299.99. "12,99" (comma as the decimal point) still reads.
    func testThousandsComma() {
        XCTAssertEqual(ReceiptParser.price(in: "TOTAL 1,299.99")?.0, 1299.99)
        XCTAssertEqual(ReceiptParser.price(in: "LAPTOP $2,049.00")?.0, 2049.00)
        XCTAssertEqual(ReceiptParser.price(in: "MILK 12,99")?.0, 12.99)
    }

    func testArabicReceipt() {
        // An Egyptian supermarket receipt as Vision reads it: Arabic-Indic digits, the price on the left of each line
        let r = ReceiptParser.parse(lines: [
            "كارفور", "Carrefour", "التاريخ ٢٠٢٦/١٠/٠٣",
            "٤٥٫٥٠  خبز بلدي",
            "120.00 ج.م  جبنة رومي",
            "١٬٢٥٠٫٠٠  زيت زيتون",
            "ضريبة القيمة المضافة  ١٤٫٠٠",
            "الإجمالي  ١٬٤١٥٫٥٠",
            "نقدا  ١٬٥٠٠٫٠٠",
        ])
        XCTAssertEqual(r.store, "Carrefour")
        XCTAssertEqual(r.total, 1415.50)
        XCTAssertEqual(r.items.map(\.amount), [45.50, 120.00, 1250.00])
        XCTAssertEqual(r.items.first?.name, "خبز بلدي")
        XCTAssertTrue(ReceiptParser.hasArabic(r.items[0].name))
    }

    /// Arabic is read without any switch: a receipt in Arabic, scanned by someone who pays in dollars,
    /// still comes out with its total and items (the second reading, with Arabic, wins).
    func testArabicReadAutomatically() async throws {
        guard OCR.arabicAvailable else { throw XCTSkip("Arabic text reading needs iOS 18") }
        let saved = UserDefaults.standard.string(forKey: "myCurrency")
        UserDefaults.standard.set("CAD", forKey: "myCurrency")
        defer { UserDefaults.standard.set(saved, forKey: "myCurrency") }
        let lines = ["كارفور", "Carrefour", "٤٥٫٥٠  خبز بلدي", "١٢٠٫٠٠  جبنة رومي", "١٬٢٥٠٫٠٠  زيت زيتون", "الإجمالي  ١٬٤١٥٫٥٠"]
        let size = CGSize(width: 900, height: 120 + lines.count * 90)
        let img = UIGraphicsImageRenderer(size: size).image { ctx in
            UIColor.white.setFill(); ctx.fill(CGRect(origin: .zero, size: size))
            let style = NSMutableParagraphStyle(); style.alignment = .right; style.baseWritingDirection = .rightToLeft
            for (n, l) in lines.enumerated() {
                (l as NSString).draw(in: CGRect(x: 40, y: 60 + n * 90, width: 820, height: 80),
                                     withAttributes: [.font: UIFont.systemFont(ofSize: 48), .foregroundColor: UIColor.black, .paragraphStyle: style])
            }
        }
        let read = try await OCR.lines(in: img)
        let r = ReceiptParser.parse(lines: read)
        XCTAssertEqual(r.total, 1415.50, "read: \(read)")
        XCTAssertGreaterThanOrEqual(r.items.count, 2)
        XCTAssertTrue(r.items.contains { ReceiptParser.hasArabic($0.name) })
    }

    func testDecimalMarkIsTheLastOne() {
        XCTAssertEqual(ReceiptParser.price(in: "PAIN 12,99")?.0, 12.99)
        XCTAssertEqual(ReceiptParser.price(in: "TOTAL 1.250,00")?.0, 1250.00)
        // an Arabic receipt's decimal mark (٫) read as a comma
        XCTAssertEqual(ReceiptParser.parse(lines: ["١٢٠,٠٠ جبنة رومي", "الإجمالي ١,٤١٥,٥٠"]).total, 1415.50)
    }

    /// Faded print: prices read in pieces after the item codes still count, and so does an item whose name didn't read.
    func testPricesReadInPieces() {
        let r = ReceiptParser.parse(lines: [
            "DOLLAR STORE", "TISSUE PAPER  667888412112  1.50 F", "GIFT BAGS  667888022403  1  .50  LL",
            "GIFT BAG  667888645367  1  .75  LL", "667888630851  1.  50  LL", "XMAS-GIFT BAGS  667888171521  1  75  LL",
            "SUBTOTAL  $8.00", "GST 5%  $0.40", "TOTAL  $8.40", "NO RETURN",
        ])
        XCTAssertEqual(r.total, 8.40)
        XCTAssertEqual(r.items.map(\.amount), [1.50, 1.50, 1.75, 1.50, 1.75])
        XCTAssertEqual(r.items[3].name, "Item")
        XCTAssertEqual(r.taxes, [ParsedTax(name: "GST 5%", amount: 0.40)])
        // a quantity and a price that aren't after an item code are left alone
        XCTAssertNil(ReceiptParser.price(in: ReceiptParser.normalize("APPLES  2  50")))
    }

    /// A tilted receipt: each line drops from left to right by more than the gap between lines, so the price on
    /// the right sits level with the next line's name. Straightening by the typical slope pairs them up again.
    func testTiltedReceiptKeepsNamesWithPrices() {
        let drop: CGFloat = 0.06, h: CGFloat = 0.02   // per unit of width; lines 0.03 apart
        func piece(_ text: String, x: CGFloat, w: CGFloat, line: Int) -> OCR.Piece {
            let y = 0.8 - CGFloat(line) * 0.03 - drop * (x + w / 2 - 0.5)
            return OCR.Piece(box: CGRect(x: x, y: y - h / 2, width: w, height: h), text: text, slope: -drop)
        }
        let pieces = [piece("CRAFT BAG", x: 0.05, w: 0.25, line: 0), piece("667888412112  1.50 F", x: 0.45, w: 0.5, line: 0),
                      piece("TISSUE PAPER", x: 0.05, w: 0.3, line: 1), piece("667888022403  1.75 F", x: 0.45, w: 0.5, line: 1),
                      piece("GIFT BAG", x: 0.05, w: 0.2, line: 2), piece("667888645367  1.50 F", x: 0.45, w: 0.5, line: 2)]
        XCTAssertEqual(OCR.group(pieces), ["CRAFT BAG  667888412112  1.50 F", "TISSUE PAPER  667888022403  1.75 F", "GIFT BAG  667888645367  1.50 F"])
    }

    func testTaxLines() {
        let r = ReceiptParser.parse(lines: ["STORE", "GST/HST # 123456789 RT0001", "MILK  4.99", "BREAD  3.49", "SUBTOTAL  8.48",
                                            "GST 5%  0.42", "PST 7%  0.59", "TOTAL TAX  1.01", "TOTAL  9.49"])
        XCTAssertEqual(r.taxes.map(\.name), ["GST 5%", "PST 7%"])
        XCTAssertEqual(r.taxes.map(\.amount), [0.42, 0.59])
    }

    func testArabicDigitsOnly() {
        XCTAssertEqual(ReceiptParser.normalize("المجموع ٩٩٫٩٩"), "المجموع 99.99")
        XCTAssertEqual(ReceiptParser.normalize("MILK 12.99"), "MILK 12.99") // English lines are left alone
    }

    func testCostcoStyleLines() {
        let r = ReceiptParser.parse(lines: [
            "COSTCO WHOLESALE", "Springfield #158", "11/02/2026 14:32",
            "1234567 ORG BANANAS  2.49", "889911 KS PAPER TOWEL  22.99", "445566 GRND BEEF 2.1KG  18.40",
            "TPD/445566  3.00-", "SUBTOTAL  40.88", "GST  1.15", "**** TOTAL  42.03", "VISA  42.03", "THANK YOU!",
        ])
        XCTAssertEqual(r.store, "Costco")
        XCTAssertEqual(day(r.date), "2026-11-02")
        XCTAssertEqual(r.total, 42.03)
        XCTAssertEqual(r.items.map(\.name), ["ORG BANANAS", "KS PAPER TOWEL", "GRND BEEF 2.1KG"])
        XCTAssertEqual(r.items.map(\.amount), [2.49, 22.99, 15.40]) // $3 instant savings taken off the beef
        XCTAssertEqual(r.items.map(\.code), ["1234567", "889911", "445566"])
    }

    /// From a real Costco receipt: the total line was misread, and the card's
    /// "AMOUNT" line must not become an item.
    func testReturnReceiptIsMoneyBack() {
        // Costco style: refunded items and the total have a trailing minus
        let r = ReceiptParser.parse(lines: ["COSTCO WHOLESALE", "RETURN", "11/20/2026", "1555555 WOMENS GLOV 18.99-", "SUBTOTAL 18.99-", "GST 0.95-", "TOTAL 19.94-", "VISA REFUND 19.94"])
        XCTAssertEqual(r.items.map(\.amount), [-18.99])
        XCTAssertEqual(r.items.first?.code, "1555555")
        XCTAssertEqual(r.total!, -19.94, accuracy: 0.001)
        // no minus on the total, but the card line says refund
        let r2 = ReceiptParser.parse(lines: ["SPORT SHOP", "REFUND", "2026-11-20", "RUNNING SHOES -120.00", "VISA 126.00"])
        XCTAssertEqual(r2.total!, -126.00, accuracy: 0.001)
    }

    func testStopsAtTotalAndKeepsItemNumbers() {
        let r = ReceiptParser.parse(lines: [
            "COSTCO", "EWHOLESALE", "Springfield #158",
            "458 MILK 2%  5.81", "ENVIRO FEE C  0.07", "1615718 KS S'MORES  14.99 G", "348200 TOBLERON 750  18.99 G",
            "SUBTOTAL  39.86", "TAX  1.00", "**** TOTAL  40.8", "XXXXXXXXXXXX4298", "AMOUNT: $40.86", "CUSTOMER COPY",
        ])
        XCTAssertEqual(r.total, 40.86)
        XCTAssertEqual(r.items.map(\.name), ["MILK 2%", "ENVIRO FEE C", "KS S'MORES", "TOBLERON 750"])
        XCTAssertEqual(r.items.map(\.code), ["458", nil, "1615718", "348200"])
    }

    func testWeighedItemOnTwoLines() {
        let r = ReceiptParser.parse(lines: ["SAVE ON FOODS", "BANANAS", "1.20 kg @ $1.52/kg  1.82", "TOTAL  1.82"])
        XCTAssertEqual(r.items, [ParsedItem(name: "BANANAS", amount: 1.82)])
    }

    func testDates() {
        XCTAssertEqual(day(ReceiptParser.date(in: "2026-11-03 10:15")), "2026-11-03")
        XCTAssertEqual(day(ReceiptParser.date(in: "25/10/26")), "2026-10-25")
        XCTAssertEqual(day(ReceiptParser.date(in: "Nov 3, 2026")), "2026-11-03")
        XCTAssertEqual(day(ReceiptParser.date(in: "03 NOV 2026")), "2026-11-03")
        XCTAssertNil(ReceiptParser.date(in: "TOTAL 42.03"))
        // Superstore prints year/month/day: 26/08/30 is 30 Aug 2026, not 26 Aug 2030
        ReceiptParser.today = { ReceiptParser.date(in: "2026-12-14")! }
        defer { ReceiptParser.today = { Date() } }
        XCTAssertEqual(day(ReceiptParser.date(in: "26/08/30")), "2026-08-30")
        XCTAssertEqual(day(ReceiptParser.date(in: "26/09/12")), "2026-09-12")
        XCTAssertEqual(day(ReceiptParser.date(in: "26/11/24")), "2026-11-24")
        XCTAssertEqual(day(ReceiptParser.date(in: "25/10/26")), "2026-10-25")
    }

    /// Real on-device text recognition on a sample receipt image.
    func testReadsSampleReceiptImage() async throws {
        let url = Bundle(for: Self.self).url(forResource: "sample-receipt", withExtension: "png")!
        let img = UIImage(contentsOfFile: url.path)!
        let lines = try await OCR.lines(in: img)
        let r = ReceiptParser.parse(lines: lines)
        print("OCR lines:\n" + lines.joined(separator: "\n"))
        XCTAssertEqual(r.store, "Costco")
        XCTAssertEqual(day(r.date), "2026-11-02")
        XCTAssertEqual(r.total, 74.18)
        XCTAssertEqual(r.items.count, 6)
        XCTAssertEqual(r.items.first?.code, "1234567")
        XCTAssertEqual(r.items.reduce(0) { $0 + $1.amount }, 72.65, accuracy: 0.001)
    }
}
