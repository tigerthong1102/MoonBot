package com.openmausbot.companion.ui

import android.annotation.SuppressLint
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.size
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.NativeAccountLogin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

internal class MobileLoginIssuer(
    val discover: suspend (Connection) -> String = { CompanionClient(it, null).mobileSecurityURL() },
    val check: @Composable (CompletableDeferred<String>) -> Unit = { HumanCheck(it) },
    val send: suspend (String, CompanionClient.MobileDevice, String, String) -> NativeAccountLogin.Delivery =
        { address, grant, proof, ref -> NativeAccountLogin().send(address, grant, proof, ref) },
    val confirm: suspend (String, CompanionClient.MobileDevice, String, String, String, String?, String) -> NativeAccountLogin.Challenge =
        { address, grant, code, password, factor, proof, ref ->
            NativeAccountLogin().confirm(address, grant, code, password, factor, proof, ref)
        },
)

// Use elapsed time including deep sleep. An old proof is never submitted even
// if the app resumes after a long pause with its dialog still open.
internal class PreparedAccountProof(private val value: String, private val started: Long) {
    suspend fun resolve(now: Long, renew: suspend () -> String): String =
        if (now - started in 0L until 240_000L) value else renew()
}

internal class AccountPasswordForm {
    var password by mutableStateOf("")
    var factor by mutableStateOf("")
    var needsFactor by mutableStateOf(false)
    var confirmation by mutableStateOf<NativeAccountLogin.Challenge?>(null)
    var pending by mutableStateOf<CompletableDeferred<String>?>(null)
        private set

    suspend fun freshProof(): String {
        val started = android.os.SystemClock.elapsedRealtime()
        val prepared = PreparedAccountProof(proof(), started)
        return prepared.resolve(android.os.SystemClock.elapsedRealtime()) { proof() }
    }

    // An attempt is scoped to the active dialog. Cancellation invalidates its
    // completion handle, so a late callback cannot satisfy another attempt.
    suspend fun proof(): String {
        check(pending == null)
        val result = CompletableDeferred<String>()
        pending = result
        return try {
            withTimeoutOrNull(25_000) { result.await() }
                ?.takeIf { it.length in 1..2048 && it.all { c -> c in '!'..'~' } }
                ?: throw NativeAccountLogin.Failure(NativeAccountLogin.Reason.UNAVAILABLE)
        } finally {
            result.cancel()
            pending = null
        }
    }

    fun failure(error: Exception): Int {
        val reason = (error as? NativeAccountLogin.Failure)?.reason
        return when (reason) {
            NativeAccountLogin.Reason.LIMITED -> R.string.mobile_auth_rate_limited
            NativeAccountLogin.Reason.CREDENTIALS -> R.string.mobile_native_credentials
            NativeAccountLogin.Reason.CODE -> R.string.mobile_auth_unverified_code
            NativeAccountLogin.Reason.EXPIRED -> R.string.mobile_device_expired
            else -> R.string.mobile_auth_unavailable
        }
    }
}

// This view can render only the issuer's widget. It has no credential fields or native JavaScript bridge.
@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun HumanCheck(result: CompletableDeferred<String>) {
    var widget by remember { mutableStateOf<WebView?>(null) }
    AndroidView(
        modifier = Modifier.size(1.dp).clearAndSetSemantics { },
        factory = { context ->
            WebView(context).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val url = request.url
                        if (request.isForMainFrame) return url.toString() != NativeAccountLogin.CHECK
                        return !(url.scheme == "https" && url.host == "challenges.cloudflare.com" && url.port == -1) &&
                            url.toString() !in listOf("about:blank", "about:srcdoc")
                    }
                }
                isFocusable = false
                loadUrl(NativeAccountLogin.CHECK)
                widget = this
            }
        },
        onRelease = { widget = null; it.stopLoading(); it.destroy() },
    )
    LaunchedEffect(widget) {
        val view = widget ?: return@LaunchedEffect
        while (result.isActive) {
            delay(500)
            if (view.url != NativeAccountLogin.CHECK) continue
            view.evaluateJavascript("window.accountCheckFailed ? false : (window.accountCheck || '')") { raw ->
                if (widget !== view || !result.isActive || view.url != NativeAccountLogin.CHECK) {
                    return@evaluateJavascript
                }
                when {
                    raw == "\"\"" -> Unit
                    raw != null && raw.length in 3..2050 && raw.first() == '"' && raw.last() == '"' ->
                        result.complete(raw.substring(1, raw.length - 1))
                    else -> result.complete("")
                }
            }
        }
    }
}
