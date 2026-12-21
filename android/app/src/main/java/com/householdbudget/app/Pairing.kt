package com.householdbudget.app

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject

/** What a pairing QR code on the budget computer holds: where to find it, and a one-time code. */
data class PairingCode(val name: String, val addresses: List<String>, val code: String) {
    companion object {
        /** The pairing QR's text, or null if it isn't a Household Budget pairing code. */
        fun parse(text: String): PairingCode? {
            val o = runCatching { Json.parseToJsonElement(text.trim()).jsonObject }.getOrNull() ?: return null
            if ((o["v"] as? JsonPrimitive)?.intOrNull != 1) return null
            if (o.string("kind") != "household-budget") return null
            val code = o.string("code")?.trim() ?: return null
            if (!isCode(code)) return null
            val raw = (o["addresses"] as? JsonArray) ?: return null
            if (raw.size !in 1..8) return null
            val addresses = raw.map { el -> (el as? JsonPrimitive)?.takeIf { it.isString }?.content?.let(::normalize) ?: return null }
            return PairingCode(o.string("name")?.trim().orEmpty(), addresses.distinct(), code)
        }

        fun isCode(s: String) = Regex("""^\d{6}$""").matches(s)

        /** "192.168.1.20:30080" or "http://nas:30080/" -> "http://192.168.1.20:30080"; null if it isn't a web address. */
        /** "http://host:port", or null when it isn't an address (a link to a page, words…). Without a scheme or port the budget's usual :30080 is added. */
        fun normalize(address: String): String? {
            var s = address.trim()
            if (s.isEmpty() || s.any { it.isWhitespace() }) return null
            val hadScheme = s.contains("://")
            if (!hadScheme) s = "http://$s"
            while (s.endsWith("/")) s = s.dropLast(1)
            val scheme = s.substringBefore("://").lowercase()
            if (scheme != "http" && scheme != "https") return null
            val hostPort = s.substringAfter("://")
            val m = Regex("""^(\[[0-9a-fA-F:]+]|[A-Za-z0-9.-]+)(:\d{1,5})?$""").matchEntire(hostPort) ?: return null
            if (m.groupValues[2].isEmpty() && !hadScheme) return "$s:30080"
            return s
        }

        private fun JsonObject.string(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
    }
}
