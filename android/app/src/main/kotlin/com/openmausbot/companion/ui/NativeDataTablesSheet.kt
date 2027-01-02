// Modified for StartupBot.
package com.openmausbot.companion.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.openmausbot.companion.R
import com.openmausbot.companion.core.NativeDataColumnType
import com.openmausbot.companion.core.NativeDataPreview
import com.openmausbot.companion.core.NativeDataScope
import com.openmausbot.companion.core.NativeDataSummary
import com.openmausbot.companion.core.NativeDataTable
import com.openmausbot.companion.core.Session

@Composable
internal fun NativeDataTablesSheet(session: Session, scope: NativeDataScope, onDismiss: () -> Unit) {
    val state by session.state.collectAsState()
    val connection by session.connection.collectAsState()
    val live by session.pairedReadStreamLive.collectAsState()
    val streamEpoch by session.pairedReadStreamEpoch.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    var scopeLost by remember(scope) { mutableStateOf(false) }
    val current = !scopeLost && connection?.id == scope.connectionId && live && streamEpoch == scope.streamEpoch && epoch == scope.clientEpoch && status == Session.Status.Live && state.bot(scope.botId)?.let { it.hidden != true } == true && session.nativeDataIsCurrent(scope)
    var summary by remember(scope) { mutableStateOf<NativeDataSummary?>(null) }
    var selected by remember(scope) { mutableStateOf<NativeDataTable?>(null) }
    var preview by remember(scope) { mutableStateOf<NativeDataPreview?>(null) }
    var loading by remember(scope) { mutableStateOf(true) }
    var failed by remember(scope) { mutableStateOf(false) }
    var refresh by remember(scope) { mutableIntStateOf(0) }
    LaunchedEffect(current, refresh, selected) {
        if (!current) { scopeLost = true; summary = null; selected = null; preview = null; loading = false; failed = false; return@LaunchedEffect }
        val table = selected
        preview = null; failed = false
        if (table == null && summary != null) { loading = false; return@LaunchedEffect }
        loading = true
        if (table == null) {
            val loaded = session.nativeDataSummary(scope)
            if (session.nativeDataIsCurrent(scope) && selected == null) { summary = loaded; failed = loaded == null }
        } else if (summary?.tables?.contains(table) == true) {
            val loaded = session.nativeDataPreview(scope, table)
            if (session.nativeDataIsCurrent(scope) && selected == table) { preview = loaded; failed = loaded == null }
        } else failed = true
        loading = false
    }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().systemBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(stringResource(R.string.native_data_title), modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    androidx.compose.material3.IconButton(onClick = onDismiss) { CompactGlyph(R.string.ui_done) }
                }
                Text(stringResource(R.string.native_data_scope), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                val result = preview
                val list = summary
                when {
                    !current -> Text(stringResource(R.string.native_data_changed))
                    loading -> CircularProgressIndicator()
                    failed -> {
                        Text(stringResource(R.string.native_data_unavailable))
                        Button(onClick = { summary = null; selected = null; refresh++ }) { Text(stringResource(R.string.native_data_refresh)) }
                    }
                    result != null -> {
                        TextButton(onClick = { selected = null; preview = null }) { Text(stringResource(R.string.native_data_back)) }
                        Text(result.table.name, style = MaterialTheme.typography.titleMedium)
                        if (result.table.partialColumns) Text(stringResource(R.string.native_data_partial), style = MaterialTheme.typography.bodySmall)
                        if (result.rows.isEmpty()) Text(stringResource(R.string.native_data_no_rows))
                        else LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            itemsIndexed(result.rows) { _, row ->
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    result.table.columns.zip(row).forEach { (column, cell) ->
                                        Text(column.name + " · " + stringResource(nativeTypeResource(column.type)), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        Text(if (cell.omitted) stringResource(R.string.native_data_omitted) else cell.text ?: stringResource(R.string.native_data_null))
                                    }
                                    HorizontalDivider()
                                }
                            }
                        }
                        if (result.moreRows) Text(stringResource(R.string.native_data_more_rows), style = MaterialTheme.typography.bodySmall)
                    }
                    list != null -> {
                        if (list.tables.isEmpty()) Text(stringResource(R.string.native_data_empty))
                        else LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
                            items(list.tables, key = { it.ref }) { table ->
                                Column(Modifier.fillMaxWidth().clickable { if (session.nativeDataIsCurrent(scope)) selected = table }.padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(table.name, style = MaterialTheme.typography.titleMedium)
                                    Text(table.columns.joinToString(", ") { it.name }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                HorizontalDivider()
                            }
                        }
                        if (list.limited) Text(stringResource(R.string.native_data_partial), style = MaterialTheme.typography.bodySmall)
                        TextButton(onClick = { summary = null; selected = null; refresh++ }) { Text(stringResource(R.string.native_data_refresh)) }
                    }
                }
            }
        }
    }
}
private fun nativeTypeResource(type: NativeDataColumnType): Int = when(type) {
    NativeDataColumnType.Text -> R.string.native_data_type_text
    NativeDataColumnType.Integer -> R.string.native_data_type_integer
    NativeDataColumnType.Decimal -> R.string.native_data_type_decimal
    NativeDataColumnType.Number -> R.string.native_data_type_number
    NativeDataColumnType.Boolean -> R.string.native_data_type_boolean
    NativeDataColumnType.Date -> R.string.native_data_type_date
    NativeDataColumnType.DateTime -> R.string.native_data_type_datetime
}
