package com.householdbudget.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Duration
import java.time.Instant
import java.time.ZoneId

class RemindersTest {
    private val zone = ZoneId.of("America/Regina") // Saskatchewan: no clock changes, always UTC-6
    private fun r(remindOn: String, due: String) = Reminder("instalment-$due", remindOn, due, "Tax instalment due", "Pay")

    @Test fun firesAtNineOnTheReminderDay() {
        assertEquals(Instant.parse("2027-03-08T15:00:00Z"), Reminders.fireAt("2027-03-08", zone)) // 9 am there
        assertNull(Reminders.fireAt("soon", zone))
    }

    @Test fun schedulesUpcomingAndSaysMissedOnesOnce() {
        val now = Instant.parse("2027-03-10T18:00:00Z")
        val list = listOf(r("2027-03-08", "2027-03-15"), r("2027-06-08", "2027-06-15"), r("2026-12-08", "2026-12-15"))
        val p = Reminders.plan(list, now, "2027-03-10", emptySet(), zone)
        assertEquals(listOf("2027-03-15", "2027-06-15"), p.map { it.first.due })
        assertEquals(Duration.ZERO, p[0].second) // the reminder day passed, the due date hasn't: right away
        assertEquals(Duration.between(now, Instant.parse("2027-06-08T15:00:00Z")), p[1].second)
        // already said: not again
        assertEquals(listOf("2027-06-15"), Reminders.plan(list, now, "2027-03-10", setOf("instalment-2027-03-152027-03-15"), zone).map { it.first.due })
    }

    @Test fun readsTheServersReminders() {
        val text = """{"reminders":[{"id":"instalment-2027-03-15","year":2027,"due":"2027-03-15","remindOn":"2027-03-08","minimum":774.24,"share":6493.78,"title":"Tax instalment due Mar 15","body":"Pay at least ${'$'}775"}]}"""
        val r = json.decodeFromString(RemindersReply.serializer(), text).reminders
        assertEquals("2027-03-08", r[0].remindOn)
    }
}
