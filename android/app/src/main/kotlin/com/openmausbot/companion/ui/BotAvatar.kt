// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.avatar.AvatarImageRules
import com.openmausbot.companion.core.AvatarCrop
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.Connection
import java.nio.ByteBuffer
import java.security.MessageDigest

// Avatar attachment requests are authenticated to the paired computer.
@Composable
internal fun BotAvatar(
    bot: Bot,
    size: Dp,
    state: MausState = MausState.IDLE,
    animated: Boolean = true,
    contentDescription: String? = null,
    modifier: Modifier = Modifier,
) {
    val isChief = bot.chiefOfStaff == true && bot.hidden != true && bot.section.isNullOrBlank()
    val selected = LocalAccountIcons.current?.mascot?.takeIf { isChief }
    val custom = phoneBotLook(phoneBotLookOwner(bot))
    val crop = if (selected != null) AvatarCrop.MASCOT else bot.avatarCrop ?: AvatarCrop.MASCOT
    val path = bot.avatarUrl
    val store = LocalCompanion.current.avatars

    val session = LocalCompanion.current.session
    val identity = if (path != null && crop != AvatarCrop.MASCOT) {
        val epoch by session.clientEpoch.collectAsState()
        val status by session.status.collectAsState()
        remember(epoch, status, bot.id, path, crop) { session.avatarCacheKey(bot) }
    } else null
    var image by remember(identity) { mutableStateOf<Bitmap?>(null) }
    var failed by remember(identity) { mutableStateOf(false) }

    LaunchedEffect(identity) {
        if (identity == null || session.avatarCacheKey(bot) != identity) return@LaunchedEffect
        val decoded = store.bitmapFor(bot)
        if (session.avatarCacheKey(bot) != identity) return@LaunchedEffect
        if (decoded == null) {
            failed = true
            return@LaunchedEffect
        }
        image = decoded
    }

    val named = if (contentDescription == null) {
        modifier
    } else {
        modifier.semantics { this.contentDescription = contentDescription }
    }

    val painted = image?.takeIf { identity != null && session.avatarCacheKey(bot) == identity }
    if (custom?.image != null) {
        Image(bitmap = custom.image.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Crop,
            modifier = named.size(size).clip(androidx.compose.foundation.shape.CircleShape))
    } else if (custom?.mascot == null && painted != null && AvatarImageRules.usesImage(crop, path, failed)) {
        val bitmap = remember(painted) { painted.asImageBitmap() }
        Image(
            bitmap = bitmap,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = named.size(size).clip(BotAvatarRules.shape(crop, size)),
        )
    } else {
        val body = selected ?: custom?.mascot ?: bot.mascotBody
        val fallback = if (isChief && body == null) {
            val connection by session.connection.collectAsState()
            remember(connection, bot.id) { connection?.let { BotAvatarRules.defaultChief(it, bot.id) } }
        } else null
        MausAvatar(
            color = bot.color,
            bodyId = body ?: fallback,
            size = size,
            state = state,
            animated = animated,
            modifier = named,
        )
    }
}

@Composable
internal fun ChatAvatar(
    chat: Chat,
    size: Dp,
    state: MausState = MausState.IDLE,
    animated: Boolean = true,
    contentDescription: String? = null,
    modifier: Modifier = Modifier,
) {
    when (chat) {
        is Chat.BotChat -> BotAvatar(
            bot = chat.bot,
            size = size,
            state = state,
            animated = animated,
            contentDescription = contentDescription,
            modifier = modifier,
        )
        is Chat.RoomChat -> MausAvatar(
            color = "blue",
            size = size,
            state = state,
            animated = animated,
            modifier = modifier,
        )
    }
}

internal object BotAvatarRules {
    private val chiefAnimals = listOf(
        "animal-cat", "animal-fox", "animal-panda", "animal-tiger", "animal-rabbit", "animal-owl",
        "animal-dog", "animal-bear", "animal-dragon", "animal-lion", "animal-koala", "animal-otter",
    )

    fun defaultChief(connection: Connection, botId: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
        fun identity(vararg parts: String): String {
            val scope = parts.joinToString("") { it.toByteArray().size.toString() + ":" + it }
            return digest.digest(scope.toByteArray()).joinToString("") { "%02x".format(it) }
        }
        val pairing = if (connection.isMobileAccount) "" else connection.localPairingId ?: connection.companionDeviceId.orEmpty()
        val account = identity("chief-avatar-v1", connection.id, connection.serverEnvironmentId.orEmpty(), pairing)
        val hash = digest.digest(("chief.avatar." + account + identity(botId)).toByteArray())
        val index = ByteBuffer.wrap(hash).int.toUInt() % chiefAnimals.size.toUInt()
        return chiefAnimals[index.toInt()]
    }

    fun identity(avatarUrl: String?, crop: AvatarCrop): String =
        "${avatarUrl.orEmpty()}|${crop.name.lowercase()}"

    fun shape(crop: AvatarCrop, size: Dp): Shape = when (crop) {
        AvatarCrop.CIRCLE -> CircleShape
        AvatarCrop.ROUNDED -> RoundedCornerShape(
            AvatarImageRules.roundedCornerRadius(size.value).dp,
        )
        AvatarCrop.SQUARE, AvatarCrop.MASCOT -> RectangleShape
    }
}
