package com.openmausbot.companion.ui

import android.annotation.SuppressLint
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.openmausbot.companion.R
import com.openmausbot.companion.core.NativeAccountLogin
import kotlinx.coroutines.delay

internal class AccountPasswordForm {
    var password by mutableStateOf("")
    var factor by mutableStateOf("")
    var needsFactor by mutableStateOf(false)
    var confirmation by mutableStateOf<NativeAccountLogin.Challenge?>(null)
    var answer by mutableStateOf("")
    var failed by mutableStateOf(false)
    var attempt by mutableIntStateOf(0)
    fun resetCheck() {
        attempt++
        failed = false
        answer = ""
    }

    fun failure(error: Exception): Int {
        val reason = (error as? NativeAccountLogin.Failure)?.reason
        resetCheck()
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
internal fun HumanCheck(form: AccountPasswordForm) {
    var widget by remember { mutableStateOf<WebView?>(null) }
    val attempt = form.attempt
    AndroidView(
        modifier = Modifier.fillMaxWidth().height(86.dp),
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
                loadUrl(NativeAccountLogin.CHECK)
                widget = this
            }
        },
        onRelease = { widget = null; it.stopLoading(); it.destroy() },
    )
    LaunchedEffect(widget) {
        val view = widget ?: return@LaunchedEffect
        repeat(180) {
            delay(1000)
            if (view.url == NativeAccountLogin.CHECK) {
                view.evaluateJavascript("window.accountCheck || ''") { raw ->
                    if (widget === view && attempt == form.attempt && view.url == NativeAccountLogin.CHECK &&
                        raw != null && raw.length in 3..2050 && raw.first() == '"' && raw.last() == '"') {
                        form.answer = raw.substring(1, raw.length - 1)
                    }
                }
            }
        }
        form.failed = true
    }
}
