import XCTest

/// With a test server (TEST_RUNNER_HF_SERVER, HF_USER, HF_PASSWORD), signing in asks to allow notifications for the
/// tax instalment reminders. Then RemindersTests.testScheduledFromServer checks they were scheduled.
final class RemindersUITests: XCTestCase {
    func testSigningInAsksForReminders() throws {
        let env = ProcessInfo.processInfo.environment
        guard let server = env["HF_SERVER"], let user = env["HF_USER"], let pw = env["HF_PASSWORD"] else { throw XCTSkip("no test server") }
        let app = XCUIApplication()
        app.launchArguments = ["-demo", "NO", "-serverURL", "", "-userName", ""]
        app.launch()
        app.buttons["Connect to my own computer"].firstMatch.tap()
        app.buttons["Sign in with an address and password instead"].tap()
        let address = app.textFields["Server address"]
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        address.tap(); address.typeText(server)
        app.textFields["Username"].tap(); app.textFields["Username"].typeText(user)
        app.secureTextFields["Password"].tap(); app.secureTextFields["Password"].typeText(pw)
        app.buttons["Sign in"].tap()
        // iOS asks once; the reminders are scheduled after "Allow"
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
        XCTAssertTrue(allow.waitForExistence(timeout: 15), "should ask to allow notifications")
        allow.tap()
        XCTAssertTrue(app.tabBars.buttons["Receipts"].waitForExistence(timeout: 10))
    }
}
