import XCTest
@testable import HouseholdBudget

/// Runs only when a test server is given: TEST_RUNNER_HF_SERVER=http://localhost:8091 xcodebuild test …
@MainActor
final class ServerRoundTripTests: XCTestCase {
    func testScanUploadAndMatch() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let server = env["HF_SERVER"], let user = env["HF_USER"], let pw = env["HF_PASSWORD"] else { throw XCTSkip("no test server") }
        let api = Api()
        api.demo = false // a UI test may have left the demo on
        api.serverURL = server
        try await api.login(address: server, username: user, password: pw)
        XCTAssertNotNil(api.userName)
        let url = Bundle(for: Self.self).url(forResource: "sample-receipt", withExtension: "png")!
        let img = UIImage(contentsOfFile: url.path)!
        let lines = try await OCR.lines(in: img)
        var parsed = ReceiptParser.parse(lines: lines)
        // sort on the "phone" with Apple's model, as the review screen does
        let buckets = try await api.buckets()
        XCTAssertTrue(buckets.contains { $0.name == "Household supplies" })
        let picks = await Categorizer.suggest(parsed.items.map(\.name), buckets: buckets)
        print("Model available: \(Categorizer.isAvailable)")
        for (i, p) in picks.enumerated() { parsed.items[i].bucket = p; print("  \(parsed.items[i].name) -> \(p ?? "nil")") }
        // saved on the phone at once, then sent: it leaves the outbox and is matched on the server
        for p in PendingScan.all() { p.remove() }
        do { _ = try await api.upload(image: img.uploadJPEG(), parsed: parsed, ocrText: lines.joined(separator: "\n")); XCTFail("should be queued") }
        catch ApiError.queued {}
        await api.sendPending()
        XCTAssertTrue(PendingScan.all().isEmpty, "sent and taken off the phone")
        let list = try await api.receipts()
        let res = try XCTUnwrap(list.first { $0.items.contains { $0.name.contains("BANANAS") } })
        XCTAssertNotNil(res.tx_id, "should match the $74.18 Costco expense")
        XCTAssertEqual(res.items.count, 6)
        XCTAssertEqual(res.items.first { $0.name.contains("BANANAS") }?.subcategory, "Produce")
        XCTAssertEqual(res.items.first { $0.name.contains("PAPER TOWEL") }?.subcategory, "Household supplies")
        XCTAssertEqual(res.items.first?.code, "1234567")
    }

    /// With a server given (TEST_RUNNER_HF_SERVER=…), the quick check finds it.
    func testQuickCheckFindsServer() async throws {
        guard let server = ProcessInfo.processInfo.environment["HF_SERVER"] else { throw XCTSkip("no test server") }
        let api = Api()
        api.demo = false // a UI test may have left the demo on
        api.serverURL = server
        let ok = await api.probe()
        XCTAssertTrue(ok)
        XCTAssertFalse(api.offline)
    }

    /// Away from home the server's address gets no answer at all. A scan must be kept on the phone at once,
    /// not sit on "Sending…". 10.255.255.1 is a private address that never answers, like the NAS from a store.
    func testScanIsKeptQuicklyWhenServerDoesNotAnswer() async throws {
        let api = Api()
        api.demo = false // a UI test may have left the demo on
        api.serverURL = "http://10.255.255.1:30080"
        for p in PendingScan.all() { p.remove() }
        let before = PendingScan.all().count
        let start = Date()
        var parsed = ParsedReceipt()
        parsed.store = "Test Store"
        parsed.total = 12.34
        do { _ = try await api.upload(image: nil, parsed: parsed, ocrText: ""); XCTFail("should not send") }
        catch ApiError.queued {}
        let took = Date().timeIntervalSince(start)
        XCTAssertLessThan(took, 1, "saved on the phone at once, took \(took)s")
        XCTAssertEqual(PendingScan.all().count, before + 1)
        XCTAssertEqual(api.pending.count, before + 1)
        // the send behind it finds no server within seconds, and the receipt stays waiting
        for _ in 0..<60 where !api.offline { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertTrue(api.offline)
        XCTAssertEqual(PendingScan.all().count, before + 1)
        for p in PendingScan.all() { p.remove() }
    }

    func testPairingCodeIsReadFromTheQR() {
        let p = PairingCode.parse(#"{"v":1,"kind":"household-budget","name":"desk","addresses":["192.168.1.20:30080","100.101.1.2:30080"],"code":"482913"}"#)
        XCTAssertEqual(p?.addresses.count, 2)
        XCTAssertEqual(p?.code, "482913")
        XCTAssertNil(PairingCode.parse("https://example.com"))
        XCTAssertNil(PairingCode.parse(#"{"v":1,"kind":"lifer","addresses":["a:1"],"code":"482913"}"#))
        XCTAssertNil(PairingCode.parse(#"{"v":1,"kind":"household-budget","addresses":[],"code":"482913"}"#))
        XCTAssertNil(PairingCode.parse(#"{"v":1,"kind":"household-budget","addresses":["a:1"],"code":"48291"}"#))
    }

    /// With a desktop app showing a pairing code (TEST_RUNNER_HF_PAIR='<the QR JSON>'), pair for real.
    func testPairsWithAComputer() async throws {
        guard let json = ProcessInfo.processInfo.environment["HF_PAIR"], let p = PairingCode.parse(json) else { throw XCTSkip("no pairing code") }
        let api = Api()
        api.demo = false // a UI test may have left the demo on
        try await api.pair(p)
        XCTAssertNotNil(api.userName)
        let r = try await api.receipts()
        XCTAssertNotNil(r)
    }
}
