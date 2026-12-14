import XCTest
@testable import HouseholdBudget

/// Runs only when a test server is given: TEST_RUNNER_HF_SERVER=http://localhost:8091 xcodebuild test …
@MainActor
final class ServerRoundTripTests: XCTestCase {
    func testScanUploadAndMatch() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let server = env["HF_SERVER"], let user = env["HF_USER"], let pw = env["HF_PASSWORD"] else { throw XCTSkip("no test server") }
        let api = Api()
        api.serverURL = server
        try await api.login(username: user, password: pw)
        XCTAssertNotNil(api.userName)
        let url = Bundle(for: Self.self).url(forResource: "sample-receipt", withExtension: "png")!
        let img = UIImage(contentsOfFile: url.path)!
        let lines = try await OCR.lines(in: img)
        let parsed = ReceiptParser.parse(lines: lines)
        let res = try await api.upload(image: img.uploadJPEG(), parsed: parsed, ocrText: lines.joined(separator: "\n"))
        XCTAssertTrue(res.autoLinked, "should match the $74.18 Costco expense")
        XCTAssertEqual(res.receipt.items.count, 6)
        XCTAssertEqual(res.receipt.items.first { $0.name.contains("BANANAS") }?.subcategory, "Produce")
        let list = try await api.receipts()
        XCTAssertTrue(list.contains { $0.id == res.receipt.id && $0.tx_id != nil })
    }
}
