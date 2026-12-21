package com.openmausbot.companion.ui

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Session
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive

private const val channel = "startupbot.articles"

private fun postArticle(context: Context, article: CompanionClient.UpdateItem, vi: Boolean): Boolean {
    if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(
            context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
    val manager = context.getSystemService(NotificationManager::class.java) ?: return false
    if (!manager.areNotificationsEnabled()) return false
    manager.createNotificationChannel(NotificationChannel(channel, if (vi) "Bài viết mới" else "New articles",
        NotificationManager.IMPORTANCE_DEFAULT))
    if (manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE) return true
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(article.href)).addCategory(Intent.CATEGORY_BROWSABLE)
    val pending = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    val notice = NotificationCompat.Builder(context, channel)
        .setSmallIcon(R.drawable.ic_startupbot_status)
        .setContentTitle("StartupBot").setContentText(article.title)
        .setStyle(NotificationCompat.BigTextStyle().bigText(article.title))
        .setAutoCancel(true).setSilent(true).setContentIntent(pending)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setTimeoutAfter(86400000L).build()
    manager.notify(channel, 1, notice)
    return true
}

@Composable
internal fun ArticleAlertDelivery(session: Session, connectionId: String) {
    val context = LocalContext.current
    val links = LocalUriHandler.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val locale = LocalConfiguration.current.locales[0]
    val vi = locale.language == "vi"
    val epoch by session.clientEpoch.collectAsState()
    var story by remember(connectionId, epoch) { mutableStateOf<CompanionClient.UpdateItem?>(null) }
    LaunchedEffect(connectionId, epoch, lifecycle, locale) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            try {
                delay(5000L)
                while (isActive) {
                    try {
                        val result = session.mobileAccountRequest(connectionId) {
                            it.nextArticle(locale.toLanguageTag())
                        }
                        ensureActive()
                        val item = result?.story
                        if (session.clientEpoch.value != epoch) return@repeatOnLifecycle
                        session.questionConsent = null
                        result?.profile?.takeIf { it.settings.enabled && it.settings.questions }?.let { profile ->
                            val matcher = QuestionHints.load(context.assets)
                            session.questionConsent = Session.QuestionConsent(epoch, profile, matcher::match)
                        }
                        if (item != null) {
                            val url = URI(item.href)
                            if (url.scheme == "https" && url.query == null && url.fragment == null &&
                                listOf("news","blog").any { url.rawAuthority == it + ".startupbot.ai" &&
                                    url.path.matches(Regex("/[^/]+/" + it + "/[^/]+/?")) }) {
                                if (!postArticle(context, item, vi)) story = item
                            }
                        }
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) { if (session.questionConsent?.epoch == epoch) session.questionConsent = null }
                    delay(60000L)
                }
            } finally {
                if (session.questionConsent?.epoch == epoch) session.questionConsent = null
                story = null
            }
        }
    }
    story?.let { article ->
        LaunchedEffect(article.href) { delay(12000L); story = null }
        Surface(Modifier.padding(12.dp), shape = MaterialTheme.shapes.large, shadowElevation = 6.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(modifier = Modifier.weight(1f), onClick = {
                    story = null
                    try { links.openUri(article.href) } catch (_: IllegalArgumentException) { }
                }) { Text(article.title, maxLines = 2) }
                TextButton(onClick = { story = null }) { Text(if (vi) "Đóng" else "Close") }
            }
        }
    }
}
