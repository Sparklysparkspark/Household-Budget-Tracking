package com.householdbudget.app

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProbeTest {
    @Test fun firstAddressToAnswerWins() = runBlocking {
        // the home address never answers away from home; the other one answers quickly
        val start = System.currentTimeMillis()
        val got = Probe.first(listOf("http://home:30080", "http://tail:30080")) { a ->
            if (a == "http://home:30080") { delay(10_000); true } else { delay(50); true }
        }
        assertEquals("http://tail:30080", got)
        assertTrue("didn't wait for the slow one", System.currentTimeMillis() - start < 2_000)
    }

    @Test fun quickerAnswerBeatsListOrder() = runBlocking {
        val got = Probe.first(listOf("a", "b", "c")) { a -> delay(if (a == "c") 20 else 300); true }
        assertEquals("c", got)
    }

    @Test fun refusalsAndErrorsDontWin() = runBlocking {
        val got = Probe.first(listOf("a", "b", "c")) { a ->
            when (a) { "a" -> false; "b" -> throw IllegalStateException("boom"); else -> { delay(100); true } }
        }
        assertEquals("c", got)
    }

    @Test fun addressInUseGetsAHeadStart() = runBlocking {
        // at home: Tailscale answers a little quicker, but the home address in use answers well within its head start
        val got = Probe.first(listOf("http://home:30080", "http://tail:30080"), preferred = "http://home:30080", headStartMs = 400) { a ->
            delay(if (a == "http://home:30080") 200 else 20); true
        }
        assertEquals("http://home:30080", got)
        // away from home: the address in use never answers, so the other one still wins soon after the head start
        val start = System.currentTimeMillis()
        val away = Probe.first(listOf("http://home:30080", "http://tail:30080"), preferred = "http://home:30080", headStartMs = 400) { a ->
            if (a == "http://home:30080") { delay(10_000); true } else { delay(20); true }
        }
        assertEquals("http://tail:30080", away)
        assertTrue(System.currentTimeMillis() - start < 2_000)
    }

    @Test fun nobodyAnswers() = runBlocking {
        assertNull(Probe.first(listOf("a", "b")) { false })
        assertNull(Probe.first(emptyList()) { true })
    }

    @Test fun mergesReportedAddresses() {
        val merged = Probe.merge("http://192.168.1.20:30080",
            listOf("http://nas.example.ts.net:30080"),
            listOf("192.168.1.20:30080", "nas.example.ts.net:30080", "100.64.0.5:30080", "not an address"))
        assertEquals(listOf("http://nas.example.ts.net:30080", "http://100.64.0.5:30080"), merged)
        val many = Probe.merge("http://a", emptyList(), (1..20).map { "h$it:1" })
        assertEquals(7, many.size) // with the one in use, 8 in all
    }
}

class ProbeMemoryTest {
    @Test fun failsFastOnlyWhileARecentProbeSaidOffline() {
        val m = ProbeMemory(trustOfflineMs = 15_000)
        assertFalse("nothing known yet", m.failFast(1_000))
        m.record(false, 1_000)
        assertTrue(m.failFast(1_000))
        assertTrue(m.failFast(15_999))
        assertFalse("too old to trust", m.failFast(16_000))
        m.record(true, 20_000)
        assertFalse(m.failFast(20_001))
    }
}

class BannerTest {
    private val now = 1_000_000_000L

    @Test fun saysHowLongAgo() {
        assertEquals("just now", Banner.ago(now - 30_000, now))
        assertEquals("1 minute ago", Banner.ago(now - 60_000, now))
        assertEquals("5 minutes ago", Banner.ago(now - 5 * 60_000, now))
        assertEquals("2 hours ago", Banner.ago(now - 2 * 3_600_000, now))
        assertEquals("yesterday", Banner.ago(now - 30 * 3_600_000L, now))
        assertEquals("3 days ago", Banner.ago(now - 3 * 86_400_000L, now))
        assertEquals("just now", Banner.ago(now + 5_000, now)) // clock moved back
    }

    @Test fun textForEachState() {
        assertNull(Banner.text(Link.Online, now, now))
        assertEquals("Connecting to your budget…", Banner.text(Link.Checking, now, now))
        assertEquals("Can't reach your budget. Showing what was saved 5 minutes ago. Trying again…",
            Banner.text(Link.Offline, now - 5 * 60_000, now))
        assertEquals("Can't reach your budget. Nothing is saved on this phone yet. Trying again…", Banner.text(Link.Offline, 0, now))
        assertNull(Banner.waiting(0))
        assertEquals("1 receipt waiting to send", Banner.waiting(1))
        assertEquals("3 receipts waiting to send", Banner.waiting(3))
    }

    @Test fun noEmDashes() {
        val all = listOf(Banner.text(Link.Checking, 0, now), Banner.text(Link.Offline, now, now), Banner.text(Link.Offline, 0, now))
        for (t in all) assertFalse(t!!.contains('—'))
    }
}

class BudgetCheckTest {
    @org.junit.Test fun onlyTheBudgetCountsAsTheBudget() {
        org.junit.Assert.assertTrue(Probe.isBudgetSession("""{"user":null,"needsSetup":false}"""))
        org.junit.Assert.assertFalse(Probe.isBudgetSession("404 page not found"))
        org.junit.Assert.assertFalse(Probe.isBudgetSession("""{"user":null}"""))
        org.junit.Assert.assertTrue(Probe.isBudgetSignIn("""{"error":"Please sign in"}"""))
        org.junit.Assert.assertFalse(Probe.isBudgetSignIn("<html>401 Authorization Required</html>"))
        // only the budget's own "Please sign in" signs out; any other refusal doesn't
        org.junit.Assert.assertFalse(Probe.isBudgetSignIn("""{"error":"Wrong username or password"}"""))
        org.junit.Assert.assertFalse(Probe.isBudgetSignIn("""{"error":"Unauthorized"}"""))
        org.junit.Assert.assertFalse(Probe.isBudgetSignIn("""{"error":401}"""))
    }
    @org.junit.Test fun addressesAreCheckedAndGetThePort() {
        org.junit.Assert.assertEquals("http://100.64.1.2:30080", PairingCode.normalize("100.64.1.2"))
        org.junit.Assert.assertEquals("http://nas.example-tailnet.ts.net:30080", PairingCode.normalize(" nas.example-tailnet.ts.net:30080/ "))
        org.junit.Assert.assertEquals("http://192.168.1.20:30080", PairingCode.normalize("http://192.168.1.20:30080"))
        org.junit.Assert.assertEquals("https://budget.example.com", PairingCode.normalize("https://budget.example.com"))
        org.junit.Assert.assertNull(PairingCode.normalize("https://chat.example.com/oauth2/authorize?client_id=1&state=x"))
        org.junit.Assert.assertNull(PairingCode.normalize("my nas"))
    }
}
