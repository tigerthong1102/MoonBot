package com.openmausbot.companion.core

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody

// A 503 with Retry-After: 0 can otherwise replay a code or password even with connection retries off.
internal class LoginRequestBody(json: String) : RequestBody() {
    private val bytes = json.encodeToByteArray()
    override fun contentType() = "application/json; charset=utf-8".toMediaType()
    override fun contentLength() = bytes.size.toLong()
    override fun isOneShot() = true
    override fun writeTo(sink: okio.BufferedSink) { sink.write(bytes) }
}

class NativeAccountLogin internal constructor(private val http: OkHttpClient) {
    constructor() : this(isolated)
    companion object {
        fun invitationCode(input: String): String {
            val text = input.trim()
            val prefix = "https://app.startupbot.ai/"
            val code = if (text.startsWith(prefix, ignoreCase = true)) {
                val path = text.drop(prefix.length).lowercase().removeSuffix("/")
                if (path.matches(Regex("invite/[a-f0-9]{24}/[a-z-]{2,10}"))) return path.split("/")[1]
                if (path.length != 10) return text
                path
            } else text
            return if (code.length == 10) code.uppercase() else code.lowercase()
        }

        const val ISSUER = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev"
        const val CHECK = "$ISSUER/account/mobile-check"
        private val isolated = OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .callTimeout(20, TimeUnit.SECONDS).build()
    }

    enum class Reason { CREDENTIALS, CODE, LIMITED, EXPIRED, UNAVAILABLE }
    class Failure(val reason: Reason) : IOException()
    enum class Challenge {
        AUTHENTICATOR, APPROVED, UNCONFIRMED;

        // Poll with the original device secret. Never replay a password or one-use code.
        suspend fun exchange(poll: suspend () -> Boolean): Boolean {
            if (this == AUTHENTICATOR) return false
            currentCoroutineContext().ensureActive()
            if (poll()) return true
            if (this != UNCONFIRMED) throw Failure(Reason.EXPIRED)
            // A pending response can race the issuer's transaction.
            delay(600)
            return poll()
        }
    }

    private class UnknownResult : IOException()
    private fun lostResponse(e: IOException) = e is java.io.InterruptedIOException || e is java.io.EOFException ||
        e.cause is java.io.EOFException || e is java.net.SocketException

    private suspend fun post(
        path: String, body: Map<String, String>, check: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        val payload = CompanionJson.encodeToString(kotlinx.serialization.serializer<Map<String, String>>(), body)
        val builder = Request.Builder().url(ISSUER + path)
            .header("Origin", ISSUER)
            .header("x-inbox-language", if (java.util.Locale.getDefault().language == "vi") "vi" else "en")
            .post(LoginRequestBody(payload))
        if (check != null) {
            require(check.length in 1..2048 && check.all { it.code in 33..126 })
            builder.header("x-startupbot-challenge", check)
        }
        http.newCall(builder.build()).execute().use { response ->
            when (response.code) {
                200 -> {
                    val source = response.body?.source() ?: throw Failure(Reason.UNAVAILABLE)
                    if (source.request(65536)) throw Failure(Reason.UNAVAILABLE)
                    CompanionJson.parseToJsonElement(source.readUtf8()).jsonObject
                }
                408, in 500..599 -> {
                    if (path == "/api/auth/mobile/send-code") throw Failure(Reason.UNAVAILABLE)
                    throw UnknownResult()
                }
                429 -> throw Failure(Reason.LIMITED)
                410 -> throw Failure(Reason.EXPIRED)
                400, 401 -> throw Failure(if ("password" in body && "code" !in body) Reason.CREDENTIALS else Reason.CODE)
                else -> throw Failure(Reason.UNAVAILABLE)
            }
        }
    }

    enum class Delivery { SENT, UNCONFIRMED }

    private fun factorCode(value: String): String {
        if (value.length !in 6..12 || value.codePointCount(0, value.length) != 6) return value
        val digits = StringBuilder(6)
        var offset = 0
        while (offset < value.length) {
            val point = value.codePointAt(offset)
            val digit = Character.digit(point, 10)
            if (digit < 0) return value
            digits.append(digit)
            offset += Character.charCount(point)
        }
        return digits.toString()
    }

    suspend fun send(email: String, device: CompanionClient.MobileDevice, check: String, ref: String = ""): Delivery {
        device.browserURL()
        val result = try {
            val data = mutableMapOf("email" to email, "device" to device.code, "secret" to device.secret)
            if (ref.isNotEmpty()) data["ref"] = ref
            post("/api/auth/mobile/send-code", data, check)
        } catch (e: IOException) {
            if (lostResponse(e)) {
                return Delivery.UNCONFIRMED
            }
            throw e
        }
        if (result["success"]?.jsonPrimitive?.booleanOrNull != true) throw Failure(Reason.UNAVAILABLE)
        return Delivery.SENT
    }

    suspend fun confirm(
        email: String, device: CompanionClient.MobileDevice, otp: String,
        password: String = "", factor: String = "", check: String? = null, ref: String = "",
    ): Challenge {
        device.browserURL()
        val data = mutableMapOf("email" to email, "device" to device.code, "secret" to device.secret)
        if (password.isEmpty()) {
            data["otp"] = otp
            if (ref.isNotEmpty()) data["ref"] = ref
        } else {
            requireNotNull(check)
            data["password"] = password
        }
        if (factor.isNotEmpty()) data["code"] = factorCode(factor)
        val result = try {
            post(if (password.isEmpty()) "/api/auth/mobile/confirm" else "/api/auth/mobile/password", data, check)
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            if (e is UnknownResult || lostResponse(e)) return Challenge.UNCONFIRMED
            throw e
        }
        return when {
            result["challenge"]?.jsonPrimitive?.content == "totp" && "ok" !in result -> Challenge.AUTHENTICATOR
            result["ok"]?.jsonPrimitive?.booleanOrNull == true && "challenge" !in result -> Challenge.APPROVED
            else -> throw Failure(Reason.UNAVAILABLE)
        }
    }
}
