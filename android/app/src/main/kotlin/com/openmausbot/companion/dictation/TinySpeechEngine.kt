package com.openmausbot.companion.dictation

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Base64
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.File
import java.io.InputStream
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import org.json.JSONTokener

internal fun microphoneFrame(buffer: ByteArray, count: Int, closing: Boolean): ByteArray? {
    if (count <= 0 && closing) return null
    check(count in 1..buffer.size)
    return if (count == buffer.size) buffer else buffer.copyOf(count)
}

internal inline fun <T> startMicrophone(mic: T, start: (T) -> Boolean, release: (T) -> Unit): T {
    var ready = false
    try {
        ready = start(mic)
        check(ready)
        return mic
    } finally {
        if (!ready) release(mic)
    }
}

internal class TinySpeechEngine(private val context: Context) : StreamingDictation {
    override val isOnDevice = true
    private val scope = CoroutineScope(Dispatchers.Main)
    private val frames = Channel<ByteArray>(64)
    private var page: WebView? = null
    private var recorder: AudioRecord? = null
    @Volatile private var closing = false

    private suspend fun evaluate(script: String): String = suspendCancellableCoroutine { wait ->
        checkNotNull(page).evaluateJavascript(script) { encoded ->
            if (wait.isActive) {
                runCatching { JSONTokener(encoded).nextValue() as String }
                    .fold({ wait.resume(it) }, { wait.resumeWithException(it) })
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private suspend fun prepare(tag: String, onRendererGone: () -> Unit) {
        val view = WebView(context)
        page = view
        view.settings.apply {
            blockNetworkLoads = true
            allowFileAccess = false
            allowContentAccess = false
            javaScriptEnabled = true
        }
        suspendCancellableCoroutine { loaded ->
            view.webViewClient = object : WebViewClient() {
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    if (page === view) {
                        page = null
                        view.destroy()
                        cancel()
                        onRendererGone()
                    }
                    return true
                }

                override fun onPageFinished(view: WebView, url: String) {
                    if (loaded.isActive) loaded.resume(Unit)
                }
            }
            view.loadData("<html></html>", "text/html", "utf-8")
        }
        val assets = context.assets
        val code = assets.open("engine.js").bufferedReader().use { it.readText() }
        val catalog = catalog(context)
        val key = evaluate(code + "\nTinyASR.route(${JSONObject.quote(tag)})")
        val route = catalog.getJSONObject("routes").getJSONObject(key)
        val file = withContext(Dispatchers.IO) { checkedModel(catalog, route.getString("model")) }
        assets.open("tinyasr.wasm").use { transfer(0, it, it.available()) }
        assets.open("vad.bin").use { transfer(1, it, it.available()) }
        file.inputStream().use { transfer(2, it, file.length().toInt()) }
        evaluate("TinyASR.start(${JSONObject.quote(route.getString("language"))});'ok'")
        while (true) {
            when (evaluate("TinyASR.status()")) {
                "ready" -> return
                "loading" -> delay(50)
                else -> error("TinyASR unavailable")
            }
        }
    }

    private suspend fun transfer(index: Int, source: InputStream, size: Int) {
        val buffer = ByteArray(256 * 1024)
        var offset = 0
        while (offset < size) {
            val n = withContext(Dispatchers.IO) { source.read(buffer) }
            check(n > 0)
            val part = Base64.encodeToString(buffer, 0, n, Base64.NO_WRAP)
            evaluate("TinyASR.part($index,$size,$offset,'$part');'ok'")
            offset += n
        }
    }

    private suspend fun checkedModel(catalog: JSONObject, name: String): File {
        val task = currentCoroutineContext()
        val spec = catalog.getJSONObject("models").getJSONObject(name)
        val hash = spec.getString("sha256")
        val length = spec.getLong("bytes")
        val cache = File(context.cacheDir, "tinyasr").apply { mkdirs() }
        val file = File(cache, hash)
        fun verified(target: File): Boolean {
            if (target.length() != length) return false
            val digest = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(65536)
            target.inputStream().use { input ->
                while (true) {
                    task.ensureActive()
                    val n = input.read(buf)
                    if (n < 0) break
                    digest.update(buf, 0, n)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) } == hash
        }
        if (verified(file)) return file
        val revision = catalog.getString("revision")
        val url = URL("https://raw.githubusercontent.com/dkaraush/tinyasr/$revision/models/$name.tzf.gz")
        val request = url.openConnection() as HttpsURLConnection
        val temp = File.createTempFile("pack", ".part", cache)
        try {
            request.instanceFollowRedirects = false
            request.connectTimeout = 10000
            request.readTimeout = 20000
            check(request.responseCode == 200)
            request.inputStream.use { input ->
                temp.outputStream().use { output ->
                    val buf = ByteArray(65536)
                    var remaining = length
                    while (true) {
                        task.ensureActive()
                        val n = input.read(buf)
                        if (n < 0) break
                        remaining -= n
                        check(remaining >= 0)
                        output.write(buf, 0, n)
                    }
                }
            }
            task.ensureActive()
            check(verified(temp))
            task.ensureActive()
            check(temp.renameTo(file) || verified(file))
            return file
        } finally {
            temp.delete()
            request.disconnect()
        }
    }

    @SuppressLint("MissingPermission")
    override fun start(request: RecognitionRequest, listener: SpeechEngine.Listener) {
        scope.launch {
            var started = false
            var releaseOnCompletion = false
            fun failed() = listener.onError(if (started) SpeechEngine.ErrorKind.INTERRUPTED else SpeechEngine.ErrorKind.FAILED)
            try {
                checkNotNull(withTimeoutOrNull(100000) { prepare(request.languageTag, ::failed) })
                if (closing) return@launch
                val mono = AudioFormat.CHANNEL_IN_MONO
                val pcm = AudioFormat.ENCODING_PCM_16BIT
                val size = AudioRecord.getMinBufferSize(16000, mono, pcm)
                check(size > 0)
                val mic = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, mono, pcm, maxOf(size, 16384))
                recorder = startMicrophone(mic, {
                    it.startRecording()
                    it.recordingState == AudioRecord.RECORDSTATE_RECORDING
                }, AudioRecord::release)
                started = true
                listener.onReady()
                val reader = launch(Dispatchers.IO) {
                    try {
                        while (isActive && !closing) {
                            val data = ByteArray(4096)
                            val count = mic.read(data, 0, data.size)
                            val frame = microphoneFrame(data, count, closing) ?: break
                            check(frames.trySend(frame).isSuccess)
                        }
                        frames.close()
                    } catch (e: Exception) { if (closing) frames.close() else frames.close(e) }
                }
                reader.invokeOnCompletion { releaseRecorder() }
                releaseOnCompletion = true
                for (frame in frames) {
                    val audio = Base64.encodeToString(frame, Base64.NO_WRAP)
                    val text = evaluate("TinyASR.audio('$audio')")
                    if (text.isNotBlank()) listener.onPartial(text)
                }
                listener.onFinal(evaluate("TinyASR.finish()"))
            } catch (e: CancellationException) {
                throw e
            } catch (_: SecurityException) {
                listener.onError(SpeechEngine.ErrorKind.PERMISSION)
            } catch (_: Exception) {
                failed()
            } finally {
                if (!releaseOnCompletion) releaseRecorder()
            }
        }
    }

    @Synchronized
    private fun releaseRecorder() {
        val mic = recorder ?: return
        recorder = null
        mic.release()
    }

    @Synchronized
    override fun finish() {
        if (closing) return
        closing = true
        runCatching { recorder?.stop() }
    }

    override fun cancel() {
        finish()
        scope.cancel()
        frames.cancel()
    }

    override fun destroy() {
        cancel()
        val view = page ?: return
        page = null
        android.os.Handler(android.os.Looper.getMainLooper()).post { view.destroy() }
    }

    companion object {
        const val LANGUAGE = "tinyasr.language"

        suspend fun caption(context: Context, pcm: ByteArray, deviceLanguage: String): String? {
            if (pcm.size !in 2..VoiceMessage.MAX_CAPTION || pcm.size % 2 != 0 || !enabled(context)) return null
            val tag = preferences(context).getString(LANGUAGE, null)?.takeIf { it.isNotBlank() }
                ?: deviceLanguage
            if (!tag.matches(Regex("[A-Za-z0-9_-]{1,64}"))) return null
            val engine = TinySpeechEngine(context.applicationContext)
            return try {
                withTimeoutOrNull(120_000) {
                    val job = coroutineContext.job
                    engine.prepare(tag) { job.cancel() }
                    var partial = ""
                    for (start in pcm.indices step 4096) {
                        ensureActive()
                        val part = Base64.encodeToString(pcm, start, minOf(4096, pcm.size - start), Base64.NO_WRAP)
                        val text = engine.evaluate("TinyASR.audio('$part')").trim()
                        if (text.isNotEmpty()) partial = text
                    }
                    engine.evaluate("TinyASR.finish()").trim().ifEmpty { partial }
                }
            } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                null
            } finally {
                engine.destroy()
            }
        }

        private fun catalog(context: Context) = context.assets.open("tinyasr-catalog.json").bufferedReader().use {
            JSONObject(it.readText())
        }

        fun languages(context: Context): Map<String, String> {
            val data = catalog(context)
            val routes = data.getJSONObject("routes")
            val system = data.getJSONObject("system")
            val local = routes.keys().asSequence().sorted().associateWith { routes.getJSONObject(it).getString("label") }
            return local + system.keys().asSequence().sorted().associateWith { system.getString(it) + " · Android" }
        }

        fun preferences(context: Context) = context.getSharedPreferences("dictation", Context.MODE_PRIVATE)
        fun enabled(context: Context) = preferences(context).getBoolean("tinyasr", true)
    }
}
