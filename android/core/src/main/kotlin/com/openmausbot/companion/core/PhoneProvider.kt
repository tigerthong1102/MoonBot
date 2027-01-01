package com.openmausbot.companion.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody

class PhoneTranscript private constructor(
    val visible: List<String>, val boundaries: Set<Int>, private val start: Int,
    val pendingNewThread: Boolean = false,
) {
    constructor() : this(emptyList(), emptySet(), 0)
    val nextCount get() = if (pendingNewThread) 1 else visible.size - start + 1
    val historyBytes get() = if (pendingNewThread) 0 else visible.subList(start, visible.size).sumOf { it.toByteArray().size }

    fun begin(newThread: Boolean): PhoneTranscript =
        if (newThread && visible.isNotEmpty()) PhoneTranscript(visible, boundaries, start, true) else this

    fun canIncludeHistory(text: String) =
        !pendingNewThread && nextCount <= 101 && historyBytes + text.toByteArray().size <= 128_000

    fun request(text: String, newThread: Boolean) =
        if (newThread || pendingNewThread) listOf(text) else visible.drop(start) + text

    fun accept(text: String, reply: String, newThread: Boolean): PhoneTranscript {
        val split = (newThread || pendingNewThread) && visible.isNotEmpty()
        return PhoneTranscript(visible + listOf(text, reply),
            if (split) boundaries + visible.size else boundaries, if (split) visible.size else start)
    }
}

class PhoneModelVerification {
    private data class Result(val api: PhoneProvider, val checked: Long, val listing: PhoneProvider.Listing)
    @Volatile var revision = Any()
        private set
    private var cached: Result? = null

    fun invalidate() {
        revision = Any()
        cached = null
    }

    suspend fun resolve(api: PhoneProvider, force: Boolean, now: () -> Long, current: () -> Boolean,
                        load: suspend () -> PhoneProvider.Listing): PhoneProvider.Listing? {
        if (!current()) return null
        val ticket = revision
        val previous = cached
        if (!force && previous?.api == api && !PhoneProvider.needsRefresh(previous.checked, now())) return previous.listing
        cached = null
        val listing = load()
        currentCoroutineContext().ensureActive()
        if (ticket !== revision || !current()) return null
        if (listing.recommended != null && listing.recommended in listing.ids) cached = Result(api, now(), listing)
        return listing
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
                .readTimeout(90, TimeUnit.SECONDS).callTimeout(90, TimeUnit.SECONDS).build()
        }
        private val unavailable = setOf("inactive", "retired", "disabled", "discontinued", "removed", "unavailable",
            "archived", "decommissioned", "unauthorized", "forbidden", "access_denied", "not_authorized")
        private val syntax = Regex("[a-zA-Z0-9][a-zA-Z0-9._:-]*(/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*")
        private val excluded = Regex("""(?:^|[.:/_-])(?:audio|speech|images?|dall-e|realtime|embed[a-z]*|moderation|whisper|transcrib[a-z]*|transcription|tts|sora|video|batch|rerank[a-z]*|live|codex|deep-research|computer-use|search-api|guard|instruct-search|asr|ocr|voice)(?:[.:/_-]|$)""")
        private val unsupportedOpenAI = Regex("""(?:-pro\b|-(?:turbo-instruct|search-preview|preview-search)(?:-|$))""")
    }

    fun supportsChat(model: String): Boolean {
        val name = model.trim().lowercase()
        val id = if (this == OPENAI && name.startsWith("ft:")) name.removePrefix("ft:").substringBefore(':') else name
        if (id.isEmpty() || excluded.containsMatchIn(id)) return false
        return when (this) {
            OPENAI -> !unsupportedOpenAI.containsMatchIn(id)
            GEMINI -> listOf("imagen-", "veo-", "lyria-", "gemini-omni-").none(id::startsWith) &&
                id != "aqa" && id != "gemini-2.5-flash"
            OPENROUTER -> !id.startsWith("google/gemini-omni-")
            GROK -> !id.startsWith("grok-imagine")
            DEEPSEEK -> id != "deepseek-v4-flash" && id != "deepseek-v4-flash-vision-exp"
            GROQ -> !id.startsWith("canopylabs/orpheus")
            KIMI -> id != "kimi-k2.5"
            MINIMAX -> !id.startsWith("music-") && !id.startsWith("hailuo-")
            QWEN -> !id.startsWith("wan2.") && !id.startsWith("wanx-")
            GLM -> listOf("cogview", "cogvideo", "vidu").none(id::startsWith)
            CLAUDE, MISTRAL -> true
        }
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
        require(supportsChat(model) && accepts(key, model) && messages.isNotEmpty() && messages.size % 2 == 1)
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
        val bytes = content.toString().toByteArray()
        val once = object : RequestBody() {
            override fun contentType() = "application/json; charset=utf-8".toMediaType()
            override fun contentLength() = bytes.size.toLong()
            override fun isOneShot() = true
            override fun writeTo(sink: okio.BufferedSink) { sink.write(bytes) }
        }
        return request(key, if (this == CLAUDE) "messages" else "chat/completions").post(once).build()
    }

    class Rejected : Exception()
    class RefreshModels : Exception()
    internal fun checkResponse(method: String, code: Int) {
        if (method == "POST" && code in setOf(400, 403, 404, 410, 422)) throw RefreshModels()
        if (code == 401 || code == 403) throw Rejected()
    }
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
                        checkResponse(request.method, it.code)
                        check(it.code == 200 && it.request.url == request.url)
                        val source = requireNotNull(it.body).source()
                        check(!source.request(max + 1))
                        source.readUtf8()
                    }
                })
            }
        })
    }

    data class Listing(val ids: List<String>, val recommended: String?) {
        fun selection(current: String, explicit: Boolean, saved: Boolean): String =
            if (explicit || saved) current else recommended ?: current

        fun modelForSave(selected: String, automatic: Boolean): String? =
            (if (automatic) recommended else selected)?.takeIf { it in ids }
    }

    suspend fun models(key: String): List<String> = listing(key, emptyList()).ids

    suspend fun listing(key: String, bundled: List<String>): Listing = withContext(Dispatchers.IO) {
        withTimeout(30_000) { collectListing(key, bundled) { ensureActive(); fetch(it, 6_000_000) } }
    }

    internal suspend fun collectModels(key: String, get: suspend (Request) -> String): List<String> =
        collectListing(key, emptyList(), get).ids

    internal suspend fun collectListing(key: String, bundled: List<String>, get: suspend (Request) -> String): Listing {
        val path = when (this) { GROK -> "language-models"; OPENROUTER -> "models/user"; else -> "models" }
        val initial = request(key, path).build()
        val seen = mutableSetOf<String>()
        val models = mutableSetOf<String>()
        val owners = mutableMapOf<String, String>()
        val created = mutableMapOf<String, Long>()
        val ambiguous = mutableSetOf<String>()
        val blocked = mutableSetOf<String>()
        var url = initial.url
        var size = 0
        while (true) {
            val data = get(initial.newBuilder().url(url).build())
            size += data.toByteArray().size
            require(size <= 12_000_000)
            val payload = Json.parseToJsonElement(data)
            val page = if (this == MISTRAL && payload is JsonArray) buildJsonObject { put("data", payload) }
                else payload.jsonObject
            val rows = (page["data"] ?: page.getValue("models")).jsonArray
            var hasValidID = false
            for (entry in rows) {
                val row = entry.jsonObject
                val raw = (row["id"] ?: if (this == GEMINI) row["name"] else null)?.jsonPrimitive
                require(raw != null && raw.isString && raw.content.isNotBlank())
                val source = if (this == GEMINI) raw.content.removePrefix("models/") else raw.content
                if (!accepts(key, source)) continue
                hasValidID = true
                val available = chats(row) && supportsChat(source)
                if (!available) blocked += source
                if (available) (row["created"].timestamp() ?: row["created_at"].timestamp())?.let { at ->
                    created[source] = maxOf(created[source] ?: 0L, at)
                }
                val aliases = if (this == GROK || this == MISTRAL) row.array("aliases")?.map { it.jsonPrimitive.content }.orEmpty() else emptyList()
                for (id in listOf(source) + aliases) {
                    if (!accepts(key, id)) continue
                    val prior = owners.put(id, source)
                    if (prior != null && prior != source) ambiguous.add(id)
                    if (available && supportsChat(id)) models.add(id)
                }
            }
            require(hasValidID || rows.isEmpty())
            val more = page.flag("has_more") == true
            val cursor = if (more) requireNotNull(page.string("last_id")).also { last ->
                require(rows.any { it.jsonObject["id"]?.jsonPrimitive?.content == last })
            } else page.string("nextPageToken")?.takeIf { it.isNotEmpty() } ?: break
            require(cursor.length in 1..512 && !cursor.contains(key) && seen.size < 64 && seen.add(cursor))
            val param = if (!more) "pageToken" else if (this == CLAUDE) "after_id" else "after"
            url = initial.url.newBuilder().addQueryParameter(param, cursor).build()
        }
        val available = models.filterNot { it in ambiguous || owners.getValue(it) in blocked }.toSet()
        fun date(id: String) = created[owners.getValue(id)] ?: 0L
        val latest = available.maxOfOrNull(::date)
        val preferred = bundled.firstOrNull { it in available && date(it) == latest }
            ?: available.firstOrNull { owners[it] == it && date(it) == latest }
            ?: available.firstOrNull { date(it) == latest }
        return Listing(available.sorted(), preferred)
    }

    private fun JsonElement?.timestamp(): Long? {
        val value = (this as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.length in 1..64 } ?: return null
        val number = value.toDoubleOrNull()
        if (number != null) {
            val millis = if (number >= 100_000_000_000.0) number else number * 1_000
            return millis.takeIf { it in 1.0..253_402_300_799_999.0 }?.toLong()
        }
        return runCatching {
            val instant = if (value.length == 10) LocalDate.parse(value).atStartOfDay().toInstant(ZoneOffset.UTC)
                else Instant.parse(value)
            instant.toEpochMilli().takeIf { it > 0 }
        }.getOrNull()
    }

    private fun JsonObject.flag(field: String): Boolean? {
        val value = this[field]?.takeUnless { it is JsonNull } ?: return null
        require(value is JsonPrimitive && !value.isString)
        return requireNotNull(value.booleanOrNull)
    }

    private fun JsonObject.string(field: String): String? {
        val value = this[field]?.takeUnless { it is JsonNull } ?: return null
        require(value is JsonPrimitive && value.isString)
        return value.content
    }

    private fun JsonObject.array(field: String): JsonArray? {
        val value = this[field]?.takeUnless { it is JsonNull } ?: return null
        require(value is JsonArray && value.all { it is JsonPrimitive && it.isString })
        return value
    }

    private fun chats(row: JsonObject): Boolean {
        if (row.flag("active") == false || row.flag("archived") == true ||
            row.string("status")?.trim()?.lowercase() in unavailable ||
            row["capabilities"]?.takeUnless { it is JsonNull }?.jsonObject?.flag("completion_chat") == false) return false
        val arch = row["architecture"]?.takeUnless { it is JsonNull }?.jsonObject
        fun supportsText(field: String, grokMode: String): Boolean =
            (arch?.array(field) ?: row.array(field))?.any {
                val kind = it.jsonPrimitive.content.lowercase()
                kind == "text" || this == GROK && kind == grokMode
            } != false
        val route = if (this == CLAUDE) "messages" else "chat/completions"
        return supportsText("input_modalities", "prompt_modality_text") &&
            supportsText("output_modalities", "sampler_modality_text") &&
            row.array("supportedGenerationMethods")?.any { it.jsonPrimitive.content == "generateContent" } != false &&
            row.array("supported_endpoints")?.any {
                val path = it.jsonPrimitive.content.lowercase().replace('.', '/')
                path == route || path.endsWith("/$route")
            } != false
    }

    suspend fun complete(key: String, model: String, turns: List<String>, approved: () -> Boolean, canDispatch: () -> Boolean = { true }): Reply =
        withContext(Dispatchers.IO) {
            val body = chatRequest(key, model, turns)
            ensureActive()
            check(canDispatch() && approved())
            val reply = decodeAnswer(fetch(body,512000), key)
            check(approved())
            reply
        }

    private fun textBlocks(content: JsonArray): String =
        content.mapNotNull { block ->
            val part = block.jsonObject
            if (part.string("type") == "text") part.string("text") else null
        }.joinToString("\n")

    internal fun decodeAnswer(data: String, key: String): Reply {
        val reply = Json.parseToJsonElement(data).jsonObject
        check("error" !in reply)
        val partial: Boolean
        val text = if (this == CLAUDE) {
            val stop = reply["stop_reason"]?.jsonPrimitive?.content
            check(stop == "end_turn" || stop == "max_tokens")
            partial = stop == "max_tokens"
            textBlocks(reply.getValue("content").jsonArray)
        } else {
            val choice = reply.getValue("choices").jsonArray.first().jsonObject
            val stop = choice["finish_reason"]?.jsonPrimitive?.content
            check(stop == "stop" || stop == "length")
            partial = stop == "length"
            val message = choice.getValue("message").jsonObject
            val content = message.getValue("content")
            if (this == MISTRAL && content is JsonArray) textBlocks(content) else message.string("content").orEmpty()
        }
        check(text.isNotBlank() && !text.contains(key))
        return Reply(text,partial)
    }
}
