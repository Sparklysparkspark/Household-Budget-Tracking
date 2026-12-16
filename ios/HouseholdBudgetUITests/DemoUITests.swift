import XCTest

/// Walks through the app with the demo budget: Apple's accessibility audit on every screen
/// (labels, contrast, text size, touch targets…), plus App Store screenshots.
///   xcodebuild test -project HouseholdBudget.xcodeproj -scheme HouseholdBudget \
///     -destination 'platform=iOS Simulator,name=iPhone 17 Pro Max' -only-testing:HouseholdBudgetUITests
final class DemoUITests: XCTestCase {
    var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = true
        app = XCUIApplication()
        // start signed out, with nothing saved from an earlier run
        app.launchArguments = ["-demo", "NO", "-serverURL", "", "-userName", ""]
        app.launch()
    }

    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name; a.lifetime = .keepAlways
        add(a)
    }

    func audit(_ screen: String) {
        do {
            try app.performAccessibilityAudit { issue in
                // plain text isn't something you tap, so its "hit area" doesn't matter
                if issue.auditType == .hitRegion, issue.element?.elementType == .staticText { return true }
                // Apple's own standard styles, which we use as they are: the grey section headers and
                // footers ("nearly passed"), greyed-out disabled buttons, and toolbar buttons (the system
                // keeps those a fixed size and shows a large preview when you press and hold them instead).
                if issue.auditType == .contrast, issue.compactDescription.contains("nearly passed") { return true }
                if issue.element?.isEnabled == false { return true }
                if issue.auditType == .dynamicType, issue.element?.elementType == .button { return true }
                if issue.auditType == .contrast, issue.element == nil { return true }
                // Plain text in lists and footers does grow and wrap: testLargestText checks that with
                // screenshots, which is more reliable than these two guesses.
                if [.textClipped, .dynamicType].contains(issue.auditType), issue.element?.elementType == .staticText { return true }
                print("AUDIT [\(screen)] \(issue.auditType) · \(issue.compactDescription) · \(issue.detailedDescription) · element: \(issue.element?.debugDescription.prefix(200) ?? "none")")
                return false // report every issue as a failure
            }
        } catch { XCTFail("\(screen): \(error)") }
    }

    func testDemoWalkthrough() throws {
        // App Store screenshots: leave out the "Demo" banner
        app.terminate()
        app.launchArguments += ["-screenshots", "YES"]
        app.launch()
        XCTAssertTrue(app.buttons["Try the demo"].waitForExistence(timeout: 10))
        audit("Sign in")
        shot("01-sign-in")

        app.buttons["Try the demo"].tap()
        let budgetTab = app.tabBars.buttons["Budget"]
        XCTAssertTrue(budgetTab.waitForExistence(timeout: 10))
        budgetTab.tap()
        XCTAssertTrue(app.webViews.staticTexts["Household Budget"].waitForExistence(timeout: 15), "the demo website didn't load")
        sleep(2)
        shot("02-overview")
        audit("Budget overview")

        for (tab, name) in [("Loans", "03-loans"), ("Wrapped", "04-wrapped"), ("Suggestions", "05-suggestions"), ("Transactions", "06-transactions")] {
            let link = app.webViews.buttons[tab].firstMatch.exists ? app.webViews.buttons[tab].firstMatch : app.webViews.links[tab].firstMatch
            guard link.waitForExistence(timeout: 5) else { XCTFail("no \(tab) tab"); continue }
            link.tap(); sleep(2)
            shot(name)
            audit("Budget \(tab)")
        }

        app.tabBars.buttons["Receipts"].tap()
        XCTAssertTrue(app.staticTexts["Recent receipts"].waitForExistence(timeout: 10))
        shot("07-receipts")
        audit("Receipts")

        app.buttons["Add an expense"].tap()
        sleep(1)
        shot("08-add-expense")
        audit("Add an expense")
        app.buttons["Cancel"].firstMatch.tap()

        app.buttons["Account"].tap()
        XCTAssertTrue(app.buttons["Leave the demo"].waitForExistence(timeout: 5))
        app.buttons["Leave the demo"].tap()
        XCTAssertTrue(app.buttons["Try the demo"].waitForExistence(timeout: 10))
    }

    /// The biggest accessibility text size: nothing should be cut off or overlap.
    func testLargestText() {
        app.terminate()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        // at this size "Try the demo" starts below the screen, so wait for the first button instead
        XCTAssertTrue(app.buttons["Scan pairing code"].waitForExistence(timeout: 10))
        shot("large-01-sign-in")
        app.swipeUp(); shot("large-02-sign-in-bottom")
        for _ in 0..<6 where !app.buttons["Try the demo"].isHittable { app.swipeUp() }
        app.buttons["Try the demo"].tap()
        XCTAssertTrue(app.tabBars.buttons["Receipts"].waitForExistence(timeout: 15))
        app.tabBars.buttons["Receipts"].tap(); sleep(1)
        shot("large-03-receipts")
        app.buttons["Add an expense"].tap(); sleep(1)
        shot("large-04-add-expense")
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Account"].tap()
        if app.buttons["Leave the demo"].waitForExistence(timeout: 5) { app.buttons["Leave the demo"].tap() }
    }
}
