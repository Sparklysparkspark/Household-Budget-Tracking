package com.householdbudget.app

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate

/** The same cases as the iPhone app's ReceiptParserTests. */
class ReceiptParserTest {
    private fun day(d: LocalDate?) = d?.toString()

    @After fun resetToday() { ReceiptParser.today = { LocalDate.now() } }

    @Test fun costcoStyleLines() {
        val r = ReceiptParser.parse(listOf(
            "COSTCO WHOLESALE", "Springfield #158", "11/02/2026 14:32",
            "1234567 ORG BANANAS  2.49", "889911 KS PAPER TOWEL  22.99", "445566 GRND BEEF 2.1KG  18.40",
            "TPD/445566  3.00-", "SUBTOTAL  40.88", "GST  1.15", "**** TOTAL  42.03", "VISA  42.03", "THANK YOU!",
        ))
        assertEquals("Costco", r.store)
        assertEquals("2026-11-02", day(r.date))
        assertEquals(42.03, r.total!!, 0.0001)
        assertEquals(listOf("ORG BANANAS", "KS PAPER TOWEL", "GRND BEEF 2.1KG"), r.items.map { it.name })
        assertEquals(listOf(2.49, 22.99, 15.40), r.items.map { it.amount }) // $3 instant savings taken off the beef
        assertEquals(listOf("1234567", "889911", "445566"), r.items.map { it.code })
    }

    @Test fun returnReceiptIsMoneyBack() {
        val r = ReceiptParser.parse(listOf("COSTCO WHOLESALE", "RETURN", "11/20/2026", "1555555 WOMENS GLOV 18.99-", "SUBTOTAL 18.99-", "GST 0.95-", "TOTAL 19.94-", "VISA REFUND 19.94"))
        assertEquals(listOf(-18.99), r.items.map { it.amount })
        assertEquals("1555555", r.items.first().code)
        assertEquals(-19.94, r.total!!, 0.001)
        val r2 = ReceiptParser.parse(listOf("SPORT SHOP", "REFUND", "2026-11-20", "RUNNING SHOES -120.00", "VISA 126.00"))
        assertEquals(-126.00, r2.total!!, 0.001)
    }

    @Test fun stopsAtTotalAndKeepsItemNumbers() {
        val r = ReceiptParser.parse(listOf(
            "COSTCO", "EWHOLESALE", "Springfield #158",
            "458 MILK 2%  5.81", "ENVIRO FEE C  0.07", "1615718 KS S'MORES  14.99 G", "348200 TOBLERON 750  18.99 G",
            "SUBTOTAL  39.86", "TAX  1.00", "**** TOTAL  40.8", "XXXXXXXXXXXX4298", "AMOUNT: $40.86", "CUSTOMER COPY",
        ))
        assertEquals(40.86, r.total!!, 0.0001)
        assertEquals(listOf("MILK 2%", "ENVIRO FEE C", "KS S'MORES", "TOBLERON 750"), r.items.map { it.name })
        assertEquals(listOf("458", null, "1615718", "348200"), r.items.map { it.code })
    }

    @Test fun weighedItemOnTwoLines() {
        val r = ReceiptParser.parse(listOf("SAVE ON FOODS", "BANANAS", "1.20 kg @ $1.52/kg  1.82", "TOTAL  1.82"))
        assertEquals(listOf(ParsedItem("BANANAS", 1.82)), r.items)
        assertEquals("Save-On-Foods", r.store)
    }

    @Test fun thousandsCommaPrices() {
        assertEquals(1299.99, ReceiptParser.price("TOTAL 1,299.99")!!.first, 0.0001)
        assertEquals(12345.67, ReceiptParser.price("TOTAL  12,345.67")!!.first, 0.0001)
        assertEquals(-1299.99, ReceiptParser.price("TV RETURN 1,299.99-")!!.first, 0.0001)
        assertEquals(12.99, ReceiptParser.price("MILK 12,99")!!.first, 0.0001) // a decimal comma still works
        assertEquals(2.49, ReceiptParser.price("BANANAS 2.49")!!.first, 0.0001)
        val r = ReceiptParser.parse(listOf("BEST BUY", "65IN TELEVISION  1,149.99", "SUBTOTAL  1,149.99", "GST  57.50", "TOTAL 1,207.49", "VISA  1,207.49"))
        assertEquals(1207.49, r.total!!, 0.0001)
        assertEquals(listOf(1149.99), r.items.map { it.amount })
    }

    @Test fun dates() {
        assertEquals("2026-11-03", day(ReceiptParser.date("2026-11-03 10:15")))
        assertEquals("2026-11-03", day(ReceiptParser.date("Nov 3, 2026")))
        assertEquals("2026-11-03", day(ReceiptParser.date("03 NOV 2026")))
        assertNull(ReceiptParser.date("TOTAL 42.03"))
        // Superstore prints year/month/day: 26/08/30 is 30 Aug 2026, not 26 Aug 2030
        ReceiptParser.today = { LocalDate.of(2026, 12, 14) }
        assertEquals("2026-08-30", day(ReceiptParser.date("26/08/30")))
        assertEquals("2026-09-12", day(ReceiptParser.date("26/09/12")))
        assertEquals("2026-11-24", day(ReceiptParser.date("26/11/24")))
        assertEquals("2026-10-25", day(ReceiptParser.date("25/10/26")))
    }

    @Test fun ocrRowsAreJoinedLeftToRight() {
        // two words at the same height become one line; a lower one starts a new line
        val rows = Ocr.group(listOf(
            Ocr.Box(left = 300, top = 100, bottom = 120, text = "1.82"),
            Ocr.Box(left = 10, top = 102, bottom = 122, text = "BANANAS"),
            Ocr.Box(left = 10, top = 140, bottom = 160, text = "TOTAL"),
        ))
        assertEquals(listOf("BANANAS  1.82", "TOTAL"), rows)
    }
}
