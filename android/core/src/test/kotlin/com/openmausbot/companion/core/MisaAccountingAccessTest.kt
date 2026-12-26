package com.openmausbot.companion.core

import java.io.IOException
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource

/** Synthetic bytes only. No transport, credentials, or real provider access. */
class MisaAccountingAccessTest {
    private val now = Instant.ofEpochSecond(1_700_000_000L)
    private val nowTicks = 638_355_968_000_000_000L

    private fun envelope(
        token: String = "opaque-test-token",
        ticks: Long = nowTicks + 1,
        nested: String? = null,
        success: Boolean = true,
    ): ByteArray {
        val data = nested ?: buildJsonObject {
            put("access_token", token)
            put("expired_time_ticks", ticks)
        }.toString()
        return buildJsonObject {
            put("Success", success)
            put("Data", data)
        }.toString().encodeToByteArray()
    }

    @Test
    fun postContainsExactlyTheThreeSuppliedFieldsAndCannotBeReplayed() {
        val request = MisaAccountingAccess.request("app-id", "tenant", "fake\"\\code")
        assertEquals("https://actapp.misa.vn/api/oauth/actopen/connect", request.url.toString())
        assertEquals("POST", request.method)
        assertEquals("application/json", request.header("Content-Type"))
        assertEquals("no-store", request.header("Cache-Control"))
        assertNull(request.header("Authorization"))
        assertNull(request.header("Cookie"))
        val body = requireNotNull(request.body)
        assertTrue(body.isOneShot())
        val sink = Buffer()
        body.writeTo(sink)
        assertEquals(body.contentLength(), sink.size)
        val expected = buildJsonObject {
            put("app_id", "app-id")
            put("org_company_code", "tenant")
            put("access_code", "fake\"\\code")
        }
        assertEquals(expected, Json.parseToJsonElement(sink.readUtf8()))
        assertFailsWith<IOException> { body.writeTo(sink) }
    }

    @Test
    fun invalidCodesNeverBuildARequest() {
        assertTrue(MisaAccountingAccess.validInput("!".repeat(128), "~".repeat(256), "x".repeat(8192)))
        for (bad in listOf("", " ", "bad code", "a\t", "\u007F", "Hà")) {
            assertFailsWith<IllegalArgumentException> { MisaAccountingAccess.request(bad, "qa", "x") }
            assertFailsWith<IllegalArgumentException> { MisaAccountingAccess.request("qa", bad, "x") }
            assertFailsWith<IllegalArgumentException> { MisaAccountingAccess.request("qa", "x", bad) }
        }
        assertFalse(MisaAccountingAccess.validInput("a".repeat(129), "x", "x"))
        assertFalse(MisaAccountingAccess.validInput("x", "b".repeat(257), "x"))
        assertFalse(MisaAccountingAccess.validInput("x", "x", "c".repeat(8193)))
    }

    @Test
    fun requiresAnUnexpiredTokenInHundredNanosecondTicks() {
        assertTrue(MisaAccountingAccess.accepted(envelope(), 200, now))
        assertFalse(MisaAccountingAccess.accepted(envelope(), 200, now.plusNanos(100)))
        assertFalse(MisaAccountingAccess.accepted(envelope(ticks = nowTicks), 200, now))
        assertFalse(MisaAccountingAccess.accepted(envelope(ticks = nowTicks - 1), 200, now))
        assertFalse(MisaAccountingAccess.accepted(envelope(ticks = now.toEpochMilli()), 200, now))
        assertTrue(MisaAccountingAccess.accepted(envelope(token = "~".repeat(16384)), 200, now))
        for (bad in listOf("", "a b", "\u0000", "á", "x".repeat(16385))) {
            assertFalse(MisaAccountingAccess.accepted(envelope(token = bad), 200, now))
        }
    }

    @Test
    fun rejectsUnsuccessfulOrMistypedEnvelopeAndMalformedToken() {
        for (status in listOf(201, 204, 301, 401, 500)) {
            assertFalse(MisaAccountingAccess.accepted(envelope(), status, now))
        }
        val valid = envelope().decodeToString()
        val invalid = listOf(
            envelope(success = false),
            valid.replace("true", "\"true\"").encodeToByteArray(),
            "{\"Success\":true,\"Data\":{}}".encodeToByteArray(),
            valid.replace("opaque-test-token", "\uFFFD").encodeToByteArray(),
            byteArrayOf(0xFF.toByte()),
            envelope(nested = "null"),
            envelope(nested = "{"),
            envelope(nested = "{\"access_token\":true,\"expired_time_ticks\":638355968000000001}"),
            envelope(nested = "{\"access_token\":\"ok\",\"expired_time_ticks\":\"638355968000000001\"}"),
            envelope(nested = "{\"access_token\":\"ok\",\"expired_time_ticks\":9223372036854775808}"),
            envelope(nested = "{\"access_token\":\"ok\",\"expired_time_ticks\":638355968000000001.5}"),
        )
        for (payload in invalid) assertFalse(MisaAccountingAccess.accepted(payload, 200, now))
    }

    @Test
    fun boundsDecodedBytesWithAndWithoutADeclaredLengthAndRejectsAlternateDestinations() {
        val request = MisaAccountingAccess.request("qa", "tenant", "synthetic")
        val full = envelope().decodeToString().padEnd(65_536).encodeToByteArray()
        val overflow = full + 32.toByte()
        fun checkBody(body: ResponseBody, alternate: Boolean = false) = Response.Builder()
            .request(if (alternate) request.newBuilder().url("https://example.invalid/").build() else request)
            .protocol(Protocol.HTTP_1_1).code(200).message("QA").body(body).build()
            .use { MisaAccountingAccess.read(it, now) }
        fun unknownLength(bytes: ByteArray) = object : ResponseBody() {
            private val buffer = Buffer().write(bytes)
            override fun contentType(): MediaType? = null
            override fun contentLength() = -1L
            override fun source(): BufferedSource = buffer
        }
        assertTrue(checkBody(full.toResponseBody()))
        assertTrue(checkBody(unknownLength(full)))
        assertFalse(checkBody(overflow.toResponseBody()))
        assertFalse(checkBody(unknownLength(overflow)))
        assertFalse(checkBody(full.toResponseBody(), alternate = true))
    }
}
