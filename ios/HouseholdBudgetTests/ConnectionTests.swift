import XCTest
@testable import HouseholdBudget

/// Finding the server quickly and saying so: the parts that don't need a network.
final class ConnectionTests: XCTestCase {
    func testTheFirstAddressThatAnswersWinsWithoutWaitingForTheRest() async {
        let start = Date()
        let found = await Api.firstAnswering(["192.168.1.20:30080", "nas.example.ts.net:30080/"]) { a in
            if a.contains("192.168") { try? await Task.sleep(for: .seconds(5)); return false } // home address from away: no answer
            return true
        }
        XCTAssertEqual(found, "http://nas.example.ts.net:30080")
        XCTAssertLessThan(Date().timeIntervalSince(start), 2, "doesn't wait for the address that never answers")
    }

    func testNoAddressAnswering() async {
        let found = await Api.firstAnswering(["a:1", "b:2"]) { _ in false }
        XCTAssertNil(found)
        let none = await Api.firstAnswering([]) { _ in true }
        XCTAssertNil(none)
    }

    func testLearnedAddressesAreAddedOnceWithoutTheOneInUse() {
        let m = Api.merge(current: "192.168.1.20:30080", saved: ["http://nas.example.ts.net:30080"], learned: ["192.168.1.20:30080", "nas.example.ts.net:30080", "100.64.0.9:30080"])
        XCTAssertEqual(m, ["http://nas.example.ts.net:30080", "http://100.64.0.9:30080"])
        XCTAssertEqual(Api.merge(current: "x", saved: [], learned: (1...12).map { "10.0.0.\($0):1" }).count, 8)
    }

    func testBannerText() {
        let now = Date()
        XCTAssertEqual(ConnectionBanner.text(link: .checking, demo: false, savedAt: nil, waiting: 0, now: now), "Connecting to your budget…")
        XCTAssertNil(ConnectionBanner.text(link: .online, demo: false, savedAt: nil, waiting: 0, now: now))
        XCTAssertEqual(ConnectionBanner.text(link: .online, demo: false, savedAt: nil, waiting: 2, now: now), "Sending 2 receipts…")
        let off = ConnectionBanner.text(link: .offline, demo: false, savedAt: now.addingTimeInterval(-7200), waiting: 1, now: now) ?? ""
        XCTAssertTrue(off.hasPrefix("Can't reach your budget. Showing what was saved 2 hours ago. Trying again…"), off)
        XCTAssertTrue(off.hasSuffix("1 receipt waiting to send."), off)
        XCTAssertEqual(ConnectionBanner.text(link: .offline, demo: false, savedAt: nil, waiting: 0, now: now), "Can't reach your budget. Nothing is saved on this phone yet. Trying again…")
        XCTAssertNil(ConnectionBanner.text(link: .offline, demo: true, savedAt: nil, waiting: 0, now: now))
    }
}
