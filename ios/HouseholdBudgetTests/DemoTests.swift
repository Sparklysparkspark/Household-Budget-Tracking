import XCTest
@testable import HouseholdBudget

final class DemoTests: XCTestCase {
    func testShiftMovesDatesAndYears() {
        let v = DemoBudget.shift(["date": "2026-12-30", "year": 2026, "at": "2026-01-01T10:00:00Z", "list": [["year": 2025]], "name": "2026 plan"], days: 7, years: 1) as! [String: Any]
        XCTAssertEqual(v["date"] as? String, "2027-01-06")
        XCTAssertEqual(v["year"] as? Int, 2027, "a year next to a date follows the date")
        XCTAssertEqual(v["at"] as? String, "2026-01-08T10:00:00Z")
        XCTAssertEqual(((v["list"] as? [[String: Any]])?.first?["year"]) as? Int, 2026)
        XCTAssertEqual(v["name"] as? String, "2026 plan", "text that isn't a date stays")
    }

    func testDemoLoadsAndLooksRecent() throws {
        let (status, body) = DemoBudget.shared.site("/api/data", method: "GET")
        XCTAssertEqual(status, 200)
        let data = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        let dates = (data["transactions"] as? [[String: Any]] ?? []).compactMap { $0["date"] as? String }
        XCTAssertGreaterThan(dates.count, 500)
        let last = try XCTUnwrap(DemoBudget.dayFormat.date(from: try XCTUnwrap(dates.max())))
        XCTAssertLessThan(abs(last.timeIntervalSinceNow), 15 * 86_400, "the demo's last purchase should be within about two weeks of today")
        XCTAssertEqual(DemoBudget.shared.site("/api/transactions", method: "POST").status, 403, "the website can't change the demo")
    }

    func testReceiptFlowInDemo() throws {
        let demo = DemoBudget.shared
        let body = try JSONSerialization.data(withJSONObject: ["store": "Test Mart", "total": 12.5, "date": "2026-01-02", "items": [["name": "BREAD", "amount": 12.5]]])
        let up = try JSONDecoder().decode(UploadResult.self, from: try demo.api("/api/receipts", method: "POST", body: body))
        XCTAssertEqual(up.receipt.store, "Test Mart")
        XCTAssertFalse(up.candidates.isEmpty)
        _ = try demo.api("/api/receipts/\(up.receipt.id)", method: "PATCH", body: try JSONSerialization.data(withJSONObject: ["tx_id": up.candidates[0].id]))
        var list = try JSONDecoder().decode([Receipt].self, from: try demo.api("/api/receipts", method: "GET", body: nil))
        XCTAssertEqual(list.first { $0.id == up.receipt.id }?.tx_id, up.candidates[0].id)
        _ = try demo.api("/api/receipts/\(up.receipt.id)", method: "DELETE", body: nil)
        list = try JSONDecoder().decode([Receipt].self, from: try demo.api("/api/receipts", method: "GET", body: nil))
        XCTAssertNil(list.first { $0.id == up.receipt.id })
        XCTAssertFalse(try JSONDecoder().decode([SpendCategory].self, from: try demo.api("/api/categories", method: "GET", body: nil)).isEmpty)
        XCTAssertFalse(try JSONDecoder().decode([Bucket].self, from: try demo.api("/api/buckets", method: "GET", body: nil)).isEmpty)
    }
}
