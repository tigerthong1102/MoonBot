package com.openmausbot.companion.core

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

class PhoneTranscript private constructor(
    val visible: List<String>, val boundaries: Set<Int>, private val start: Int,
) {
    constructor() : this(emptyList(), emptySet(), 0)
    val nextCount get() = visible.size - start + 1

    fun request(text: String, newThread: Boolean) =
        if (newThread) listOf(text) else visible.drop(start) + text

    fun accept(text: String, reply: String, newThread: Boolean): PhoneTranscript {
        val split = newThread && visible.isNotEmpty()
        return PhoneTranscript(visible + listOf(text, reply),
            if (split) boundaries + visible.size else boundaries, if (split) visible.size else start)
    }
}

enum class PhoneProvider(val title: String, val catalog: String, private val base: String, vararg val prefixes: String) {
    OPENAI("OpenAI","openai","https://api.openai.com/v1/", "sk-proj-", "sk-svcacct-"),
    CLAUDE("Claude","anthropic","https://api.anthropic.com/v1/", "sk-ant-"),
    GEMINI("Gemini","gemini","https://generativelanguage.googleapis.com/v1beta/openai/", "AIza"),
    OPENROUTER("OpenRouter","openrouter","https://openrouter.ai/api/v1/", "sk-or-"),
    GROK("Grok","grok","https://api.x.ai/v1/", "xai-"),
    DEEPSEEK("DeepSeek","deepseek","https://api.deepseek.com/"),
    GROQ("Groq","groq","https://api.groq.com/openai/v1/","gsk_"),
    MISTRAL("Mistral","mistral","https://api.mistral.ai/v1/"),
    MINIMAX("MiniMax","minimax","https://api.minimax.io/v1/","sk-api-"),
    KIMI("Kimi","kimi","https://api.moonshot.ai/v1/"),
    QWEN("Qwen","qwen","https://dashscope-intl.aliyuncs.com/compatible-mode/v1/"),
    GLM("Z.ai","glm","https://api.z.ai/api/paas/v4/");

    val host: String get() = base.toHttpUrl().host

    companion object {
        fun needsRefresh(last: Long?, now: Long) = last == null || now < last || now - last >= 900_000L

        fun detect(key: String): PhoneProvider? = entries.singleOrNull { source ->
            source.prefixes.any { key.trim().startsWith(it) }
        }
        private val transport by lazy {
            OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
                .callTimeout(90, TimeUnit.SECONDS).build()
        }
        private val unavailable = setOf("inactive", "retired", "disabled", "discontinued", "removed", "unavailable")
        private val syntax = Regex("[a-zA-Z0-9][a-zA-Z0-9._:-]*(/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*")
        private val excluded = Regex("(?:^|[.:/_-])(?:audio|speech|image|images|realtime|embed[a-z]*|moderation|whisper|transcribe|tts|sora|video|batch|rerank|live|codex|deep-research|computer-use|search-api|guard|instruct-search)(?:[.:/_-]|$)", RegexOption.IGNORE_CASE)
    }

    fun accepts(key: String, model: String): Boolean =
        key.length in 8..2048 && key.all { it.code in 33..126 } && (detect(key) ?: this) == this &&
            model.length in 1..160 && syntax.matches(model) && !model.contains(key) &&
            model.split("/").none { it.startsWith("sk-") || it.startsWith("AIza") } &&
            ('/' !in model || this == OPENROUTER || this == GROQ) && (this != GEMINI || ':' !in model)

    private fun request(key: String, path: String): Request.Builder {
        require(accepts(key, "m"))
        val builder = Request.Builder().url(base + path).header("Cache-Control", "no-store")
        return if (this == CLAUDE) builder.header("x-api-key", key).header("anthropic-version","2023-06-01")
        else builder.header("Authorization","Bearer $key")
    }

    internal fun chatRequest(key: String, model: String, messages: List<String>): Request {
        if (messages.size > 101) throw TooLong()
        require(accepts(key, model) && messages.isNotEmpty() && messages.size % 2 == 1)
        if (messages.sumOf { it.toByteArray().size } > 128000) throw TooLong()
        require(messages.none { it.contains(key) })
        val content = buildJsonObject {
            put("model", model)
            putJsonArray("messages") {
                messages.forEachIndexed { index, text -> addJsonObject {
                    put("role", if (index % 2 == 0) "user" else "assistant")
                    put("content", text)
                } }
            }
            put(if (this@PhoneProvider == OPENAI) "max_completion_tokens" else "max_tokens", 4096)
            if (this@PhoneProvider == OPENAI) put("store", false)
        }
        return request(key, if (this == CLAUDE) "messages" else "chat/completions")
            .post(content.toString().toRequestBody("application/json".toMediaType())).build()
    }

    class Rejected : Exception()
    class TooLong : Exception()
    class Reply(val text: String, val partial: Boolean)
    private suspend fun fetch(request: Request, max: Long): String = suspendCancellableCoroutine { continuation ->
        val call = transport.newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : okhttp3.Callback {
            override fun onFailure(call: okhttp3.Call, e: java.io.IOException) {
                continuation.resumeWith(Result.failure(e))
            }
            override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) {
                continuation.resumeWith(runCatching {
                    response.use {
                        if (it.code == 401 || it.code == 403) throw Rejected()
                        check(it.code == 200 && it.request.url == request.url)
                        val source = requireNotNull(it.body).source()
                        check(!source.request(max + 1))
                        source.readUtf8()
                    }
                })
            }
        })
    }

    suspend fun models(key: String): List<String> = withContext(Dispatchers.IO) {
        withTimeout(30_000) { collectModels(key) { ensureActive(); fetch(it, 6_000_000) } }
    }

    internal suspend fun collectModels(key: String, get: suspend (Request) -> String): List<String> {
        val path = when (this) { GROK -> "language-models"; OPENROUTER -> "models/user"; else -> "models" }
        val initial = request(key, path).build()
        val seen = mutableSetOf<String>()
        val models = mutableSetOf<String>()
        var url = initial.url
        var size = 0
        while (true) {
            val data = get(initial.newBuilder().url(url).build())
            size += data.toByteArray().size
            require(size <= 12_000_000)
            val page = Json.parseToJsonElement(data).jsonObject
            val rows = (page["data"] ?: page.getValue("models")).jsonArray
            for (entry in rows) {
                val row = entry.jsonObject
                if (row["active"]?.jsonPrimitive?.booleanOrNull == false ||
                    row["status"]?.jsonPrimitive?.contentOrNull?.lowercase() in unavailable) continue
                val arch = row["architecture"] as? JsonObject ?: row
                fun supports(obj: JsonObject, field: String, value: String) =
                    (obj[field] as? JsonArray)?.any { it.jsonPrimitive.content == value } != false
                if (!supports(arch,"input_modalities","text") || !supports(arch,"output_modalities","text") ||
                    !supports(row,"supportedGenerationMethods","generateContent") ||
                    (row["capabilities"] as? JsonObject)?.get("completion_chat")?.jsonPrimitive?.booleanOrNull == false) continue
                val name = (row["id"] ?: row["name"])?.jsonPrimitive?.contentOrNull ?: continue
                val aliases = if (this == GROK) (row["aliases"] as? JsonArray)?.map { it.jsonPrimitive.content }.orEmpty() else emptyList()
                for (raw in listOf(name) + aliases) {
                    val id = if (this == GEMINI) raw.removePrefix("models/") else raw
                    if (accepts(key, id) && !excluded.containsMatchIn(id)) models.add(id)
                }
            }
            val more = page["has_more"]?.jsonPrimitive?.booleanOrNull == true
            val cursor = if (more) page.getValue("last_id").jsonPrimitive.content.also { last ->
                require(rows.any { it.jsonObject["id"]?.jsonPrimitive?.content == last })
            } else page["nextPageToken"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotEmpty() } ?: break
            require(cursor.length in 1..512 && !cursor.contains(key) && seen.size < 64 && seen.add(cursor))
            val param = if (!more) "pageToken" else if (this == CLAUDE) "after_id" else "after"
            url = initial.url.newBuilder().addQueryParameter(param, cursor).build()
        }
        return models.sorted()
    }

    suspend fun complete(key: String, model: String, turns: List<String>, approved: () -> Boolean): Reply =
        withContext(Dispatchers.IO) {
            val body = chatRequest(key, model, turns)
            ensureActive()
            check(approved())
            val reply = decodeAnswer(fetch(body,512000), key)
            check(approved())
            reply
        }

    internal fun decodeAnswer(data: String, key: String): Reply {
            val reply = Json.parseToJsonElement(data).jsonObject
            val partial: Boolean
            val text = if (this == CLAUDE) {
                val stop = reply["stop_reason"]?.jsonPrimitive?.content
                check(stop == "end_turn" || stop == "max_tokens")
                partial = stop == "max_tokens"
                reply.getValue("content").jsonArray.filter { it.jsonObject["type"]?.jsonPrimitive?.content == "text" }
                    .joinToString("\n") { it.jsonObject.getValue("text").jsonPrimitive.content }
            } else {
                val choice = reply.getValue("choices").jsonArray.first().jsonObject
                val stop = choice["finish_reason"]?.jsonPrimitive?.content
                check(stop == "stop" || stop == "length")
                partial = stop == "length"
                choice.getValue("message").jsonObject.getValue("content").jsonPrimitive.contentOrNull.orEmpty()
            }
            check(text.isNotBlank() && !text.contains(key))
            return Reply(text,partial)
        }
}
