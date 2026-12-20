package com.openmausbot.companion

import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Bundle
import com.google.firebase.FirebaseApp
import com.google.firebase.analytics.FirebaseAnalytics
import java.security.MessageDigest

internal object ProductAnalytics {
    enum class Event(val wire: String) {
        Message("message_sent"), Agent("agent_profile_opened"), Computer("computer_use_opened"),
        Connectors("connectors_opened"), Automation("automations_opened"), Twin("ai_twin_opened"),
        LocalTwin("local_twin_opened")
    }

    private var sdk: FirebaseAnalytics? = null
    private var account: String? = null
    private fun preferences(context: Context) =
        context.getSharedPreferences("startupbot.analytics", Context.MODE_PRIVATE)

    fun needsChoice(context: Context) = !preferences(context).contains("enabled")

    fun choice(context: Context) = preferences(context).getBoolean("enabled", false)

    fun setChoice(context: Context, value: Boolean) {
        preferences(context).edit().putBoolean("enabled", value).apply()
        restore(context.applicationContext)
    }

    fun restore(context: Context) {
        if (!choice(context)) {
            sdk?.run {
                setAnalyticsCollectionEnabled(false)
                setUserId(null)
                resetAnalyticsData()
            }
            sdk = null
            return
        }
        if (sdk != null) return
        val debug = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val testing = debug && context.packageName == "ai.startupbot.android.preview"
        if (!testing && (debug || context.packageName != "ai.startupbot.android")) return
        sdk = runCatching {
            val app = FirebaseApp.initializeApp(context) ?: return
            val expected = if (testing) "1:138385562076:android:c6ef60bec044bb5af89719"
                else "1:534033596003:android:00cd3b56b43a839f7fc256"
            if (app.options.applicationId != expected) return
            FirebaseAnalytics.getInstance(context).apply {
                setConsent(FirebaseAnalytics.ConsentType.entries.associateWith {
                    if (it == FirebaseAnalytics.ConsentType.ANALYTICS_STORAGE) FirebaseAnalytics.ConsentStatus.GRANTED
                    else FirebaseAnalytics.ConsentStatus.DENIED
                })
                setUserId(account)
                setDefaultEventParameters(Bundle().apply {
                    putString("app_os", "android")
                    putString("environment", if (testing) "testing" else "production")
                    putString("surface", "mobile")
                })
                setAnalyticsCollectionEnabled(true)
                logEvent("app_opened", null)
            }
        }.getOrNull()
    }

    fun identify(id: String?) {
        account = id?.takeIf { it.matches(Regex("mobile-[a-f0-9]{64}")) }?.let {
            MessageDigest.getInstance("SHA-256").digest("startupbot-ga4-v1:$it".toByteArray())
                .joinToString("") { byte -> "%02x".format(byte) }
        }
        sdk?.setUserId(account)
    }

    fun log(event: Event) {
        sdk?.logEvent(event.wire, null)
    }
}
