package com.openmausbot.companion.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ModelSelection

internal fun Chat.consentModel(): ModelSelection? =
    (this as? Chat.BotChat)?.bot?.tasks?.singleOrNull { it.threadId == threadId }?.modelSelection

internal fun confirmedRecipient(selection: ModelSelection?): String? = when (selection?.instanceId) {
    "openai-direct", "openai-personal" -> "OpenAI"
    "startupbot-text" -> {
        // Only render a known brand. Never interpolate model IDs, profile names or arbitrary endpoint strings.
        val slug = selection.model.takeIf { it.matches(Regex("[a-z0-9-]+/[A-Za-z0-9._:-]+")) }.orEmpty()
        val brand = when (slug.substringBefore('/')) {
            "openai" -> "OpenAI"
            "anthropic" -> if (slug.startsWith("anthropic/claude-")) "Claude" else "Anthropic"
            "deepseek" -> "DeepSeek"
            "google" -> if (slug.startsWith("google/gemini-")) "Gemini" else "Google"
            "x-ai" -> if (slug.startsWith("x-ai/grok-")) "Grok" else "xAI"
            "moonshotai" -> "Kimi"
            "qwen" -> "Qwen"
            "minimax" -> "MiniMax"
            "mistralai" -> "Mistral AI"
            "meta-llama" -> "Meta"
            else -> null
        }
        if (brand == null) "OpenRouter" else "$brand · OpenRouter"
    }
    else -> null
}

@Composable
internal fun requireChatSharing(session: Session, target: Any, chat: Chat? = null): () -> Boolean {
    val epoch by session.clientEpoch.collectAsState()
    val connection by session.connection.collectAsState()
    val owner = connection?.id
    val revision = epoch
    val route = chat?.consentModel()
    var showPrivacy by remember(session, target, owner, revision, route) { mutableStateOf(false) }
    fun current() = owner != null && session.clientEpoch.value == revision && session.connection.value?.id == owner
    if (showPrivacy) {
        val labels by session.providerRecipients.collectAsState()
        val personal = connection?.isMobileAccount == true
        val recipient = if (personal) confirmedRecipient(route) else route?.let { labels[it.instanceId to it.model] }
        val disclosure = when {
            recipient == null -> null
            personal -> stringResource(R.string.startupbot_chat_recipient, recipient)
            else -> recipient
        }
        PrivacyDialog(fromComposer = true, canChangeSharing = ::current, directDisclosure = disclosure) { showPrivacy = false }
    }
    return {
        val allowed = current() && owner != null && session.mobileSharing.permitsStep(owner, session.mobileSharing.choice.value)
        if (!allowed && current()) showPrivacy = true
        allowed
    }
}
