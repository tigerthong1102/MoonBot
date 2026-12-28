package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.ThreadDigest
import java.util.Date

internal val LocalThreadRows = compositionLocalOf<Map<String, ThreadDigest>> { emptyMap() }

internal fun listWeight(unread: Boolean) = if (unread) FontWeight.Bold else FontWeight.Normal

@Composable
internal fun listColor(unread: Boolean) = if (unread) MaterialTheme.colorScheme.onSurface else secondaryTint

@Composable
internal fun deviceClock(at: Long): String {
    val context = LocalContext.current
    val time = android.text.format.DateFormat.getTimeFormat(context).format(Date(at))
    if (android.text.format.DateUtils.isToday(at)) return time
    val date = android.text.format.DateUtils.formatDateTime(context, at,
        android.text.format.DateUtils.FORMAT_SHOW_DATE or android.text.format.DateUtils.FORMAT_NUMERIC_DATE)
    return "$date · $time"
}

@Composable
internal fun Modifier.unreadState(unread: Boolean): Modifier {
    if (!unread) return this
    val label = stringResource(R.string.ui_unread)
    return semantics { stateDescription = label }
}

@Composable
internal fun UnreadCount(count: Int?) {
    if (count == null || count <= 0) return
    Text(count.toString(), color = MaterialTheme.colorScheme.onSurface,
        fontWeight = FontWeight.Bold, fontSize = CompanionType.detail,
        modifier = Modifier.background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape)
            .padding(horizontal = 7.dp, vertical = 2.dp))
}

@Composable
internal fun ThreadExcerpt(row: ThreadDigest, modifier: Modifier = Modifier) {
    if (row.text.isNotBlank()) Text(row.text, modifier, color = listColor(row.unread),
        fontSize = CompanionType.content, fontWeight = listWeight(row.unread),
        maxLines = 2, overflow = TextOverflow.Ellipsis)
}

@Composable
internal fun ThreadStamp(row: ThreadDigest, count: Int? = if (row.unread) row.count else 0) {
    Row(horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.tight), verticalAlignment = Alignment.CenterVertically) {
        row.at?.let {
            Text(deviceClock(it), Modifier.weight(1f, fill = false), fontSize = CompanionType.detail,
                color = listColor(row.unread), fontWeight = if (row.unread) FontWeight.Medium else FontWeight.Normal)
        }
        UnreadCount(count)
    }
}

@Composable
internal fun ThreadPreview(row: ThreadDigest?, count: Int? = if (row?.unread == true) row.count else 0) {
    if (row == null || row.text.isBlank() && count == 0) return
    BoxWithConstraints(Modifier.fillMaxWidth().unreadState(count != 0)) {
        if (row.text.isBlank()) ThreadStamp(row, count)
        else if (row.at == null && (count ?: 0) == 0) ThreadExcerpt(row, Modifier)
        else if (row.at?.let { !android.text.format.DateUtils.isToday(it) } == true ||
            maxWidth < (if ((count ?: 0) > 0) 210.dp else 180.dp) * LocalDensity.current.fontScale) {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
                ThreadExcerpt(row, Modifier.fillMaxWidth())
                ThreadStamp(row, count)
            }
        } else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            ThreadExcerpt(row, Modifier.weight(1f))
            ThreadStamp(row, count)
        }
    }
}
