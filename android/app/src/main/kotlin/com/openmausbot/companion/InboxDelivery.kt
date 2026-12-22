// Modified for StartupBot.
package com.openmausbot.companion

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.CookieManager
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.openmausbot.companion.ui.personalInboxOrigin
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONObject

internal object InboxDelivery {
    private val executor = Executors.newSingleThreadExecutor()
    private val uuid = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
    private var user: String? = null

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
        if (account != null) user = account
        val owner = user ?: return
        val origin = personalInboxOrigin(context.getString(R.string.startupbot_inbox_origin)) ?: return
        val base = origin.toString().trimEnd('/')
        val cookie = CookieManager.getInstance().getCookie("$base/api/push-device") ?: return
        fun post(token: String?) {
            if (owner != user) return
            executor.execute {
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
                        connection.setRequestProperty("Content-Type", "application/json")
                        val body = if (token == null) JSONObject() else JSONObject().put("v", 1)
                            .put("platform", "fcm").put("token", token)
                        connection.outputStream.use { it.write(body.toString().toByteArray()) }
                        connection.responseCode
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
