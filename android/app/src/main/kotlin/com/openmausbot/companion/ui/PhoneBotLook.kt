package com.openmausbot.companion.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.media.ExifInterface
import android.util.AtomicFile
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.avatar.AvatarImagePicker
import com.openmausbot.companion.avatar.AvatarImageStore
import com.openmausbot.companion.avatar.AvatarImageRules
import com.openmausbot.companion.avatar.PreparedAvatar
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Session
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class PhoneBotLook(val mascot: String? = null, val image: Bitmap? = null)
internal data class BotLookOwner(val account: String, val agent: String, val epoch: Long)

private fun Session.botLookOwner(bot: Bot): BotLookOwner? {
    val account = connection.value?.takeIf { it.isMobileAccount } ?: return null
    if (status.value == Session.Status.Unauthorized || status.value == Session.Status.Unpaired) return null
    val current = state.value.bot(bot.id) ?: return null
    if (current.chiefOfStaff != false || current.hidden == true) return null
    return BotLookOwner(account.id, current.id, clientEpoch.value)
}

internal object PhoneBotLooks {
    val version = MutableStateFlow(0L)
    private fun key(value: String) = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

    private fun folder(context: Context, account: String) = File(context.noBackupFilesDir, "bot-looks/" + key(account))
    private fun file(context: Context, owner: BotLookOwner) = AtomicFile(File(folder(context, owner.account), key(owner.agent)))

    @Synchronized
    fun forget(context: Context, account: String) {
        folder(context, account).deleteRecursively()
        version.update { it + 1 }
    }

    @Synchronized
    fun save(context: Context, owner: BotLookOwner, data: ByteArray?, current: () -> Boolean) {
        if (!current()) return
        val file = file(context, owner)
        if (data == null) file.delete() else {
            require(data.size in 1..1_000_000)
            val output = file.startWrite()
            try {
                output.write(data)
                file.finishWrite(output)
            } catch (failure: Exception) {
                file.failWrite(output)
                throw failure
            }
        }
        version.update { it + 1 }
    }

    @Synchronized
    private fun bytes(context: Context, owner: BotLookOwner): ByteArray? {
        val file = file(context, owner)
        if (!file.baseFile.exists()) return null
        return file.readFully()
    }

    fun read(context: Context, owner: BotLookOwner): PhoneBotLook? {
        val data = bytes(context, owner) ?: return null
        if (data.size <= 128) {
            val id = data.decodeToString()
            if (AnimalCatalog.contains(context, id)) return PhoneBotLook(mascot = id)
        }
        return AvatarImageStore.decodeBounded(data, 384)?.let { PhoneBotLook(image = it) }
    }

    fun portrait(data: ByteArray): ByteArray {
        require(data.size in 1..AvatarImageRules.MAX_BYTES)
        val source = requireNotNull(AvatarImageStore.decodeBounded(data, 384))
        val orientation = runCatching { data.inputStream().use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1) } }.getOrDefault(1)
        val transform = Matrix().apply {
            when (orientation) {
                3, 4 -> setRotate(180f)
                5, 6 -> setRotate(90f)
                7, 8 -> setRotate(270f)
            }
            if (orientation in listOf(2, 4, 5, 7)) postScale(-1f, 1f)
        }
        val image = Bitmap.createBitmap(source, 0, 0, source.width, source.height, transform, true)
        return ByteArrayOutputStream().use { output ->
            check(image.compress(Bitmap.CompressFormat.JPEG, 88, output))
            output.toByteArray()
        }
    }
}

@Composable
internal fun phoneBotLookOwner(bot: Bot): BotLookOwner? {
    val session = LocalCompanion.current.session
    val account by session.connection.collectAsState()
    if (account?.isMobileAccount != true || bot.chiefOfStaff != false || bot.hidden == true) return null
    val status by session.status.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val state by session.state.collectAsState()
    val current = state.bot(bot.id) ?: return null
    return remember(account, epoch, status, current.id, current.chiefOfStaff, current.hidden) { session.botLookOwner(current) }
}

@Composable
internal fun phoneBotLook(owner: BotLookOwner?): PhoneBotLook? {
    if (owner == null) return null
    val context = LocalContext.current.applicationContext
    val version by PhoneBotLooks.version.collectAsState()
    return key(owner, version) {
        val value by produceState<PhoneBotLook?>(null) {
            value = withContext(Dispatchers.IO) { runCatching { PhoneBotLooks.read(context, owner) }.getOrNull() }
        }
        value
    }
}

@Composable
internal fun PhoneBotLookEditor(bot: Bot, owner: BotLookOwner, saving: Boolean, onSaving: (Boolean) -> Unit) {
    val context = LocalContext.current.applicationContext
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val look = phoneBotLook(owner)
    var failed by remember { mutableStateOf(false) }
    var tooLarge by remember { mutableStateOf(false) }
    fun save(make: suspend () -> ByteArray?) {
        if (saving || session.botLookOwner(bot) != owner) return
        onSaving(true)
        failed = false
        tooLarge = false
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val data = make()
                    PhoneBotLooks.save(context, owner, data) { session.botLookOwner(bot) == owner }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                failed = true
                tooLarge = error.message == AvatarImageRules.SIZE_ERROR
            }
            finally { onSaving(false) }
        }
    }
    val pick = rememberLauncherForActivityResult(remember { AvatarImagePicker.contract() }) { uri ->
        if (uri != null) save {
            when (val input = AvatarImagePicker.read(context.contentResolver, uri, localPortrait = true)) {
                is PreparedAvatar.Rejected -> throw IllegalArgumentException(input.message)
                is PreparedAvatar.Ready -> PhoneBotLooks.portrait(input.data)
            }
        }
    }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(stringResource(R.string.ui_avatar), style = MaterialTheme.typography.titleMedium)
        BotAvatar(bot = bot, size = 96.dp, animated = false, contentDescription = stringResource(R.string.ui_avatar_96, bot.name))
        AnimalSelector(if (look?.image != null) null else look?.mascot ?: bot.mascotBody, !saving) { id ->
            save { require(AnimalCatalog.contains(context, id)); id.toByteArray() }
        }
        if (saving) LinearProgressIndicator(Modifier.fillMaxWidth())
        TextButton(enabled = !saving, onClick = {
            if (session.botLookOwner(bot) == owner) {
                try { pick.launch(AvatarImagePicker.request()) }
                catch (_: android.content.ActivityNotFoundException) { failed = true }
            }
        }) {
            Text(stringResource(R.string.reading_photo))
        }
        if (look != null) TextButton(enabled = !saving, onClick = { save { null } }) { Text(stringResource(R.string.reading_default)) }
        if (failed) Text(stringResource(R.string.reading_error) + if (tooLarge) " (≤ 10 MB)" else "", color = MaterialTheme.colorScheme.error)
    }
}
