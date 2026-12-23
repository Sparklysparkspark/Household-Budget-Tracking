package com.householdbudget.app

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class HostedTest {
    private val key = ByteArray(32) { 7 }

    @Test fun opensABoxMadeByTheComputer() {
        val box = Base64.getDecoder().decode(
            "AfKeCvpLNyyeK4L3JEZ2Q8+J+k8g3m8QayqyoanqGO5CY4Ukt93hgrRc7Akb31GpSdb+Vr8LOsA75t8LXjcj8IYZB7W/Hmc4ytXouOlqAkL8m+yeM0Hqoehwl+yC")
        val plain = String(Hosted.open(box, key))
        assertEquals(json.parseToJsonElement("""{"v":1,"kind":"changes","actions":[{"type":"receipt","id":123}]}"""), json.parseToJsonElement(plain))
    }

    @Test fun sealsAndOpens() {
        val plain = "a receipt, with ünïcode".toByteArray()
        val box = Hosted.seal(plain, key)
        assertEquals(1.toByte(), box[0])
        assertEquals(1 + 12 + plain.size + 16, box.size)
        assertArrayEquals(plain, Hosted.open(box, key))
        // a fresh nonce each time
        assertFalse(box.contentEquals(Hosted.seal(plain, key)))
        // the wrong key, or a changed byte, doesn't open
        assertThrows(Exception::class.java) { Hosted.open(box, ByteArray(32) { 8 }) }
        assertThrows(Exception::class.java) { Hosted.open(box.copyOf().also { it[20] = (it[20] + 1).toByte() }, key) }
    }

    @Test fun idsCarryTheSlot() {
        for (slot in listOf(1, 7, 4095)) {
            val id = Hosted.newId(slot)
            assertEquals(slot.toLong(), id % 4096)
            assertTrue(id > 0)
        }
        assertEquals(1000L * 4096 + 3, Hosted.newId(3, nowMs = 1_735_689_600_000L + 1000))
    }

    @Test fun buildsTheReceiptEntry() {
        val s = Hosted.Session("https://example.com", "t", "", device = 42, slot = 5, account = "9", name = "Sam", household = "h")
        val receipt = json.parseToJsonElement("""{"store":"Corner Shop","total":4.5,"image":"AAAA","hosted_id":777}""").jsonObject
        val e = Hosted.receiptEntry(s, receipt, "abc")
        assertEquals(JsonPrimitive(42), e["device"])
        assertEquals(0, e["changes"]!!.jsonArray.size)
        val a = e["actions"]!!.jsonArray.single().jsonObject
        assertEquals(JsonPrimitive(777), a["id"])
        assertEquals(JsonPrimitive("9"), a["account"])
        assertEquals(JsonPrimitive("abc"), a["image"])
        val body = a["body"] as JsonObject
        assertNull(body["image"]); assertNull(body["hosted_id"])
        assertEquals(JsonPrimitive("Corner Shop"), body["store"])
        // no photo: no image field
        assertNull(Hosted.receiptEntry(s, receipt, null)["actions"]!!.jsonArray.single().jsonObject["image"])
    }

    @Test fun readsTheSignInReply() {
        val ok = """{"token":"t","account":{"id":12,"name":"Sam","email":"sam@example.com"},"device":{"id":3,"slot":2},"household":{"id":"h1","name":"Home"},"key":"a2V5"}"""
        val s = Hosted.sessionFrom("https://example.com", "sam@example.com", ok)
        assertEquals("12", s.account); assertEquals(2, s.slot); assertEquals(3L, s.device); assertEquals("h1", s.household)
        val noHousehold = ok.replace(""""household":{"id":"h1","name":"Home"}""", """"household":null""")
        assertTrue(assertThrows(Hosted.Failure::class.java) { Hosted.sessionFrom("x", "e", noHousehold) }.message!!.contains("isn't in a household"))
        val noKey = ok.replace(""","key":"a2V5"""", "")
        assertTrue(assertThrows(Hosted.Failure::class.java) { Hosted.sessionFrom("x", "e", noKey) }.message!!.contains("Private"))
        val slot0 = ok.replace(""""slot":2""", """"slot":0""")
        assertTrue(assertThrows(Hosted.Failure::class.java) { Hosted.sessionFrom("x", "e", slot0) }.message!!.contains("place in the household"))
    }

    @Test fun cleansTheServiceAddress() {
        assertEquals("https://example.com", Hosted.cleanService(" example.com/ "))
        assertEquals("http://localhost:8787", Hosted.cleanService("http://localhost:8787//"))
    }

    @Test fun currencyChoicesHaveNoRepeats() {
        val c = currencyChoices("CAD", "EUR")
        assertEquals(listOf("CAD", "EUR"), c.take(2))
        assertEquals(c.size, c.toSet().size)
        assertTrue("USD" in c)
        assertEquals("CAD", currencyChoices("CAD", "CAD")[0])
        assertFalse(currencyChoices("CAD", "CAD")[1] == "CAD")
    }
}
