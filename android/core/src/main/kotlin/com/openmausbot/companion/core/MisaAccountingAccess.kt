package com.openmausbot.companion.core

import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink

/** One user-initiated MISA ACT Open API check. No account token, storage or credentials are shared with an agent. */
object MisaAccountingAccess {
    private const val ENDPOINT = "https://actapp.misa.vn/api/oauth/actopen/connect"
    private const val MAX_RESPONSE = 65_536
    private const val TICKS_PER_SECOND = 10_000_000L
    private const val EPOCH_SECONDS = 62_135_596_800L

    private val transport by lazy {
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .authenticator(Authenticator.NONE)
            .proxyAuthenticator(Authenticator.NONE)
            .cookieJar(CookieJar.NO_COOKIES)
            .cache(null)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .callTimeout(20, TimeUnit.SECONDS)
            .build()
    }

    private fun valid(value: String, maximum: Int): Boolean =
        value.length in 1..maximum && value.all { it.code in 33..126 }

    fun validInput(appId: String, company: String, code: String): Boolean =
        valid(appId, 128) && valid(company, 256) && valid(code, 8192)

    private class OneShotBody(data: ByteArray) : RequestBody() {
        private val bytes = AtomicReference<ByteArray?>(data)
        private val length = data.size.toLong()
        override fun contentType() = "application/json".toMediaType()
        override fun contentLength() = length
        override fun isOneShot() = true

        override fun writeTo(sink: BufferedSink) {
            val data = bytes.getAndSet(null) ?: throw IOException("Request already consumed")
            try { sink.write(data) } finally { data.fill(0) }
        }

        fun discard() { bytes.getAndSet(null)?.fill(0) }
    }

    internal fun request(appId: String, company: String, code: String): Request {
        require(validInput(appId, company, code))
        val data = buildJsonObject {
            put("app_id", appId)
            put("org_company_code", company)
            put("access_code", code)
        }.toString().encodeToByteArray()
        return Request.Builder().url(ENDPOINT).post(OneShotBody(data))
            .header("Content-Type", "application/json")
            .header("Cache-Control", "no-store")
            .build()
    }

    private fun JsonObject.string(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    internal fun accepted(payload: ByteArray, status: Int, now: Instant = Instant.now()): Boolean {
        if (status != 200 || payload.size !in 1..MAX_RESPONSE) return false
        return try {
            val result = Json.parseToJsonElement(payload.decodeToString(throwOnInvalidSequence = true)) as? JsonObject
                ?: return false
            val success = result["Success"] as? JsonPrimitive ?: return false
            if (success.isString || success.content != "true") return false
            val data = result.string("Data") ?: return false
            val token = Json.parseToJsonElement(data) as? JsonObject ?: return false
            if (!valid(token.string("access_token") ?: return false, 16384)) return false
            val expiry = token["expired_time_ticks"] as? JsonPrimitive ?: return false
            if (expiry.isString || expiry.content.startsWith("0") || expiry.content.any { it !in '0'..'9' }) return false
            val ticks = expiry.content.toLongOrNull() ?: return false
            Instant.ofEpochSecond(ticks / TICKS_PER_SECOND - EPOCH_SECONDS, ticks % TICKS_PER_SECOND * 100L) > now
        } catch (_: Exception) {
            false
        }
    }

    internal fun read(response: Response, now: Instant? = null): Boolean {
        if (response.request.url.toString() != ENDPOINT || response.request.method != "POST" ||
            response.code != 200 || response.priorResponse != null) return false
        val body = response.body ?: return false
        if (body.contentLength() > MAX_RESPONSE) return false
        val source = body.source()
        if (source.request(MAX_RESPONSE.toLong() + 1)) return false
        val payload = source.readByteArray()
        return try { accepted(payload, response.code, now ?: Instant.now()) } finally { payload.fill(0) }
    }

    suspend fun verify(appId: String, company: String, code: String, stillCurrent: () -> Boolean): Boolean {
        currentCoroutineContext().ensureActive()
        if (!validInput(appId, company, code) || !stillCurrent()) return false
        val request = request(appId, company, code)
        try {
            val result = suspendCancellableCoroutine<Boolean> { continuation ->
                val call = transport.newCall(request)
                continuation.invokeOnCancellation { call.cancel() }
                if (!continuation.isActive || !stillCurrent()) {
                    continuation.resume(false)
                    return@suspendCancellableCoroutine
                }
                call.enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (continuation.isActive) continuation.resume(false)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        val verified = try {
                            response.use { continuation.isActive && read(it) }
                        } catch (_: Exception) {
                            false
                        }
                        if (continuation.isActive) continuation.resume(verified)
                    }
                })
            }
            return result && stillCurrent()
        } finally {
            (request.body as OneShotBody).discard()
        }
    }
}
