package com.householdbudget.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairingTest {
    @Test fun readsAPairingCode() {
        val p = PairingCode.parse("""{"v":1,"kind":"household-budget","name":"Kitchen Mac","addresses":["192.168.1.20:30080","http://100.101.102.103:30080/"],"code":"482913"}""")!!
        assertEquals("Kitchen Mac", p.name)
        assertEquals(listOf("http://192.168.1.20:30080", "http://100.101.102.103:30080"), p.addresses)
        assertEquals("482913", p.code)
    }

    @Test fun refusesOtherCodes() {
        assertNull(PairingCode.parse("https://example.com"))
        assertNull(PairingCode.parse("""{"v":2,"kind":"household-budget","addresses":["a:1"],"code":"482913"}"""))
        assertNull(PairingCode.parse("""{"v":1,"kind":"lifer","addresses":["a:1"],"code":"482913"}"""))
        assertNull(PairingCode.parse("""{"v":1,"kind":"household-budget","addresses":[],"code":"482913"}"""))
        assertNull(PairingCode.parse("""{"v":1,"kind":"household-budget","addresses":["a:1","b:1","c:1","d:1","e:1","f:1","g:1","h:1","i:1"],"code":"482913"}"""))
        assertNull(PairingCode.parse("""{"v":1,"kind":"household-budget","addresses":["a:1"],"code":"12ab"}"""))
        assertNull(PairingCode.parse("""{"v":1,"kind":"household-budget","addresses":["ftp://a:1"],"code":"482913"}"""))
        assertNull(PairingCode.parse("""{"v":1,"kind":"household-budget","addresses":[5],"code":"482913"}"""))
    }

    @Test fun normalizesTypedAddresses() {
        assertEquals("http://nas:30080", PairingCode.normalize(" nas:30080/ "))
        assertEquals("https://budget.example", PairingCode.normalize("https://budget.example"))
        assertNull(PairingCode.normalize("http://"))
        assertNull(PairingCode.normalize("my nas"))
    }
}

class OfflineSiteTest {
    @Test fun findsWhatThePageLoads() {
        val html = """<link href="/budget.css?v=35"><a href="#overview"></a><script src="/vendor/chart.js"></script><script type="module" src="/app.js?v=55"></script>"""
        assertEquals(listOf("/budget.css", "/vendor/chart.js", "/app.js"), OfflineSite.references("/", html))
        val js = "import { a } from './finance.js?v=20'\nimport {b} from \"../lib/x.js\"\nconst m = await import('./wrapped.js?v=5')"
        assertEquals(listOf("/finance.js", "/lib/x.js", "/wrapped.js"), OfflineSite.references("/app.js", js))
        assertEquals("/vendor/y.js", OfflineSite.resolve("/vendor/chart.js", "./y.js"))
    }
}
