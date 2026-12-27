package com.openmausbot.companion.ui

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal val LocalAccountIcons = compositionLocalOf<AccountIcons?> { null }

internal fun accountHomeOverride(snapshot: CompanionClient.AccountAppearance?): String? =
    snapshot?.takeIf { it.homeRevision.isNotEmpty() }?.home

internal class AccountIcons(
    private val session: Session, private val id: String, private val epoch: Long,
    private val scope: CoroutineScope,
) {
    private val lock = Mutex()
    var snapshot by mutableStateOf<CompanionClient.AccountAppearance?>(null)
        private set
    var saving by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    val home get() = accountHomeOverride(snapshot)
    val mascot get() = snapshot?.let { it.mascot.takeIf(String::isNotEmpty)
        ?: "animal-cat".takeIf { _ -> it.mascotRevision.isNotEmpty() } }

    suspend fun refresh(keepFailure: Boolean = false) = lock.withLock {
        try {
            snapshot = session.accountAppearance(id, epoch)
            if (!keepFailure) failed = false
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { /* Keep the last confirmed selection during an outage. */ }
    }

    fun choose(field: String, value: String) {
        if (saving) return
        val displayed = snapshot ?: return
        saving = true
        scope.launch {
            lock.withLock {
                try {
                    snapshot = session.accountAppearance(id, epoch, displayed, field, value)
                    failed = false
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { failed = true }
                finally { saving = false }
            }
            if (failed) refresh(keepFailure = true)
        }
    }
}

@Composable
internal fun AccountReadingProvider(content: @Composable () -> Unit) {
    val session = LocalCompanion.current.session
    val connection by session.connection.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    val scope = rememberCoroutineScope()
    val icons = remember(session, connection?.id, epoch) {
        connection?.takeIf { it.isMobileAccount }?.let { AccountIcons(session, it.id, epoch, scope) }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(icons, status, lifecycle) {
        if (icons != null && status == Session.Status.Live) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (true) { icons.refresh(); delay(60_000) }
            }
        }
    }
    CompositionLocalProvider(LocalAccountIcons provides icons) { ReadingProvider(content) }
}

@Composable
internal fun AccountIconSettings(icons: AccountIcons) = key(icons) {
    val scope = rememberCoroutineScope()
    if (icons.failed || icons.snapshot == null) {
        TextButton(onClick = { scope.launch { icons.refresh() } }) {
            Text(stringResource(R.string.workspace_resource_unavailable) + " · " + stringResource(R.string.phone_twin_retry))
        }
    }
    val selected = icons.mascot
    AnimalSelector(selected, !icons.saving && icons.snapshot != null) { icons.choose("mascot", it) }
    if (!icons.snapshot?.mascot.isNullOrEmpty()) {
        TextButton(enabled = !icons.saving, onClick = { icons.choose("mascot", "") }) { Text(stringResource(R.string.reading_default)) }
    }
}
