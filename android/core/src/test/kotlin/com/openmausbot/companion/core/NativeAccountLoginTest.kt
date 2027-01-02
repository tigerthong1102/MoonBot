package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer

class NativeAccountLoginTest {
    @Test fun acceptsShortInvitationLinksAndPlainCodes() {
        assertEquals("K7N3Q8TX52", NativeAccountLogin.invitationCode(" https://app.startupbot.ai/K7N3Q8TX52 "))
        assertEquals("K7N3Q8TX52", NativeAccountLogin.invitationCode("HTTPS://APP.STARTUPBOT.AI/K7N3Q8TX52"))
        assertEquals("K7N3Q8TX52", NativeAccountLogin.invitationCode(" k7n3q8tx52 "))
        assertEquals("K7N3Q8TX52", NativeAccountLogin.invitationCode("https://app.startupbot.ai/K7N3Q8TX52/"))
        val legacy = "a1".repeat(12)
        assertEquals(legacy, NativeAccountLogin.invitationCode("https://app.startupbot.ai/invite/$legacy/zh-tw/"))
        assertTrue(NativeAccountLogin.invitationCode("https://app.startupbot.ai/invite/$legacy/en?x") != legacy)
        assertEquals("", NativeAccountLogin.invitationCode(""))
        assertTrue(NativeAccountLogin.invitationCode("https://app.startupbot.ai/").isNotEmpty())
        assertTrue(NativeAccountLogin.invitationCode("https://example.test/K7N3Q8TX52") != "K7N3Q8TX52")
    }

    private val address = "new@example.invalid"
    private val grant = CompanionClient.MobileDevice(NativeAccountLogin.ISSUER, "012345ABCD", "a".repeat(64), false)
    private val paths = mutableListOf<String>()
    private val invitations = mutableListOf<String?>()

    private fun login(reply: String = """{"ok":true}"""): NativeAccountLogin {
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            paths.add(path)
            val payload = okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8()
            invitations.add(Json.parseToJsonElement(payload).jsonObject["ref"]?.jsonPrimitive?.content)
            assertEquals(NativeAccountLogin.ISSUER + path, request.url.toString())
            assertEquals(NativeAccountLogin.ISSUER, request.header("Origin"))
            assertNull(request.header("Cookie"))
            assertNull(request.header("Authorization"))
            val initial = path == "/api/auth/mobile/send-code" || path == "/api/auth/mobile/password"
            assertEquals(if (initial) "test-check" else null, request.header("x-startupbot-challenge"))
            val response = Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
            val body = when (path) {
                "/api/auth/mobile/send-code" -> """{"success":true}"""
                "/api/auth/mobile/confirm", "/api/auth/mobile/password" -> reply
                else -> error("Unexpected request")
            }
            response.body(body.toResponseBody()).build()
        }.build()
        return NativeAccountLogin(http)
    }

    @Test fun invitationFollowsEmailCodeOnly() = runBlocking {
        val ref = "K7N3Q8TX52"
        val api = login()
        api.send(address, grant, "test-check", ref)
        api.confirm(address, grant, "12345678", ref = ref)
        api.confirm(address, grant, "", password = "test-password", check = "test-check", ref = ref)
        api.send(address, grant, "test-check")
        assertEquals(listOf(ref, ref, null, null), invitations)
    }

    @Test fun eitherProofMayRequireAFactor() = runBlocking {
        login().send(address, grant, "test-check")
        for (password in listOf("", "test-password")) {
            val proof = if (password.isEmpty()) null else "test-check"
            val first = login("""{"challenge":"totp"}""").confirm(address, grant, "12345678", password, check = proof)
            assertEquals(NativeAccountLogin.Challenge.AUTHENTICATOR, first)
            val final = login().confirm(address, grant, "12345678", password, factor = "123456", check = proof)
            assertEquals(NativeAccountLogin.Challenge.APPROVED, final)
        }
        assertEquals(5, paths.size)
    }

    @Test fun bothSignInMethodsConvertOnlySixDecimalDigitsAndPreserveRecoveryCodes() = runBlocking {
        val factors = listOf("۰۱۲۳۴۵" to "012345", "０１２３４５" to "012345", "𝟎𝟏𝟐𝟑𝟒𝟓" to "012345",
            "0۱２3۴5" to "012345", "۰۱۲۳۴" to "۰۱۲۳۴", "０１２３４５６" to "０１２３４５６",
            "0A۲B３C" to "0A۲B３C", "AB-۰۱۲۳۴۵" to "AB-۰۱۲۳۴۵", "①23456" to "①23456")
        for (password in listOf("", "０１２３４５")) {
            for ((typed, expected) in factors) {
                val api = NativeAccountLogin(OkHttpClient.Builder().addInterceptor { chain ->
                    val request = chain.request()
                    val body = Buffer().also { requireNotNull(request.body).writeTo(it) }
                    val data = CompanionJson.parseToJsonElement(body.readUtf8()).jsonObject
                    assertEquals(expected, data.getValue("code").jsonPrimitive.content)
                    if (password.isEmpty()) {
                        assertEquals("/api/auth/mobile/confirm", request.url.encodedPath)
                        assertEquals("00123456", data.getValue("otp").jsonPrimitive.content)
                        assertNull(data["password"])
                    } else {
                        assertEquals("/api/auth/mobile/password", request.url.encodedPath)
                        assertEquals(password, data.getValue("password").jsonPrimitive.content)
                        assertNull(data["otp"])
                    }
                    Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                        .body("""{"ok":true}""".toResponseBody()).build()
                }.build())
                val result = api.confirm(address, grant, "00123456", password, typed, if (password.isEmpty()) null else "test-check")
                assertEquals(NativeAccountLogin.Challenge.APPROVED, result)
            }
        }
    }

    @Test fun lostSendResponseKeepsTheGrantAndDoesNotResend() = runBlocking {
        var sends = 0
        val api = NativeAccountLogin(OkHttpClient.Builder().addInterceptor {
            sends++
            throw java.net.SocketTimeoutException()
        }.build())
        assertEquals(NativeAccountLogin.Delivery.UNCONFIRMED, api.send(address, grant, "test-check"))
        assertEquals(1, sends)
        val next = login("""{"challenge":"totp"}""").confirm(address, grant, "12345678")
        assertEquals(NativeAccountLogin.Challenge.AUTHENTICATOR, next)
        assertEquals(listOf("/api/auth/mobile/confirm"), paths)
    }

    @Test fun retryAfterZeroNeverRepeatsACodeRequestOrCredentialSubmission() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            repeat(7) { server.enqueue(MockResponse().setResponseCode(503).addHeader("Retry-After", "0")) }
            val http = OkHttpClient.Builder().retryOnConnectionFailure(false).addInterceptor { chain ->
                val request = chain.request()
                chain.proceed(request.newBuilder().url(server.url(request.url.encodedPath)).build())
            }.build()
            val issuer = NativeAccountLogin(http)
            val gateway = CompanionClient(requireNotNull(Connection.parse("https://mobile.example.invalid")), null, http)
            suspend fun once(path: String, action: suspend () -> Unit) {
                val count = server.requestCount
                action()
                assertEquals(count + 1, server.requestCount)
                assertEquals(path, server.takeRequest().path)
            }
            once("/api/auth/mobile/send-code") {
                val failure = assertFailsWith<NativeAccountLogin.Failure> { issuer.send(address, grant, "test-check") }
                assertEquals(NativeAccountLogin.Reason.UNAVAILABLE, failure.reason)
            }
            once("/api/auth/mobile/confirm") {
                assertEquals(NativeAccountLogin.Challenge.UNCONFIRMED, issuer.confirm(address, grant, "12345678"))
            }
            once("/api/auth/mobile/password") {
                assertEquals(NativeAccountLogin.Challenge.UNCONFIRMED,
                    issuer.confirm(address, grant, "", "test-password", "123456", "test-check"))
            }
            once("/mobile/device/start") { assertFailsWith<MobileAuthError> { gateway.startMobileDevice(address) } }
            once("/mobile/code") { assertFailsWith<MobileAuthError> { gateway.requestMobileCode(address) } }
            once("/mobile/login") { assertFailsWith<MobileAuthError> { gateway.mobileLogin(address, "12345678", false) } }
        } finally {
            server.shutdown()
        }
    }

    @Test fun lostConfirmationPollsWithoutReplayingCredentials() = runBlocking {
        for (password in listOf("", "test-password")) {
            var confirmations = 0
            val api = NativeAccountLogin(OkHttpClient.Builder().addInterceptor { chain ->
                confirmations++
                if (password.isEmpty()) throw java.net.SocketTimeoutException()
                Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                    .code(504).message("Timeout").body("".toResponseBody()).build()
            }.build())
            val result = api.confirm(address, grant, "12345678", password, "test-backup",
                if (password.isEmpty()) null else "test-check")
            assertEquals(NativeAccountLogin.Challenge.UNCONFIRMED, result)
            var polls = 0
            assertTrue(result.exchange { ++polls == 2 })
            assertEquals(2, polls)
            assertEquals(1, confirmations)
        }
    }

    @Test fun pendingGrantAndUnmetFactorNeverGrantAccess() = runBlocking {
        var polls = 0
        assertEquals(false, NativeAccountLogin.Challenge.UNCONFIRMED.exchange { polls++; false })
        assertEquals(2, polls)
        assertEquals(false, NativeAccountLogin.Challenge.AUTHENTICATOR.exchange { error("MFA pending") })
        val api = NativeAccountLogin(OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(401).message("Denied").body("".toResponseBody()).build()
        }.build())
        val failure = assertFailsWith<NativeAccountLogin.Failure> { api.confirm(address, grant, "00000000") }
        assertEquals(NativeAccountLogin.Reason.CODE, failure.reason)
        val factor = assertFailsWith<NativeAccountLogin.Failure> {
            api.confirm(address, grant, "", "test-password", "123456", "test-check")
        }
        assertEquals(NativeAccountLogin.Reason.CODE, factor.reason)
        val password = assertFailsWith<NativeAccountLogin.Failure> {
            api.confirm(address, grant, "", "test-password", check = "test-check")
        }
        assertEquals(NativeAccountLogin.Reason.CREDENTIALS, password.reason)
    }

    @Test fun rejectsMissingProofAndConflictingResults() = runBlocking {
        assertFailsWith<IllegalArgumentException> { login().confirm(address, grant, "", "test-password") }
        assertFailsWith<IllegalArgumentException> { login().send(address, grant, "bad\nvalue") }
        assertTrue(paths.isEmpty())
        assertFailsWith<NativeAccountLogin.Failure> {
            login("""{"ok":true,"challenge":"unknown"}""").confirm(address, grant, "12345678")
        }
        Unit
    }
}
