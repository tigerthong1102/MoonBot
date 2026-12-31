package com.openmausbot.companion.ui

import android.content.Context
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.openmausbot.companion.R
import com.openmausbot.companion.InboxDelivery
import com.openmausbot.companion.dictation.SpeechDictation
import com.openmausbot.companion.dictation.TinySpeechEngine
import com.openmausbot.companion.dictation.VoiceMessage
import java.io.File
import java.net.URI
import java.util.Locale
import java.util.UUID
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal fun personalInboxOrigin(setting: String): Uri? {
    val uri = Uri.parse(setting)
    return uri.takeIf {
        it.scheme == "https" && !it.host.isNullOrBlank() && it.userInfo == null &&
            it.query == null && it.fragment == null && (it.path == "" || it.path == "/" || it.path == null)
    }
}

private fun Uri.matchesInbox(candidate: Uri): Boolean =
    candidate.scheme == scheme && candidate.host == host && candidate.userInfo == null &&
        (if (candidate.port == -1) 443 else candidate.port) == (if (port == -1) 443 else port)

internal fun canRequestInboxMicrophone(origin: Uri, document: String?, requester: Uri,
                                        resources: Array<out String>, visible: Boolean): Boolean =
    visible && origin.scheme == "https" && document != null && origin.matchesInbox(Uri.parse(document)) &&
        origin.matchesInbox(requester) && resources.singleOrNull() == PermissionRequest.RESOURCE_AUDIO_CAPTURE

@Composable
internal fun ResumeInboxTransfers() {
    val origin = personalInboxOrigin(stringResource(R.string.startupbot_inbox_origin)) ?: return
    val context = LocalContext.current
    LaunchedEffect(origin) {
        val pending = withContext(Dispatchers.IO) {
            runCatching {
                CookieManager.getInstance().getCookie(origin.toString())?.split(';')
                    ?.any { it.trim() == "__Host-inbox-pending=1" } == true
            }.getOrDefault(false)
        }
        if (!pending) return@LaunchedEffect
        val done = CompletableDeferred<Unit>()
        val view = runCatching { WebView(context) }.getOrNull() ?: return@LaunchedEffect
        try {
            view.settings.javaScriptEnabled = true
            view.settings.domStorageEnabled = true
            view.settings.allowContentAccess = false
            view.settings.allowFileAccess = false
            view.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.isForMainFrame) done.complete(Unit)
                    return true
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                    if (request.isForMainFrame) done.complete(Unit)
                }
            }
            view.loadUrl(origin.buildUpon().path("/").appendQueryParameter("resumeUploads", "1").build().toString())
            withTimeoutOrNull(600_000L) { done.await() }
        } finally {
            view.stopLoading()
            view.destroy()
        }
    }
}

private data class InboxDownload(val url: String, val name: String, val privateSize: Int = 0)

private fun saveInboxDownload(context: Context, origin: Uri, download: InboxDownload, destination: Uri): Boolean {
    val url = Uri.parse(download.url)
    if (!origin.matchesInbox(url) ||
        !Regex("/api/(rooms/[0-9a-f-]{36}/files/[0-9]+|saved/[0-9]+/download)").matches(url.path.orEmpty())) return false
    val cookie = CookieManager.getInstance().getCookie(download.url) ?: return false
    return runCatching {
        val connection = URI(download.url).toURL().openConnection() as HttpsURLConnection
        val temporary = File.createTempFile("inbox-", ".download", context.cacheDir)
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("Cookie", cookie)
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (connection.responseCode != 200 || connection.contentLengthLong > 100_000_000L) return false
            connection.inputStream.use { input ->
                temporary.outputStream().use { file ->
                    val buffer = ByteArray(64 * 1024)
                    var written = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        written += count
                        if (written > 100_000_000L) return false
                        file.write(buffer, 0, count)
                    }
                    if (written == 0L || (connection.contentLengthLong >= 0 && written != connection.contentLengthLong)) return false
                }
            }
            val output = context.contentResolver.openOutputStream(destination, "wt") ?: return false
            output.use { file -> temporary.inputStream().use { it.copyTo(file) } }
            true
        } finally {
            connection.disconnect()
            temporary.delete()
        }
    }.getOrDefault(false)
}

@Composable
internal fun PersonalInboxButton(modifier: Modifier = Modifier, compact: Boolean = false) {
    val origin = personalInboxOrigin(stringResource(R.string.startupbot_inbox_origin)) ?: return
    var open by rememberSaveable { mutableStateOf(false) }
    val label = stringResource(R.string.ui_messages)
    if (compact) {
        ChromeButton(painterResource(R.drawable.ic_messages_crest), label, { open = true }, modifier)
    } else {
        TextButton(onClick = { open = true }, modifier = modifier.heightIn(min = 48.dp)) {
            Text(label, textAlign = TextAlign.Center)
        }
    }
    if (open) {
        Dialog(onDismissRequest = { open = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Surface(Modifier.fillMaxSize()) {
                PersonalInboxScreen(origin = origin, onBack = { open = false })
            }
        }
    }
}

@Composable
internal fun PersonalInboxScreen(origin: Uri, onBack: () -> Unit) {
    val environment = LocalCompanion.current
    val context = LocalContext.current
    val language = LocalConfiguration.current.locales[0]?.toLanguageTag() ?: Locale.getDefault().toLanguageTag()
    val skin = AppearanceChoice.inboxSkin(appearanceDarkTheme())
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val controller = remember(origin, lifecycle, environment.dictation) {
        InboxWebView(origin, environment.dictation, scope, {
            lifecycle.currentState == androidx.lifecycle.Lifecycle.State.RESUMED
        }, {
            lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)
        }) { callback -> environment.mic.ensure(callback) }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        controller.receiveFiles(uris.takeIf { it.isNotEmpty() }?.toTypedArray())
    }
    var pendingDownload by remember(origin) { mutableStateOf<InboxDownload?>(null) }
    val downloadPicker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val download = pendingDownload
        pendingDownload = null
        if (download != null && uri != null) scope.launch {
            val saved = if (download.privateSize > 0) controller.savePrivate(context, download, uri)
                else withContext(Dispatchers.IO) { saveInboxDownload(context, origin, download, uri) }
            if (!saved) Toast.makeText(context, R.string.ui_try_again, Toast.LENGTH_SHORT).show()
        }
    }
    LaunchedEffect(controller) {
        val engine = environment.dictation
        combine(controller.transcript, engine.isStarting, engine.isListening, engine.error) { _, _, _, _ -> Unit }
            .collect { controller.recognized() }
    }
    DisposableEffect(controller) {
        if (environment.dictation.locksComposer()) environment.dictation.stop()
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            controller.captions.onLifecycle(event)
            if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) controller.background()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            controller.close()
        }
    }
    BackHandler(onBack = onBack)

    Column(Modifier.fillMaxSize().imePadding()) {
        Row {
            HeaderBackButton(onBack)
            Text(stringResource(R.string.ui_messages))
        }
        HorizontalDivider()
        val reading = LocalReading.current
        Box(Modifier.weight(1f)) {
            ReadingPaper(1f)
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = {
                    controller.open(context, language, reading, skin, { picker.launch(arrayOf("*/*")) }) { download ->
                        if (pendingDownload == null) {
                            pendingDownload = download
                            downloadPicker.launch(download.name)
                        }
                    }
                },
                update = { controller.setSkin(skin) },
            )
        }
    }
}

private class InboxWebView(
    private val origin: Uri,
    private val dictation: SpeechDictation,
    scope: CoroutineScope,
    resumed: () -> Boolean,
    private val foreground: () -> Boolean,
    private val askMicrophone: ((Boolean) -> Unit) -> Unit,
) {
    private var page: WebView? = null
    private var channel: WebMessagePort? = null
    private var expected: Pair<String, Int>? = null
    private var nextChunk: CompletableDeferred<String>? = null
    private var permission: PermissionRequest? = null
    private var picker: ValueCallback<Array<Uri>>? = null
    private var token: String? = null
    val transcript = MutableStateFlow("")
    private var lastText = ""
    private var listening = false

    private fun trusted(url: String?): Boolean = url != null && origin.matchesInbox(Uri.parse(url))

    val captions = InboxCaption(
        scope,
        active = {
            val view = page
            resumed() && view != null && view.isShown && view.hasWindowFocus() && trusted(view.url) && channel != null
        },
        caption = { pcm, _ -> page?.let { TinySpeechEngine.caption(it.context, pcm, dictation.deviceLanguage()) } },
        send = { id, key, value ->
            if (trusted(page?.url)) send(id, key, value)
        },
    )

    private var skin: String? = null

    fun setSkin(value: String) {
        if (skin == value || value !in setOf("daylight", "midnight")) return
        skin = value
        applySkin()
    }

    private fun applySkin() {
        val view = page ?: return
        if (!trusted(view.url)) return
        val script = if (skin == "midnight") "document.documentElement.dataset.skin='midnight'"
            else "document.documentElement.dataset.skin='daylight'"
        view.evaluateJavascript(script, null)
    }

    fun open(context: Context, language: String, reading: ReadingPreferences?, initialSkin: String, choose: () -> Unit, download: (InboxDownload) -> Unit): WebView = WebView(context).apply {
        page = this
        setSkin(initialSkin)
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowContentAccess = false
        settings.allowFileAccess = false
        settings.mediaPlaybackRequiresUserGesture = true
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !request.isForMainFrame || !origin.matchesInbox(request.url)

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                reset()
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (page !== view || !trusted(url) || !trusted(view.url)) return
                applySkin()
                if (channel != null) return
                val ports = view.createWebMessageChannel()
                channel = ports[0]
                ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                    override fun onMessage(port: WebMessagePort, message: WebMessage) {
                        if (port == channel && trusted(view.url) && view.isShown) command(message.data, download)
                    }
                })
                view.postWebMessage(WebMessage("startupbot-mobile-voice", arrayOf(ports[1])), origin.buildUpon().fragment(null).build())
                if (TinySpeechEngine.enabled(view.context)) {
                    val nonce = UUID.randomUUID().toString()
                    val target = JSONObject.quote(origin.toString())
                    val confirm = "location.origin === new URL($target).origin && " +
                        "window.dispatchEvent(new CustomEvent('startupbot-android-voice', {detail:'$nonce'}))"
                    view.evaluateJavascript(confirm) { accepted ->
                        if (accepted == "true" && page === view && channel === ports[0] && trusted(view.url)) {
                            val capabilities = JSONObject().put("action", "voiceCapabilities")
                                .put("caption", true).put("nonce", nonce)
                            ports[0].postMessage(WebMessage(capabilities.toString()))
                        }
                    }
                }
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                fun allowed() = canRequestInboxMicrophone(origin, page?.url, request.origin, request.resources,
                    visible = page?.isShown == true && foreground() && token == null && !captions.busy && !dictation.locksComposer())
                if (!allowed()) {
                    request.deny()
                    return
                }
                permission?.deny()
                permission = request
                askMicrophone { granted ->
                    if (permission != request) return@askMicrophone
                    permission = null
                    if (granted && allowed()) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                    else request.deny()
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (permission == request) permission = null
            }

            override fun onShowFileChooser(webView: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (!trusted(webView.url)) return false
                receiveFiles(null)
                picker = callback
                choose()
                return true
            }
        }
        setDownloadListener { url, _, disposition, mime, _ ->
            if (!trusted(url)) return@setDownloadListener
            download(InboxDownload(url, URLUtil.guessFileName(url, disposition, mime)))
        }
        if (!reading?.paper.isNullOrEmpty()) setBackgroundColor(android.graphics.Color.TRANSPARENT)
        loadUrl((reading?.inbox(origin) ?: origin).buildUpon().path("/").appendQueryParameter("mobile", "android").appendQueryParameter("lang", language).appendQueryParameter("skin", initialSkin).build().toString())
    }

    // Pull only after Android's system picker has returned a destination.
    suspend fun savePrivate(context: Context, transfer: InboxDownload, destination: Uri): Boolean {
        val port = channel ?: return false
        if (nextChunk != null) return false
        return try {
            withContext(Dispatchers.IO) {
                val out = context.contentResolver.openOutputStream(destination, "wt") ?: return@withContext false
                out.use { stream ->
                    var offset = 0
                    while (offset < transfer.privateSize) {
                        val raw = withContext(Dispatchers.Main) {
                            check(channel == port && trusted(page?.url))
                            val waiter = CompletableDeferred<String>()
                            nextChunk = waiter
                            expected = transfer.url to offset
                            port.postMessage(WebMessage(JSONObject().put("action", "readPrivate")
                                .put("id", transfer.url).put("offset", offset).toString()))
                            withTimeoutOrNull(10000) { waiter.await() } ?: error("read_timeout")
                        }
                        val bytes = android.util.Base64.decode(raw, android.util.Base64.NO_WRAP)
                        check(bytes.size == minOf(196608, transfer.privateSize - offset))
                        stream.write(bytes)
                        offset += bytes.size
                    }
                }
                true
            }
        } catch (_: Exception) {
            false
        } finally {
            nextChunk = null
            expected = null
        }
    }

    private fun command(raw: String?, download: (InboxDownload) -> Unit) {
        if (raw == null || raw.length > VoiceMessage.MAX_BASE64 + 1024) return
        val message = runCatching { JSONObject(raw) }.getOrNull() ?: return
        if (message.optString("action") == "inboxReady") {
            val user = message.optString("user")
            if (user.matches(Regex("[A-Za-z0-9_-]{1,128}"))) page?.let { InboxDelivery.refresh(it.context, user) }
            return
        }
        val id = message.optString("id")
        if (id.length != 36 || runCatching { UUID.fromString(id) }.isFailure) return
        when (message.optString("action")) {
            "savePrivate" -> {
                val size = message.optInt("size")
                val name = message.optString("name")
                if (size in 1..1_000_000_000 && name.length in 1..220 && name.none { it == '/' || it == '\\' || it.isISOControl() }) {
                    download(InboxDownload(id, name, size))
                }
            }
            "slice" -> {
                val data = message.optString("data")
                if (expected == (id to message.optInt("offset", -1)) && data.length in 1..262144) nextChunk?.complete(data)
            }
            "caption" -> if (token == null && permission == null && !dictation.locksComposer()) {
                captions.start(id, message.optString("language"), message.optString("pcm"))
            } else if (token != id) send(id, "status", "unavailable")
            "start" -> if (token == null && !captions.busy && permission == null && foreground() && dictation.startIsolated(transcript)) {
                token = id
                lastText = ""
                listening = false
                phase(id, "preparing")
                recognized()
            } else if (token != id) send(id, "status", "unavailable")
            "finish" -> if (token == id) {
                dictation.finishIsolated(transcript)
                recognized()
            }
            "cancel" -> if (token == id) stopDictation() else captions.cancel(id)
        }
    }

    fun recognized() {
        val id = token ?: return
        if (!foreground()) return background()
        val active = dictation.ownsCapture(transcript)
        if (active && dictation.isListening.value && !listening) {
            listening = true
            phase(id, "listening")
        }
        val text = transcript.value
        val failed = dictation.error.value != null
        if (text.isNotEmpty() && text != lastText) {
            lastText = text
            send(id, "text", text)
        }
        if (!active) {
            token = null
            send(id, "status", if (failed) "failed" else "done")
        }
    }

    private fun send(id: String, key: String, value: String) {
        channel?.postMessage(WebMessage(JSONObject().put("id", id).put(key, value).toString()))
    }

    private fun phase(id: String, phase: String) {
        channel?.postMessage(WebMessage(JSONObject().put("phaseFor", id).put("phase", phase).toString()))
    }

    fun background() {
        val id = token ?: return
        stopDictation()
        send(id, "status", "done")
    }

    fun receiveFiles(uris: Array<Uri>?) {
        picker?.onReceiveValue(uris)
        picker = null
    }

    private fun stopDictation() {
        if (token == null) return
        token = null
        dictation.cancelIsolated(transcript)
    }

    private fun reset() {
        captions.cancel()
        stopDictation()
        permission?.deny()
        permission = null
        nextChunk?.cancel()
        channel?.close()
        channel = null
        receiveFiles(null)
    }

    fun close() {
        reset()
        page?.stopLoading()
        page?.destroy()
        page = null
    }
}
