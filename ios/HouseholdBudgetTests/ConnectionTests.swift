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

    /// The address in use is kept when it answers, even if another (Tailscale at home) answers a little faster.
    func testTheAddressInUseIsKeptWhenItAnswers() async {
        let found = await Api.firstAnswering(["192.168.1.20:30080", "nas.example.ts.net:30080"]) { a in
            if a.contains("192.168") { try? await Task.sleep(for: .milliseconds(150)) }
            return true
        }
        XCTAssertEqual(found, "http://192.168.1.20:30080")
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

    func testOnlyTheBudgetCountsAsTheBudget() {
        XCTAssertTrue(Api.isBudgetSession(Data(#"{"user":null,"needsSetup":false}"#.utf8)))
        XCTAssertFalse(Api.isBudgetSession(Data("404 page not found".utf8)), "the NAS's own admin page")
        XCTAssertFalse(Api.isBudgetSession(Data(#"{"user":null}"#.utf8)))
        XCTAssertTrue(Api.isBudgetSignIn(Data(#"{"error":"Please sign in"}"#.utf8)))
        XCTAssertFalse(Api.isBudgetSignIn(Data("<html>401 Authorization Required</html>".utf8)))
        XCTAssertFalse(Api.isBudgetSignIn(Data(#"{"error":"Unauthorized"}"#.utf8))) // another app at that address
    }

    func testAddressesAreCheckedAndGetThePort() {
        XCTAssertEqual(Api.cleanAddress("100.64.1.2"), "http://100.64.1.2:30080")
        XCTAssertEqual(Api.cleanAddress(" nas.example-tailnet.ts.net:30080/ "), "http://nas.example-tailnet.ts.net:30080")
        XCTAssertEqual(Api.cleanAddress("http://192.168.1.20:30080"), "http://192.168.1.20:30080")
        XCTAssertEqual(Api.cleanAddress("https://budget.example.com"), "https://budget.example.com")
        XCTAssertNil(Api.cleanAddress("https://chat.example.com/oauth2/authorize?client_id=1&state=x"))
        XCTAssertNil(Api.cleanAddress("my nas"))
        XCTAssertEqual(Api.cleanAddress("[fd7a:115c::1]"), "http://[fd7a:115c::1]:30080")
        XCTAssertEqual(Api.cleanAddress("http://[fd7a::1]:30080"), "http://[fd7a::1]:30080")
        XCTAssertNil(Api.cleanAddress(""))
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

/// The saved copy of the website must include every script the page loads, or it shows blank.
final class SavedSiteTests: XCTestCase {
    func testScriptsThePageLoadsAreFound() {
        XCTAssertEqual(OfflineSite.references("/app.js", "import { a } from './finance.js?v=22';\nimport('./instalments.js?v=2').then(x)\nconst s = 'from nowhere';"), ["/finance.js", "/instalments.js"])
        XCTAssertEqual(OfflineSite.references("/", #"<link rel="stylesheet" href="/budget.css?v=45"><script type="module" src="/app.js?v=68"></script><a href="/">"#), ["/budget.css", "/app.js"])
        XCTAssertEqual(OfflineSite.resolve("/vendor/x/a.js", "../b.js"), "/vendor/b.js")
    }

    /// Every script in the real website is found by following the page's references.
    func testEveryScriptInTheWebsiteIsReachable() throws {
        let pub = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("public")
        guard FileManager.default.fileExists(atPath: pub.path) else { throw XCTSkip("website files not found") }
        var seen = Set<String>(), todo = OfflineSite.paths
        while let p = todo.popLast() {
            if seen.contains(p) || p.hasPrefix("/api/") { continue }
            seen.insert(p)
            let f = pub.appendingPathComponent(p == "/" ? "index.html" : String(p.dropFirst()))
            guard let t = try? String(contentsOf: f, encoding: .utf8) else { continue }
            todo += OfflineSite.references(p, t)
        }
        let scripts = try FileManager.default.contentsOfDirectory(atPath: pub.path).filter { $0.hasSuffix(".js") && $0 != "sw.js" }
        for s in scripts where s != "app.js" {
            // a script nothing imports isn't needed; one that is imported must be found
            let importers = scripts.filter { (try? String(contentsOf: pub.appendingPathComponent($0), encoding: .utf8))?.contains("./\(s)") == true }
            if !importers.isEmpty { XCTAssertTrue(seen.contains("/" + s), "\(s) is loaded by the page but the saved copy would miss it") }
        }
        XCTAssertTrue(seen.contains("/instalments.js"))
    }
}
