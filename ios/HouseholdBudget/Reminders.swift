import Foundation
import UserNotifications
import BackgroundTasks

/// One reminder from the server (GET /api/reminders): for now, tax instalments.
struct Reminder: Codable, Hashable {
    let id: String
    let remindOn: String // YYYY-MM-DD, a week before `due`
    let due: String
    let title: String
    let body: String
}
struct RemindersReply: Codable { let reminders: [Reminder] }

/// Tax instalment reminders. The server works out the dates and amounts for whoever is signed in; this schedules
/// them on the phone as notifications at 9 am on each reminder day. Nothing goes through Apple's push service, so
/// they arrive even when the phone is away from home: the amounts are the ones from the last time the app checked in.
enum Reminders {
    static let prefix = "hb-reminder-"
    /// Listed under BGTaskSchedulerPermittedIdentifiers in project.yml.
    static let refreshTask = "com.householdbudget.reminders"
    private static let shownKey = "remindersShown"
    private static let dayFormat: DateFormatter = {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    /// 9 am on a YYYY-MM-DD day, in the phone's time zone.
    static func fireDate(_ day: String, calendar: Calendar = .current) -> Date? {
        let p = day.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2], hour: 9))
    }

    /// Replace the scheduled reminders with these. `ask`: may show the "allow notifications?" question (not from
    /// the background, where it can't be shown).
    static func schedule(_ list: [Reminder], ask: Bool, now: Date = Date()) async {
        let center = UNUserNotificationCenter.current()
        await clear()
        let today = dayFormat.string(from: now)
        // a reminder day that has passed while the due date hasn't (the app wasn't opened that week): say it now, once
        var shown = Set(UserDefaults.standard.stringArray(forKey: shownKey) ?? [])
        let wanted = list.filter { r in
            guard let at = fireDate(r.remindOn) else { return false }
            return at > now || (r.due >= today && !shown.contains(r.id + r.due))
        }
        guard !wanted.isEmpty else { return }
        let status = await center.notificationSettings().authorizationStatus
        if status == .notDetermined {
            guard ask, (try? await center.requestAuthorization(options: [.alert, .sound])) == true else { return }
        } else if status == .denied { return }
        for r in wanted {
            let c = UNMutableNotificationContent()
            c.title = r.title; c.body = r.body; c.sound = .default
            let trigger: UNNotificationTrigger
            if let at = fireDate(r.remindOn), at > now {
                trigger = UNCalendarNotificationTrigger(dateMatching: Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: at), repeats: false)
            } else {
                trigger = UNTimeIntervalNotificationTrigger(timeInterval: 5, repeats: false)
                shown.insert(r.id + r.due)
            }
            try? await center.add(UNNotificationRequest(identifier: prefix + r.id, content: c, trigger: trigger))
        }
        UserDefaults.standard.set(Array(shown.suffix(40)), forKey: shownKey)
    }

    /// Take away every scheduled reminder (signing out, or someone else signing in).
    static func clear() async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: ids)
    }

    /// Ask iOS to wake the app now and then to refresh the amounts (it decides when; at most a few times a day).
    static func scheduleBackgroundRefresh() {
        let r = BGAppRefreshTaskRequest(identifier: refreshTask)
        r.earliestBeginDate = Date().addingTimeInterval(12 * 3600)
        try? BGTaskScheduler.shared.submit(r)
    }
}
