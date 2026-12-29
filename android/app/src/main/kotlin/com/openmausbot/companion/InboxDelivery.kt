// Modified for StartupBot.
package com.openmausbot.companion

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.CookieManager
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.openmausbot.companion.storage.ChatPreferences
import com.openmausbot.companion.ui.personalInboxOrigin
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONObject

internal class InboxPushSender(context: Context, origin: String) {
    private val prefs = context.getSharedPreferences("inbox-push", Context.MODE_PRIVATE)
    private val key = "sender.$origin"

    fun resolve(account: String? = null): String? {
        val sender = account ?: prefs.getString(key, null) ?: return null
        if (!sender.matches(Regex("[A-Za-z0-9_-]{1,128}"))) return null
        if (account != null) prefs.edit().putString(key, sender).apply()
        return sender
    }

    fun received(status: Int, sender: String) {
        if ((status == 401 || status == 403) && resolve() == sender) prefs.edit().remove(key).apply()
    }
}

internal object InboxDelivery {
    private val executor = Executors.newSingleThreadExecutor()
    private val uuid = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
    @Volatile private var latest: Any? = null

    internal fun soundHeader(context: Context) = if (ChatPreferences.messageSoundEnabled(context)) "1" else "0"

    // Only transport the room identifier. Membership is checked again in the signed-in WebView.
    fun destination(intent: Intent, origin: Uri): Uri? {
        val uri = intent.data
        val room = when {
            uri == null -> intent.getStringExtra("startupbotInboxRoom")
            uri.scheme == "startupbot" && uri.authority == "messages" && uri.pathSegments.size == 1 &&
                uri.query == null && uri.fragment == null -> uri.lastPathSegment
            uri.scheme == "https" && uri.authority == origin.authority && uri.pathSegments.size == 2 &&
                uri.pathSegments.first() == "conversation" && uri.fragment == null -> uri.lastPathSegment
            else -> null
        } ?: return null
        return if (uuid.matches(room)) origin.buildUpon().encodedFragment("room=$room").build() else null
    }

    fun refresh(context: Context, account: String? = null) {
        val app = context.applicationContext
        val origin = personalInboxOrigin(context.getString(R.string.startupbot_inbox_origin)) ?: return
        val base = origin.toString().trimEnd('/')
        val sender = InboxPushSender(app, base)
        val owner = sender.resolve(account) ?: return
        val attempt = Any()
        latest = attempt
        val cookie = CookieManager.getInstance().getCookie("$base/api/push-device") ?: return
        fun post(token: String?) {
            if (latest !== attempt) return
            executor.execute {
                if (latest !== attempt) return@execute
                runCatching {
                    val endpoint = "$base/api/push-device" + if (token == null) "?remove=1" else ""
                    val connection = URL(endpoint).openConnection() as HttpURLConnection
                    try {
                        connection.instanceFollowRedirects = false
                        connection.connectTimeout = 10000
                        connection.readTimeout = 10000
                        connection.requestMethod = "POST"
                        connection.doOutput = true
                        connection.setRequestProperty("Cookie", cookie)
                        connection.setRequestProperty("Origin", base)
                        connection.setRequestProperty("X-Inbox-Sender", owner)
                        if (token != null) connection.setRequestProperty("X-Inbox-Message-Sound", soundHeader(app))
                        connection.setRequestProperty("Content-Type", "application/json")
                        val body = if (token == null) JSONObject() else JSONObject().put("v", 1)
                            .put("platform", "fcm").put("token", token)
                        connection.outputStream.use { it.write(body.toString().toByteArray()) }
                        val status = connection.responseCode
                        if (status == 401 || status == 403) {
                            android.os.Handler(android.os.Looper.getMainLooper()).post {
                                if (latest === attempt) sender.received(status, owner)
                            }
                        }
                    } finally { connection.disconnect() }
                }
            }
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return post(null)
        runCatching {
            FirebaseApp.initializeApp(context.applicationContext) ?: return
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token -> post(token) }
        }
    }
}
