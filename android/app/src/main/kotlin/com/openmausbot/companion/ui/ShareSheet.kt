// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.MobileChatSharing
import com.openmausbot.companion.core.SharedAttachmentKind
import com.openmausbot.companion.core.SharedAttachmentReference
import com.openmausbot.companion.core.SharedMessageComposer
import com.openmausbot.companion.sharing.LocalShareAttachment
import com.openmausbot.companion.sharing.ShareInbox
import com.openmausbot.companion.sharing.ShareItemLoader
import com.openmausbot.companion.sharing.SharePayload
import com.openmausbot.companion.sharing.SharePreparedDelivery
import com.openmausbot.companion.sharing.ShareSheetPhase
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

@Composable
fun ShareSheet(
    pending: ShareInbox.PendingShare,
    onDismiss: () -> Unit,
) {
    key(pending.generation) {
        ShareSheetContent(pending = pending, onDismiss = onDismiss)
    }
}

@Composable
private fun ShareSheetContent(
    pending: ShareInbox.PendingShare,
    onDismiss: () -> Unit,
) {
    val environment = LocalCompanion.current
    val session = environment.session
    val scope = rememberCoroutineScope()
    val sheet = remember(pending.generation) { environment.shareInbox.sessionFor(pending.generation) }
    val originalPreview = remember(pending.generation) {
        (pending.payload as? SharePayload.Ready)?.items?.let(ShareItemLoader::preview) ?: SharePolicy.SharePreview()
    }

    var phase by remember { mutableStateOf(sheet.phase) }
    var computers by remember { mutableStateOf(sheet.computers) }
    var destinations by remember { mutableStateOf(sheet.destinations) }
    var selectedComputerId by remember { mutableStateOf(sheet.selectedComputerId) }
    var selectedDestinationId by remember { mutableStateOf(sheet.selectedDestinationId) }
    var rememberedDestinationId by remember { mutableStateOf(sheet.rememberedDestinationId) }
    var instruction by remember { mutableStateOf(sheet.instruction) }
    var errorMessage by remember { mutableStateOf(sheet.errorMessage) }
    var preview by remember { mutableStateOf(sheet.preview) }
    var items by remember { mutableStateOf(sheet.items) }
    var pendingDelivery by remember { mutableStateOf(sheet.pendingDelivery) }
    var consent by remember { mutableStateOf(sheet.consent) }
    var sendJob by remember { mutableStateOf<Job?>(null) }
    var choosingComputer by remember { mutableStateOf(false) }
    var choosingDestination by remember { mutableStateOf(false) }

    SideEffect {
        sheet.phase = phase
        sheet.computers = computers
        sheet.destinations = destinations
        sheet.selectedComputerId = selectedComputerId
        sheet.selectedDestinationId = selectedDestinationId
        sheet.rememberedDestinationId = rememberedDestinationId
        sheet.instruction = instruction
        sheet.errorMessage = errorMessage
        sheet.preview = preview
        sheet.items = items
        sheet.pendingDelivery = pendingDelivery
        sheet.consent = consent
    }

    val selectedComputer = computers.firstOrNull { it.id == selectedComputerId }
    val selectedDestination = destinations.firstOrNull { it.id == selectedDestinationId }
    fun canChooseComputer() = items != null && pendingDelivery == null && sendJob == null &&
        (phase == ShareSheetPhase.READY || phase == ShareSheetPhase.FAILED)
    fun canEdit() = canChooseComputer() && selectedComputer != null && phase == ShareSheetPhase.READY && consent == null
    val canSend = SharePolicy.canSend(canEdit(), preview, selectedDestination, instruction)
    val canCancel = phase != ShareSheetPhase.SENT
    val imageWarning = SharePolicy.imageCompatibilityMessage(preview, selectedDestination)
    val instructionWarning = SharePolicy.instructionValidationMessage(instruction)

    fun fail(error: Throwable, preservePrepared: Boolean) {
        consent = null
        if (!preservePrepared) pendingDelivery = null
        errorMessage = SharePolicy.friendlyMessage(error, selectedComputer?.name, pendingDelivery != null)
        phase = ShareSheetPhase.FAILED
    }

    suspend fun connect(connectionId: String, approval: MobileChatSharing.ShareConsent? = null) {
        val connection = session.connection.value?.takeIf { it.id == connectionId }
            ?: session.connections.value.firstOrNull { it.id == connectionId }
            ?: throw ShareLoadException(SharePolicy.notPaired())
        computers = SharePolicy.computers(session.connections.value.ifEmpty { listOf(connection) }, connection, originalPreview)
        destinations = emptyList()
        selectedDestinationId = null
        if (!SharePolicy.acceptsShare(connection, originalPreview)) {
            selectedComputerId = null
            consent = null
            if (computers.isEmpty()) errorMessage = ShareText(R.string.ui_pair_with_a_computer)
            return
        }
        selectedComputerId = connection.id
        if (approval != null && approval === consent && approval.connection == connection) {
            session.mobileSharing.approveShare(approval)
        }
        consent = session.mobileSharing.consentForShare(connection)
        if (consent != null) return
        val fleet = session.withPairedShareClient(connection.id) { client -> client.fleet(1) }
        val imageIds = if (preview.imageCount > 0) {
            try {
                session.withPairedShareClient(connection.id) { it.imageCapableInstanceIds() }
            } catch (error: Throwable) {
                if (SharePolicy.isImageSupportUnavailable(error)) {
                    throw ShareLoadException(SharePolicy.imageSupportUnavailable())
                }
                throw error
            }
        } else {
            emptySet()
        }
        val next = SharePolicy.destinations(fleet, imageIds)
        if (next.isEmpty()) throw ShareLoadException(SharePolicy.noDestinations())
        destinations = next
        val remembered = environment.chatPreferences.lastShareDestination(connection.id)
        rememberedDestinationId = remembered
        selectedDestinationId = SharePolicy.rememberedSelection(next, remembered)
        computers = SharePolicy.computers(
            session.connections.value.ifEmpty { listOf(connection) },
            session.connection.value?.takeIf { it.id == connection.id } ?: connection,
            originalPreview,
        )
    }

    suspend fun load() {
        phase = ShareSheetPhase.LOADING
        errorMessage = null
        destinations = emptyList()
        selectedDestinationId = null
        pendingDelivery = null
        instruction = ""
        preview = SharePolicy.SharePreview()
        items = null
        when (val payload = pending.payload) {
            is SharePayload.Failed -> throw ShareLoadException(payload.message)
            is SharePayload.Ready -> {
                items = payload.items
                preview = originalPreview
                session.awaitRestored()
                val selected = session.connection.value ?: throw ShareLoadException(SharePolicy.notPaired())
                connect(selected.id)
            }
        }
        phase = ShareSheetPhase.READY
    }

    LaunchedEffect(pending.generation) {
        if (sheet.bootstrapped && phase != ShareSheetPhase.LOADING) {
            if (phase == ShareSheetPhase.SENDING) {
                phase = ShareSheetPhase.FAILED
                if (errorMessage == null) {
                    errorMessage = if (pendingDelivery != null) ShareText(R.string.share_unconfirmed) else SharePolicy.generic()
                }
            }
            return@LaunchedEffect
        }
        try {
            val restoring = selectedComputerId
            if (restoring != null && items != null) {
                connect(restoring)
                phase = ShareSheetPhase.READY
            } else load()
            sheet.bootstrapped = true
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            sheet.bootstrapped = true
            fail(error, preservePrepared = false)
        }
    }

    fun cancel() {
        if (!canCancel) return
        sendJob?.cancel()
        sendJob = null
        pendingDelivery = null
        val owned = items
        items = null
        ShareItemLoader.cleanUp(owned)
        onDismiss()
    }

    suspend fun <T> withShareTarget(
        computerId: String,
        transfer: suspend (CompanionClient, suspend () -> Unit) -> T,
    ): T = session.withGuardedShareClient(computerId) { client, checkSession ->
        val confirm: suspend () -> Unit = {
            checkSession()
            if (selectedComputerId != computerId || client.connection.id != computerId ||
                !SharePolicy.acceptsShare(client.connection, originalPreview)) {
                throw ShareLoadException(SharePolicy.notPaired())
            }
        }
        confirm()
        transfer(client, confirm)
    }

    suspend fun deliver(computerId: String, delivery: SharePreparedDelivery) {
        withShareTarget(computerId) { client, confirm ->
            client.send(delivery.text, delivery.destination.destination, delivery.sendId, beforeDispatch = confirm)
        }
    }

    fun send() {
        if (!canEdit() || !canSend) return
        val ownedItems = items ?: return
        sendJob = scope.launch {
            val destination = selectedDestination ?: return@launch
            val computerId = selectedComputerId ?: return@launch
            if (imageWarning != null) {
                errorMessage = imageWarning
                sendJob = null
                return@launch
            }
            if (instructionWarning != null) {
                errorMessage = instructionWarning
                sendJob = null
                return@launch
            }
            phase = ShareSheetPhase.SENDING
            errorMessage = null
            try {
                withTimeout(90_000) {
                    val uploaded = mutableListOf<SharedAttachmentReference>()
                    for (attachment in ownedItems.attachments) {
                        when (attachment.kind) {
                            LocalShareAttachment.Kind.IMAGE -> {
                                val path = withShareTarget(computerId) { client, confirm ->
                                    val data = withContext(Dispatchers.IO) { attachment.file.readBytes() }
                                    client.uploadImage(data, attachment.mime, attachment.id, beforeDispatch = confirm)
                                }
                                uploaded += SharedAttachmentReference(
                                    path,
                                    SharedAttachmentKind.IMAGE,
                                    attachment.name,
                                )
                            }
                            LocalShareAttachment.Kind.FILE -> {
                                val uploadedFile = withShareTarget(computerId) { client, confirm ->
                                    val data = withContext(Dispatchers.IO) { attachment.file.readBytes() }
                                    client.uploadFile(data, attachment.name, attachment.mime, attachment.id, beforeDispatch = confirm)
                                }
                                uploaded += SharedAttachmentReference(
                                    uploadedFile.path,
                                    SharedAttachmentKind.FILE,
                                    uploadedFile.name,
                                )
                            }
                        }
                    }
                    val message = SharedMessageComposer.compose(
                        instruction = instruction,
                        text = ownedItems.text,
                        urls = ownedItems.urls,
                        attachments = uploaded,
                    )
                    if (message.isEmpty()) throw ShareLoadException(SharePolicy.nothingSupported())
                    val delivery = SharePreparedDelivery(
                        text = message,
                        destination = destination,
                        sendId = UUID.randomUUID().toString(),
                    )
                    pendingDelivery = delivery
                    deliver(computerId, delivery)
                }
                selectedComputerId?.let { id ->
                    selectedDestinationId?.let { environment.chatPreferences.setLastShareDestination(id, it) }
                }
                ShareItemLoader.cleanUp(ownedItems)
                if (items === ownedItems) items = null
                pendingDelivery = null
                phase = ShareSheetPhase.SENT
                delay(450)
                onDismiss()
            } catch (error: TimeoutCancellationException) {
                val preserve = pendingDelivery != null
                fail(ShareLoadException(SharePolicy.sendTimedOut(preserve)), preservePrepared = preserve)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                val preserve = pendingDelivery != null && SharePolicy.shouldPreservePreparedDelivery(error)
                fail(error, preservePrepared = preserve)
            } finally {
                sendJob = null
            }
        }
    }

    fun retry(approval: MobileChatSharing.ShareConsent? = null) {
        if (sendJob != null) return
        if (approval != null && (approval !== consent || approval.connection.id != selectedComputerId ||
                phase != ShareSheetPhase.READY || pendingDelivery != null)) return
        sendJob = scope.launch {
            errorMessage = null
            val delivery = pendingDelivery
            val computerId = selectedComputerId
            try {
                if (delivery != null) {
                    if (computerId == null) throw ShareLoadException(SharePolicy.notPaired())
                    phase = ShareSheetPhase.SENDING
                    deliver(computerId, delivery)
                    computerId.let { id ->
                        selectedDestinationId?.let { environment.chatPreferences.setLastShareDestination(id, it) }
                    }
                    ShareItemLoader.cleanUp(items)
                    items = null
                    pendingDelivery = null
                    phase = ShareSheetPhase.SENT
                    delay(450)
                    onDismiss()
                } else if (items != null && computerId != null) {
                    phase = ShareSheetPhase.LOADING
                    connect(computerId, approval)
                    phase = ShareSheetPhase.READY
                } else {
                    load()
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                fail(error, preservePrepared = delivery != null && SharePolicy.shouldPreservePreparedDelivery(error, alreadyUnconfirmed = true))
            } finally {
                sendJob = null
            }
        }
    }

    BackHandler(enabled = canCancel) { cancel() }

    Surface(modifier = Modifier.fillMaxSize().imePadding()) {
        Column(modifier = Modifier.fillMaxSize()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                HeaderBackButton(onBack = { if (canCancel) cancel() })
                Column(modifier = Modifier.weight(1f)) {
                    Text(stringResource(R.string.ui_send_to_startupbot), fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                    Text(stringResource(headerSubtitle(phase)), color = secondaryTint, fontSize = 13.sp)
                }
                if (phase == ShareSheetPhase.SENDING) {
                    CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
                }
            }
            HorizontalDivider()
            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                if (!preview.isEmpty) {
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(stringResource(R.string.ui_sharing_heading), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = secondaryTint)
                            SharePolicy.previewCounts(preview).forEach { label ->
                                Text(label.localized(), fontSize = 15.sp)
                            }
                            preview.attachmentNames.forEach { label ->
                                Text(label, fontSize = 15.sp)
                            }
                            if (preview.ignoredCount > 0) {
                                Text(
                                    SharePolicy.ignoredCaption(preview.ignoredCount).localized(),
                                    color = MaterialTheme.colorScheme.tertiary,
                                    fontSize = 13.sp,
                                )
                            }
                        }
                    }
                }

                if (computers.isNotEmpty()) {
                    Text(stringResource(R.string.ui_computer_heading), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = secondaryTint)
                    TextButton(
                        onClick = { choosingComputer = true },
                        enabled = canChooseComputer() && (selectedComputer == null || computers.size > 1),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Text(selectedComputer?.name ?: stringResource(R.string.ui_choose_a_computer), fontWeight = FontWeight.SemiBold)
                            selectedComputer?.routeLabel?.let { Text(it.localized(), color = secondaryTint, fontSize = 13.sp) }
                        }
                    }
                }

                if (destinations.isNotEmpty()) {
                    Text(stringResource(R.string.ui_send_to), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = secondaryTint)
                    TextButton(
                        onClick = { choosingDestination = true },
                        enabled = canEdit(),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(
                                    selectedDestination?.name ?: stringResource(R.string.ui_choose_a_bot_or_channel),
                                    fontWeight = FontWeight.SemiBold,
                                )
                                if (selectedDestinationId != null && selectedDestinationId == rememberedDestinationId) {
                                    Text(stringResource(R.string.ui_last_used), fontSize = 11.sp, color = MaterialTheme.colorScheme.primary)
                                }
                            }
                            selectedDestination?.subtitle?.let {
                                Text(it.localized(), color = secondaryTint, fontSize = 13.sp)
                            }
                        }
                    }
                }

                consent?.let { request ->
                    if (phase == ShareSheetPhase.READY) {
                        ShareConsentPrompt(request.connection.isMobileAccount, onCancel = ::cancel) { retry(request) }
                    }
                }
                if ((phase == ShareSheetPhase.READY && consent == null) || phase == ShareSheetPhase.SENDING) {
                    OutlinedTextField(
                        value = instruction,
                        onValueChange = {
                            if (canEdit()) instruction = it
                        },
                        label = { Text(stringResource(R.string.ui_instruction_optional)) },
                        placeholder = { Text(stringResource(R.string.ui_for_example_summarize_this_and_list_the_next_steps)) },
                        enabled = canEdit(),
                        minLines = 2,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                errorMessage?.let { Text(it.localized(), color = MaterialTheme.colorScheme.error, fontSize = 14.sp) }
                if (imageWarning != null && imageWarning != errorMessage) {
                    Text(imageWarning.localized(), color = MaterialTheme.colorScheme.tertiary, fontSize = 14.sp)
                }
                if (instructionWarning != null && instructionWarning != errorMessage) {
                    Text(instructionWarning.localized(), color = MaterialTheme.colorScheme.tertiary, fontSize = 14.sp)
                }

                if (phase == ShareSheetPhase.LOADING && preview.isEmpty) {
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
                        Text(stringResource(R.string.ui_reading_shared_content), color = secondaryTint)
                    }
                }
            }
            HorizontalDivider()
            if (consent == null) ShareAction(
                failed = phase == ShareSheetPhase.FAILED,
                retryDelivery = pendingDelivery != null,
                canSend = canSend,
                onRetry = { retry() },
                onSend = ::send,
            )
        }
    }

    if (choosingComputer && canChooseComputer()) {
        AlertDialog(
            onDismissRequest = { choosingComputer = false },
            title = { Text(stringResource(R.string.ui_computer)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    computers.forEach { computer ->
                        TextButton(
                            onClick = {
                                choosingComputer = false
                                if (!canChooseComputer() || computer.id == selectedComputerId) return@TextButton
                                phase = ShareSheetPhase.LOADING
                                scope.launch {
                                    try {
                                        connect(computer.id)
                                        phase = ShareSheetPhase.READY
                                    } catch (error: CancellationException) {
                                        throw error
                                    } catch (error: Throwable) {
                                        fail(error, preservePrepared = false)
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.fillMaxWidth()) {
                                Text(computer.name)
                                Text(computer.routeLabel.localized(), fontSize = 12.sp, color = secondaryTint)
                            }
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { choosingComputer = false }) { Text(stringResource(R.string.ui_cancel)) } },
        )
    }

    if (choosingDestination && canEdit()) {
        AlertDialog(
            onDismissRequest = { choosingDestination = false },
            title = { Text(stringResource(R.string.ui_send_to_38)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    destinations.forEach { destination ->
                        TextButton(
                            onClick = {
                                if (!canEdit()) return@TextButton
                                selectedDestinationId = destination.id
                                choosingDestination = false
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.fillMaxWidth()) {
                                Text(destination.name)
                                Text(destination.subtitle.localized(), fontSize = 12.sp, color = secondaryTint)
                            }
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { choosingDestination = false }) { Text(stringResource(R.string.ui_cancel)) } },
        )
    }
}

private fun headerSubtitle(phase: ShareSheetPhase): Int = when (phase) {
    ShareSheetPhase.LOADING -> R.string.ui_share_loading
    ShareSheetPhase.READY -> R.string.ui_share_ready
    ShareSheetPhase.SENDING -> R.string.ui_share_sending
    ShareSheetPhase.SENT -> R.string.ui_share_sent
    ShareSheetPhase.FAILED -> R.string.ui_share_failed
}

@Composable
internal fun ShareConsentPrompt(mobileAccount: Boolean, onCancel: () -> Unit, onAllow: () -> Unit) {
    Text(stringResource(if (mobileAccount) R.string.startupbot_chat_disclosure else R.string.startupbot_paired_examples))
    Button(onClick = onAllow, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        Text(stringResource(R.string.startupbot_sharing), textAlign = TextAlign.Center)
    }
    TextButton(onClick = onCancel, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.ui_not_now))
    }
}

@Composable
internal fun ShareAction(
    failed: Boolean,
    retryDelivery: Boolean,
    canSend: Boolean,
    onRetry: () -> Unit,
    onSend: () -> Unit,
) {
    val action = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp).heightIn(min = 48.dp)
    if (failed) {
        TextButton(onClick = onRetry, modifier = action) {
            val label = if (retryDelivery) R.string.ui_retry_send else R.string.ui_try_again
            Text(stringResource(label), textAlign = TextAlign.Center)
        }
    } else {
        Button(onClick = onSend, enabled = canSend, modifier = action) {
            Text(stringResource(R.string.ui_send), textAlign = TextAlign.Center)
        }
    }
}
