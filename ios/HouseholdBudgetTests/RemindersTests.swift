import XCTest
import UserNotifications
@testable import HouseholdBudget

final class RemindersTests: XCTestCase {
    func testFiresAtNineOnTheReminderDay() {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "America/Vancouver")!
        let at = Reminders.fireDate("2027-03-08", calendar: cal)!
        let c = cal.dateComponents([.year, .month, .day, .hour, .minute], from: at)
        XCTAssertEqual([c.year, c.month, c.day, c.hour, c.minute], [2027, 3, 8, 9, 0])
        XCTAssertNil(Reminders.fireDate("soon"))
    }

    func testReadsTheServersReminders() throws {
        let json = #"{"reminders":[{"id":"instalment-2027-03-15","year":2027,"due":"2027-03-15","remindOn":"2027-03-08","minimum":774.24,"share":6493.78,"title":"Tax instalment due Mar 15","body":"Pay at least $775 by Mar 15 to avoid interest."}]}"#
        let r = try JSONDecoder().decode(RemindersReply.self, from: Data(json.utf8)).reminders
        XCTAssertEqual(r.first?.remindOn, "2027-03-08")
        XCTAssertEqual(r.first?.title, "Tax instalment due Mar 15")
    }
}

/// After RemindersUITests has signed in and allowed notifications (same test server).
@MainActor
final class RemindersServerTests: XCTestCase {
    func testScheduledFromServer() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let server = env["HF_SERVER"], let user = env["HF_USER"], let pw = env["HF_PASSWORD"] else { throw XCTSkip("no test server") }
        let center = UNUserNotificationCenter.current()
        guard await center.notificationSettings().authorizationStatus == .authorized else { throw XCTSkip("run RemindersUITests first to allow notifications") }
        let api = Api()
        api.demo = false
        api.serverURL = server
        try await api.login(address: server, username: user, password: pw)
        await api.refreshReminders(ask: false)
        let pending = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(Reminders.prefix) }
        XCTAssertFalse(pending.isEmpty)
        for p in pending {
            XCTAssertTrue(p.content.title.hasPrefix("Tax instalment due "))
            let t = try XCTUnwrap(p.trigger as? UNCalendarNotificationTrigger)
            XCTAssertEqual(t.dateComponents.hour, 9)
            XCTAssertEqual(t.dateComponents.day, 8) // a week before the 15th
        }
        print("REMINDERS:", pending.map { "\($0.content.title) · \($0.content.body)" })
        // signing out takes them away
        await api.logout()
        let after = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(Reminders.prefix) }
        XCTAssertTrue(after.isEmpty)
    }
}
