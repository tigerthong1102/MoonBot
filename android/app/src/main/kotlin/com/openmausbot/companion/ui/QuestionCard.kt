// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.AskQuestion
import com.openmausbot.companion.core.AskQuestionAnswer
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.QuestionSelections
import kotlinx.coroutines.launch

@Composable
internal fun QuestionCardView(chat: Chat, message: Message, haptics: Haptics) {
    val card = message.card ?: return
    val questions = card.questions
    if (questions.isEmpty()) return
    val request = card.questionRequest
    val session = LocalCompanion.current.session
    val epoch by session.clientEpoch.collectAsState()
    val key = QuestionSelections.Key(epoch, chat.threadId, message.id, message.at)
    val mayAnswer = requireChatSharing(session, key, chat)
    if (!card.isPending || request?.version != 1) SideEffect { session.questionSelections.clear(key) }
    if (request?.version != 1) {
        Text(stringResource(R.string.ui_this_question_format_is_not_supported_open_it_on_your_computer))
        return
    }

    val scope = rememberCoroutineScope()
    val picked = remember(key, card.requestId, request, card.isPending) {
        mutableStateMapOf<Int, Set<String>>().apply {
            if (card.isPending) putAll(session.questionSelections.restore(key, card.requestId, request))
        }
    }
    val custom = remember(key, card.requestId, request, card.isPending) { mutableStateMapOf<Int, String>() }
    val other = remember(key, card.requestId, request, card.isPending) { mutableStateMapOf<Int, Boolean>() }
    var active by remember(key, card.requestId, request, card.isPending) {
        mutableStateOf(questions.indices.firstOrNull { picked[it].isNullOrEmpty() } ?: 0)
    }
    var answering by remember(key, card.requestId, request, card.isPending) { mutableStateOf(false) }
    var sent by remember(key, card.requestId, request, card.isPending) { mutableStateOf<String?>(null) }

    fun answersFor(position: Int): List<String> {
        val chosen = picked[position].orEmpty().sorted().toMutableList()
        if (questions[position].allowsCustom && other[position] == true) {
            custom[position]?.trim()?.takeIf { it.isNotEmpty() }?.let(chosen::add)
        }
        return chosen
    }

    val index = active.coerceIn(0, questions.lastIndex)
    val current = questions[index]
    val answeredCount = questions.indices.count { answersFor(it).isNotEmpty() }
    val complete = answeredCount == questions.size && custom.values.all { it.length <= 2_000 }
    val settled = !card.isPending || sent != null
    fun rememberChoices() {
        if (session.clientEpoch.value == epoch && !settled && !answering) {
            session.questionSelections.remember(key, card.requestId, request, picked)
        }
    }

    fun choose(label: String) {
        if (settled || answering) return
        if (current.allowsMultiple) {
            val chosen = picked[index].orEmpty()
            picked[index] = if (label in chosen) chosen - label else chosen + label
            rememberChoices()
            return
        }
        picked[index] = setOf(label)
        rememberChoices()
        other[index] = false
        questions.indices
            .firstOrNull { it != index && answersFor(it).isEmpty() }
            ?.let { active = it }
    }

    fun toggleOther() {
        if (settled || answering || !current.allowsCustom) return
        if (other[index] == true) {
            other[index] = false
            return
        }
        other[index] = true
        if (!current.allowsMultiple) picked[index] = emptySet()
        rememberChoices()
    }

    fun send() {
        val requestId = card.requestId
        if (session.clientEpoch.value != epoch || settled || answering || !complete || requestId == null) return
        val answer = AskQuestionAnswer.format(questions, questions.indices.map(::answersFor))
        if (answer.isEmpty() || !mayAnswer()) return
        answering = true
        scope.launch {
            // A question only ever answers with text; the harness rejects an
            // allow/deny on one, so this never takes the permission path.
            val accepted = session.answerQuestion(
                threadId = chat.threadId,
                card = card,
                answer = answer,
            )
            if (accepted) {
                session.questionSelections.clear(key)
                sent = answer
            }
            answering = false
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(secondaryTint.copy(alpha = 0.13f), RoundedCornerShape(22.dp))
            .then(
                if (settled) {
                    Modifier
                } else {
                    Modifier.border(1.5.dp, MaterialTheme.colorScheme.primary, RoundedCornerShape(22.dp))
                },
            )
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.ui_has_a_question, chat.name),
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
            )
            if (questions.size > 1 && !settled) {
                Text(stringResource(R.string.ui_of, answeredCount, questions.size), fontSize = 12.sp, color = secondaryTint)
            }
        }

        if (QuestionCardRules.agentComposed(message)) {
            Text(stringResource(R.string.ui_agent_composed_question), fontSize = 12.sp, color = secondaryTint)
        }

        if (questions.size > 1) {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                questions.forEachIndexed { position, question ->
                    val chosen = position == index
                    Row(
                        modifier = Modifier
                            .background(
                                if (chosen) secondaryTint.copy(alpha = 0.22f) else Color.Transparent,
                                RoundedCornerShape(14.dp),
                            )
                            .clickable(enabled = !settled) {
                                haptics.play(TactileAction.CHOOSE_APPROVAL)
                                active = position
                            }
                            .padding(horizontal = 10.dp, vertical = 5.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (answersFor(position).isNotEmpty()) {
                            Icon(
                                imageVector = Icons.Filled.Check,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(12.dp),
                            )
                        }
                        Text(
                            question.tabLabel(position + 1),
                            fontSize = 13.sp,
                            fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal,
                            color = if (chosen) MaterialTheme.colorScheme.onSurface else secondaryTint,
                        )
                    }
                }
            }
        }

        SelectionContainer {
            Text(current.question, fontSize = 15.sp)
        }

        if (settled) {
            val answer = card.answeredText ?: sent
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Icon(
                    imageVector = Icons.Filled.Check,
                    contentDescription = null,
                    tint = secondaryTint,
                    modifier = Modifier.size(16.dp),
                )
                SelectionContainer {
                    Text(
                        answer?.let(AskQuestionAnswer::withoutPreamble) ?: stringResource(R.string.ui_answered),
                        fontSize = 14.sp,
                        color = secondaryTint,
                    )
                }
            }
            return@Column
        }

        if (current.allowsMultiple) {
            Text(stringResource(R.string.ui_choose_all_that_apply), fontSize = 12.sp, color = secondaryTint)
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(secondaryTint.copy(alpha = 0.10f), RoundedCornerShape(14.dp)),
        ) {
            current.options.forEachIndexed { position, option ->
                if (position > 0) HorizontalDivider()
                ChoiceRow(
                    label = option.label,
                    detail = option.detail,
                    checked = option.label in picked[index].orEmpty(),
                    multi = current.allowsMultiple,
                    enabled = !answering,
                ) {
                    haptics.play(TactileAction.CHOOSE_APPROVAL)
                    choose(option.label)
                }
            }
            if (current.allowsCustom) {
            if (current.options.isNotEmpty()) HorizontalDivider()
            ChoiceRow(
                label = stringResource(R.string.ui_other),
                detail = null,
                checked = other[index] == true,
                multi = current.allowsMultiple,
                enabled = !answering,
            ) {
                haptics.play(TactileAction.CHOOSE_APPROVAL)
                toggleOther()
            }
            if (other[index] == true) {
                HorizontalDivider()
                OutlinedTextField(
                    value = custom[index].orEmpty(),
                    onValueChange = { custom[index] = it },
                    isError = (custom[index]?.length ?: 0) > 2_000,
                    supportingText = { Text("${custom[index]?.length ?: 0}/2000") },
                    placeholder = { Text(stringResource(R.string.ui_type_your_own_answer)) },
                    singleLine = false,
                    maxLines = 4,
                    enabled = !answering,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(10.dp),
                )
            }
            }
        }

        Button(
            onClick = ::send,
            enabled = complete && !answering,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (questions.size > 1) stringResource(R.string.ui_submit_answers) else stringResource(R.string.ui_submit_answer))
        }
    }
}

@Composable
private fun ChoiceRow(
    label: String,
    detail: String?,
    checked: Boolean,
    multi: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Marker(checked = checked, multi = multi)
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(label, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            if (!detail.isNullOrEmpty()) {
                Text(detail, fontSize = 13.sp, color = secondaryTint)
            }
        }
    }
}

internal object QuestionCardRules {
    fun drawsQuestionCard(message: Message): Boolean =
        message.kind == Message.Kind.OPTIONS && message.card?.questions?.isNotEmpty() == true

    fun tabLabels(questions: List<AskQuestion>): List<String> =
        questions.mapIndexed { index, question -> question.tabLabel(index + 1) }

    fun agentComposed(message: Message): Boolean =
        message.card?.questionRequest?.origin == "output"
}

@Composable
private fun Marker(checked: Boolean, multi: Boolean) {
    val accent = MaterialTheme.colorScheme.primary
    val shape = if (multi) RoundedCornerShape(5.dp) else CircleShape
    Box(
        modifier = Modifier
            .size(20.dp)
            .then(
                if (checked) {
                    Modifier.background(accent, shape)
                } else {
                    Modifier.border(1.5.dp, secondaryTint, shape)
                },
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (!checked) return@Box
        if (multi) {
            Icon(
                imageVector = Icons.Filled.Check,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier.size(14.dp),
            )
        } else {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .background(MaterialTheme.colorScheme.onPrimary, CircleShape),
            )
        }
    }
}
