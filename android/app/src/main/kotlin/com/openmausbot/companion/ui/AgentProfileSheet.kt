// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.ProductAnalytics

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.avatar.AvatarImagePicker
import com.openmausbot.companion.avatar.AvatarImageRules
import com.openmausbot.companion.avatar.PreparedAvatar
import com.openmausbot.companion.core.AvatarCrop
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotProfilePatch
import com.openmausbot.companion.core.ConfigStatus
import com.openmausbot.companion.core.Instance
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.Voice
import com.openmausbot.companion.core.VoiceProvider
import com.openmausbot.companion.core.forTask
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentProfileSheet(bot: Bot, modelOnly: Boolean = false, councilDefault: Boolean = false, onDismiss: () -> Unit, onOpenOverview: (String) -> Unit) {
    androidx.compose.runtime.LaunchedEffect(Unit) { ProductAnalytics.log(ProductAnalytics.Event.Agent) }
    val environment = LocalCompanion.current
    val session = environment.session
    val state by session.state.collectAsState()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val player = environment.voicePreview

    val connection by session.connection.collectAsState()
    val paired = connection?.isMobileAccount == false
    val canEditDefault = connection?.canAdministerComputer == true
    var editsBotDefault by rememberSaveable(bot.id, councilDefault) { mutableStateOf(councilDefault) }
    val opened = remember(bot.id, councilDefault) { if (councilDefault) bot else bot.forTask(bot.threadId) ?: bot }
    val current = state.bot(opened.id) ?: opened
    val currentTask = if (editsBotDefault) current else current.forTask(opened.threadId)

    var form by rememberSaveable(stateSaver = ProfileFormSaver) {
        mutableStateOf(ProfileForm.of(opened))
    }
    var baseline by rememberSaveable(stateSaver = ProfileFormSaver) {
        mutableStateOf(ProfileForm.of(opened))
    }
    var prompt by rememberSaveable { mutableStateOf("") }
    var voices by remember { mutableStateOf<List<Voice>>(emptyList()) }
    var config by remember { mutableStateOf<ConfigStatus?>(null) }
    var busy by remember { mutableStateOf(false) }
    var switchingEngine by remember { mutableStateOf(false) }

    var instances by remember { mutableStateOf<List<Instance>>(emptyList()) }
    var modelsLoaded by remember { mutableStateOf(false) }
    var savedModel by remember(opened.id, opened.threadId, editsBotDefault) {
        mutableStateOf(currentTask?.modelSelection ?: opened.modelSelection)
    }
    var selectedInstanceId by rememberSaveable { mutableStateOf(opened.modelSelection.instanceId) }
    var selectedModelId by rememberSaveable { mutableStateOf(opened.modelSelection.model) }
    var selectedEffort by rememberSaveable { mutableStateOf((opened.modelSelection.variant ?: opened.modelSelection.effort).orEmpty()) }
    val selectedInstance = instances.firstOrNull { it.instanceId == selectedInstanceId }
    val modelDraft = ModelRules.selection(selectedInstance, selectedInstanceId, selectedModelId, selectedEffort.ifEmpty { null })

    fun liveBot(): Bot = session.state.value.bot(opened.id) ?: opened

    fun showModel(selection: ModelSelection) {
        selectedInstanceId = selection.instanceId
        selectedModelId = selection.model
        selectedEffort = (selection.variant ?: selection.effort).orEmpty()
    }

    LaunchedEffect(modelOnly) {
        if (modelOnly) {
            instances = session.modelInstances()
            modelsLoaded = true
            return@LaunchedEffect
        }
        val loaded = coroutineScope {
            val status = async { session.configStatus() }
            val options = async { session.voiceOptions() }
            val catalog = async { session.modelInstances() }
            Triple(status.await(), options.await(), catalog.await())
        }
        config = loaded.first
        voices = loaded.second
        instances = loaded.third
        modelsLoaded = true
        form = ProfileRules.applyLoadedConfig(form, loaded.first)
    }

    DisposableEffect(lifecycleOwner) {
        player.bind(lifecycleOwner)
        onDispose { player.unbind(lifecycleOwner) }
    }
    LaunchedEffect(Unit) {
        player.playbackErrors.collect { session.actionError = it }
    }

    val pickImage = rememberLauncherForActivityResult(
        remember { AvatarImagePicker.contract() },
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            busy = true
            try {
                when (val prepared = AvatarImagePicker.read(context.contentResolver, uri)) {
                    is PreparedAvatar.Rejected -> session.actionError = prepared.message
                    is PreparedAvatar.Ready -> {
                        val intended = AvatarImageRules.intendedUploadCrop(form.crop)
                        val updated = session.uploadAvatar(
                            data = prepared.data,
                            mime = prepared.mime,
                            forBot = liveBot(),
                            crop = intended,
                        )
                        if (updated != null) {
                            val crop = updated.avatarCrop ?: intended
                            form = form.copy(crop = crop)
                            baseline = baseline.copy(crop = crop)
                        }
                    }
                }
            } finally {
                busy = false
            }
        }
    }

    val owner = if (modelOnly) phoneBotLookOwner(current) else null
    var savingPortrait by remember(owner) { mutableStateOf(false) }
    val blockClose by androidx.compose.runtime.rememberUpdatedState(savingPortrait)
    val sheetState = rememberModalBottomSheetState(
        skipPartiallyExpanded = true,
        confirmValueChange = { !blockClose || it != androidx.compose.material3.SheetValue.Hidden },
    )
    ModalBottomSheet(onDismissRequest = { if (!savingPortrait) onDismiss() }, sheetState = sheetState) {
        Box {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .padding(bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
                    androidx.compose.material3.IconButton(
                        onClick = onDismiss,
                        enabled = !savingPortrait,
                        modifier = Modifier.align(Alignment.CenterStart),
                    ) { CompactGlyph(R.string.ui_close) }
                    Text(
                        text = if (councilDefault && current.name.isNotBlank()) {
                            listOfNotNull(current.name, directoryBotQualifiers(state.bots)[current.id]).joinToString(" · ")
                        } else stringResource(if (modelOnly && owner == null) R.string.ui_model else R.string.ui_bot_settings),
                        fontSize = if (councilDefault) CompanionType.content else CompanionType.title,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.align(Alignment.Center).padding(horizontal = MIN_TOUCH_TARGET),
                    )
                }

                if (!modelOnly) FormSection(header = null) {
                    ActionRow(
                        text = stringResource(R.string.ui_what_this_bot_does),
                        icon = Icons.Filled.Info,
                        onClick = { onOpenOverview(bot.id) },
                    )
                }

                FormSection(header = stringResource(if (councilDefault) R.string.ui_agent else R.string.ui_model), footer = if (modelOnly) null else ModelRules.FOOTER) {
                    val instanceChoices = ModelRules.instanceChoices(instances, savedModel)
                    if (!modelsLoaded) {
                        Row(
                            modifier = Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(if (modelOnly) stringResource(R.string.chat_models_loading) else ModelRules.LOADING, fontSize = CompanionType.content, modifier = Modifier.weight(1f))
                            CircularProgressIndicator(modifier = Modifier.size(20.dp))
                        }
                    } else if (instanceChoices.isEmpty()) {
                        IconNote(text = if (modelOnly) stringResource(R.string.chat_models_unavailable) else ModelRules.NONE_AVAILABLE, icon = Icons.Filled.Warning)
                    } else {
                        val providerRows = buildList {
                            if (ModelRules.providerMissing(instances, selectedInstanceId)) {
                                add(
                                    VoiceChoice(
                                        id = selectedInstanceId,
                                        label = ModelRules.CURRENT_PROVIDER_UNAVAILABLE,
                                        detail = null,
                                        enabled = false,
                                    ),
                                )
                            }
                            instanceChoices.forEach {
                                add(
                                    VoiceChoice(
                                        id = it.instanceId,
                                        label = ModelRules.instanceLabel(it),
                                        detail = null,
                                        enabled = ModelRules.providerSelectable(it),
                                    ),
                                )
                            }
                        }
                        if (canEditDefault && !councilDefault) {
                            ChoicePicker(
                                label = stringResource(R.string.ui_model),
                                choices = listOf(
                                    VoiceChoice(id = "chat", label = stringResource(R.string.ui_chat), detail = null, enabled = !busy),
                                    VoiceChoice(id = "agent", label = stringResource(R.string.ui_agent), detail = null, enabled = !busy),
                                ),
                                selected = if (editsBotDefault) "agent" else "chat",
                                onSelect = { scopeId ->
                                    if (!busy && editsBotDefault != (scopeId == "agent")) {
                                        val profile = liveBot()
                                        val target = if (scopeId == "agent") profile else profile.forTask(opened.threadId)
                                        if (target != null) {
                                            editsBotDefault = scopeId == "agent"
                                            savedModel = target.modelSelection
                                            showModel(savedModel)
                                        }
                                    }
                                },
                            )
                        }
                        if (paired) ChoicePicker(
                            label = stringResource(R.string.ui_provider),
                            choices = providerRows,
                            selected = selectedInstanceId,
                            onSelect = { id ->
                                val instance = instances.firstOrNull { it.instanceId == id }
                                if (instance != null) showModel(ModelRules.defaultsFor(instance, savedModel))
                            },
                        )
                        val modelChoices = ModelRules.modelChoices(selectedInstance, selectedModelId)
                        val modelEnabled = ModelRules.providerSelectable(selectedInstance)
                        val available = ModelRules.offeredModels(selectedInstance)
                        val guide = rememberModelGuidance(selectedInstance)
                        SearchableModelPicker(
                            choices = modelChoices, available = available, selected = selectedModelId, enabled = modelEnabled,
                            details = { id -> guide.detail(selectedInstance, id) },
                            onSelect = { id ->
                                selectedEffort = ModelRules.levelAfterPick(selectedInstance, id, modelDraft).orEmpty()
                                selectedModelId = id
                            },
                        )
                        val effortLevels = ModelRules.effortLevels(selectedInstance, selectedModelId)
                        if (effortLevels.isNotEmpty()) {
                            ChoicePicker(
                                label = stringResource(R.string.ui_reasoning_effort),
                                choices = buildList {
                                    add(VoiceChoice(id = "", label = ModelRules.DEFAULT_EFFORT_LABEL, detail = null, enabled = true))
                                    effortLevels.forEach {
                                        add(VoiceChoice(id = it, label = when (it) {
                                            "low" -> stringResource(R.string.guide_effort_low)
                                            "medium" -> stringResource(R.string.guide_effort_medium)
                                            "high" -> stringResource(R.string.guide_effort_high)
                                            else -> ModelRules.effortLabel(it)
                                        }, detail = null, enabled = true))
                                    }
                                },
                                selected = selectedEffort,
                                onSelect = { selectedEffort = it },
                            )
                        }
                        ModelRules.note(currentTask?.busy, selectedInstance)?.let { note ->
                            IconNote(text = if (modelOnly && currentTask?.busy == true) stringResource(R.string.chat_models_busy) else note, icon = Icons.Filled.Info)
                        }
                        ActionRow(
                            text = stringResource(R.string.ui_apply_model),
                            icon = Icons.Filled.Check,
                            enabled = !busy && (!editsBotDefault || canEditDefault) && currentTask != null && ModelRules.canApply(
                                loaded = modelsLoaded,
                                botBusy = currentTask?.busy,
                                instance = selectedInstance,
                                draft = modelDraft,
                                saved = savedModel,
                            ),
                            onClick = {
                                scope.launch {
                                    busy = true
                                    try {
                                        val target = if (editsBotDefault) opened else liveBot().forTask(opened.threadId) ?: return@launch
                                        val updated = session.updateModel(modelDraft, target, botDefault = editsBotDefault)
                                        if (updated != null) {
                                            savedModel = updated.modelSelection
                                            showModel(updated.modelSelection)
                                        }
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                        )
                    }
                }

                if (modelOnly) {
                    if (owner != null) key(owner) { PhoneBotLookEditor(current, owner, savingPortrait) { savingPortrait = it } }
                    return@Column
                }

                FormSection(header = stringResource(R.string.ui_avatar), footer = ProfileRules.AVATAR_FOOTER) {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        BotAvatar(
                            bot = current,
                            size = 112.dp,
                            state = MausState.HAPPY,
                            contentDescription = stringResource(R.string.ui_avatar_96, current.name),
                        )
                    }

                    AnimalSelector(
                        selected = current.mascotBody.takeIf { current.avatarCrop == null || current.avatarCrop == AvatarCrop.MASCOT },
                        enabled = !busy,
                    ) { id ->
                        busy = true
                        scope.launch {
                            try {
                                val updated = session.updateProfile(
                                    BotProfilePatch(avatarCrop = AvatarCrop.MASCOT, mascotBody = id), liveBot(),
                                )
                                if (updated != null) {
                                    val pickedCrop = updated.avatarCrop ?: AvatarCrop.MASCOT
                                    form = form.copy(crop = pickedCrop)
                                    baseline = baseline.copy(crop = pickedCrop)
                                }
                            } finally {
                                busy = false
                            }
                        }
                    }

                    SingleChoiceSegmentedButtonRow(
                        modifier = Modifier.fillMaxWidth().height(MIN_TOUCH_TARGET),
                    ) {
                        AvatarCrop.entries.forEachIndexed { index, option ->
                            SegmentedButton(
                                selected = form.crop == option,
                                onClick = { form = form.copy(crop = option) },
                                shape = SegmentedButtonDefaults.itemShape(
                                    index = index,
                                    count = AvatarCrop.entries.size,
                                ),
                            ) {
                                Text(ProfileRules.cropLabel(option))
                            }
                        }
                    }

                    ActionRow(
                        text = stringResource(R.string.ui_upload_image),
                        icon = Icons.Filled.AddCircle,
                        enabled = !busy,
                        onClick = { pickImage.launch(AvatarImagePicker.request()) },
                    )

                    if (current.avatarUrl != null) {
                        ActionRow(
                            text = stringResource(R.string.ui_use_mascot),
                            icon = Icons.Filled.Delete,
                            enabled = !busy,
                            destructive = true,
                            onClick = {
                                scope.launch {
                                    busy = true
                                    try {
                                        val updated = session.updateProfile(
                                            BotProfilePatch(
                                                avatarUrl = BotProfilePatch.AvatarURL.Clear,
                                                avatarCrop = AvatarCrop.MASCOT,
                                            ),
                                            liveBot(),
                                        )
                                        if (updated != null) {
                                            val crop = updated.avatarCrop ?: AvatarCrop.MASCOT
                                            form = form.copy(crop = crop)
                                            baseline = baseline.copy(crop = crop)
                                        }
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                        )
                    }
                }

                FormSection(
                    header = stringResource(R.string.ui_generate_an_avatar),
                    footer = ProfileRules.generateFooter(config),
                ) {
                    OutlinedTextField(
                        value = prompt,
                        onValueChange = { prompt = it },
                        label = { Text(stringResource(R.string.ui_art_direction)) },
                        minLines = 2,
                        maxLines = 5,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    ActionRow(
                        text = stringResource(R.string.ui_generate_on_computer),
                        painter = R.drawable.ic_sparkles,
                        enabled = ProfileRules.canGenerate(busy, config, prompt),
                        onClick = {
                            scope.launch {
                                busy = true
                                try {
                                    val intended = AvatarImageRules.intendedUploadCrop(form.crop)
                                    val generated = session.generateAvatar(
                                        ProfileRules.generatePrompt(prompt),
                                        liveBot(),
                                    ) ?: return@launch
                                    val updated = session.updateProfile(
                                        BotProfilePatch(avatarCrop = intended),
                                        generated,
                                    )
                                    val crop = if (updated != null) {
                                        updated.avatarCrop ?: intended
                                    } else {
                                        generated.avatarCrop ?: AvatarCrop.MASCOT
                                    }
                                    form = form.copy(crop = crop)
                                    baseline = baseline.copy(crop = crop)
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    )
                }

                FormSection(header = stringResource(R.string.ui_identity)) {
                    OutlinedTextField(
                        value = form.name,
                        onValueChange = { form = form.copy(name = it) },
                        label = { Text(stringResource(R.string.ui_name)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.Words,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = form.title,
                        onValueChange = { form = form.copy(title = it) },
                        label = { Text(stringResource(R.string.ui_agent_job_title)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = form.description,
                        onValueChange = { form = form.copy(description = it) },
                        label = { Text(stringResource(R.string.ui_what_this_agent_does)) },
                        minLines = 3,
                        maxLines = 8,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    SwitchRow(
                        label = stringResource(R.string.ui_agent_notifications),
                        checked = form.notifications,
                        onCheckedChange = { form = form.copy(notifications = it) },
                    )
                }

                VoiceSection(
                    config = config,
                    switching = switchingEngine,
                    onSwitchEngine = { next ->
                        if (switchingEngine || config?.voiceProvider == next) return@VoiceSection
                        scope.launch {
                            switchingEngine = true
                            try {
                                val updated = session.switchVoiceProvider(next)
                                if (updated != null) {
                                    val (resetForm, resetBaseline) = ProfileRules.afterVoiceProviderSwitch(
                                        form = form,
                                        baseline = baseline,
                                        config = updated,
                                    )
                                    form = resetForm
                                    baseline = resetBaseline
                                    config = updated
                                    voices = emptyList()
                                    voices = session.voiceOptions()
                                }
                            } finally {
                                switchingEngine = false
                            }
                        }
                    },
                ) {
                    ChoicePicker(
                        label = stringResource(R.string.ui_voice),
                        choices = ProfileRules.voiceChoices(config, voices, form.voice),
                        selected = form.voice,
                        onSelect = { form = form.copy(voice = it) },
                    )
                    SwitchRow(
                        label = stringResource(R.string.ui_speak_replies),
                        checked = form.speakReplies,
                        enabled = ProfileRules.selectedVoiceCanSpeak(config, form.voice),
                        onCheckedChange = { form = form.copy(speakReplies = it) },
                    )
                    ActionRow(
                        text = stringResource(R.string.ui_preview_voice),
                        painter = R.drawable.ic_volume_up,
                        enabled = ProfileRules.canPreview(busy, config, form.voice),
                        onClick = {
                            scope.launch {
                                if (!ProfileRules.selectedVoiceCanSpeak(config, form.voice)) {
                                    session.actionError = ProfileRules.PREVIEW_REFUSED
                                    return@launch
                                }
                                busy = true
                                try {
                                    val data = session.previewVoice(form.voice, liveBot())
                                        ?: return@launch
                                    val failure = withContext(Dispatchers.IO) {
                                        player.play(data)
                                    }
                                    failure?.let { session.actionError = it }
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    )
                    ProfileRules.pickAVoiceHint(config, form.voice)?.let { hint ->
                        IconNote(text = hint, icon = Icons.Filled.Info)
                    }
                }

                FormSection(header = null) {
                    ActionRow(
                        text = stringResource(R.string.ui_save_profile_changes),
                        enabled = ProfileRules.canSave(form, busy),
                        onClick = {
                            scope.launch {
                                busy = true
                                val updated = session.updateProfile(
                                    ProfileRules.patch(form, baseline, config),
                                    liveBot(),
                                )
                                if (updated != null) {
                                    form = ProfileForm.of(updated)
                                    baseline = ProfileForm.of(updated)
                                }
                                busy = false
                            }
                        },
                    )
                }
            }

            if (busy) {
                Box(
                    modifier = Modifier.matchParentSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(44.dp))
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChoicePicker(
    label: String,
    choices: List<VoiceChoice>,
    selected: String,
    onSelect: (String) -> Unit,
    enabled: Boolean = true,
) {
    var expanded by remember { mutableStateOf(false) }
    val selectedLabel = choices.firstOrNull { it.id == selected }?.label.orEmpty()
    ExposedDropdownMenuBox(
        expanded = expanded && enabled,
        onExpandedChange = { if (enabled) expanded = it },
        modifier = Modifier.fillMaxWidth(),
    ) {
        OutlinedTextField(
            value = selectedLabel,
            onValueChange = {},
            readOnly = true,
            enabled = enabled,
            label = { Text(label) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            modifier = Modifier
                .menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable)
                .fillMaxWidth(),
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            choices.forEach { choice ->
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(choice.label)
                            choice.detail?.let {
                                Text(it, fontSize = CompanionType.detail, color = secondaryTint)
                            }
                        }
                    },
                    enabled = choice.enabled,
                    onClick = {
                        expanded = false
                        onSelect(choice.id)
                    },
                )
            }
        }
    }
}


@Composable
internal fun VoiceSection(
    config: ConfigStatus?,
    switching: Boolean = false,
    onSwitchEngine: (VoiceProvider) -> Unit = {},
    canSpeak: @Composable () -> Unit,
) {
    val copy = ProfileRules.voiceCopy(config)
    FormSection(header = stringResource(R.string.ui_voice), footer = copy.footer) {
        ChoicePicker(
            label = stringResource(R.string.ui_voice_engine),
            choices = ProfileRules.providerChoices(),
            selected = (config?.voiceProvider ?: VoiceProvider.ELEVENLABS).wire,
            onSelect = { next -> onSwitchEngine(VoiceProvider.fromWire(next)) },
            enabled = !switching,
        )
        if (copy.unconfiguredNotice != null) {
            IconNote(text = copy.unconfiguredNotice, painter = R.drawable.ic_volume_off)
        } else {
            canSpeak()
        }
    }
}

@Composable
internal fun FormSection(
    header: String?,
    footer: String? = null,
    content: @Composable () -> Unit,
) {
    Column(
        modifier = Modifier.padding(horizontal = 20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        header?.let {
            Text(
                text = it.uppercase(),
                fontSize = CompanionType.detail,
                fontWeight = FontWeight.SemiBold,
                color = secondaryTint,
            )
        }
        HorizontalDivider()
        content()
        footer?.let { Text(text = it, fontSize = CompanionType.detail, color = secondaryTint) }
    }
}

@Composable
internal fun ActionRow(
    text: String,
    enabled: Boolean = true,
    destructive: Boolean = false,
    icon: ImageVector? = null,
    painter: Int? = null,
    onClick: () -> Unit,
) {
    val tint = when {
        !enabled -> secondaryTint.copy(alpha = 0.5f)
        destructive -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.primary
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = MIN_TOUCH_TARGET)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        when {
            icon != null -> Icon(
                imageVector = icon,
                contentDescription = null,
                tint = tint,
                modifier = Modifier.size(20.dp),
            )
            painter != null -> Icon(
                painter = painterResource(painter),
                contentDescription = null,
                tint = tint,
                modifier = Modifier.size(20.dp),
            )
        }
        Text(text = text, fontSize = CompanionType.content, color = tint)
    }
}

@Composable
internal fun SwitchRow(
    label: String,
    checked: Boolean,
    enabled: Boolean = true,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = MIN_TOUCH_TARGET)
            .toggleable(
                value = checked,
                enabled = enabled,
                role = Role.Switch,
                onValueChange = onCheckedChange,
            ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            fontSize = CompanionType.content,
            color = if (enabled) Color.Unspecified else secondaryTint.copy(alpha = 0.5f),
            modifier = Modifier.weight(1f),
        )
        Switch(checked = checked, onCheckedChange = null, enabled = enabled)
    }
}

@Composable
internal fun IconNote(
    text: String,
    icon: ImageVector? = null,
    painter: Int? = null,
    tint: Color = Color.Unspecified,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val resolved = if (tint == Color.Unspecified) secondaryTint else tint
        when {
            icon != null -> Icon(
                imageVector = icon,
                contentDescription = null,
                tint = resolved,
                modifier = Modifier.size(18.dp),
            )
            painter != null -> Icon(
                painter = painterResource(painter),
                contentDescription = null,
                tint = resolved,
                modifier = Modifier.size(18.dp),
            )
        }
        Text(text = text, fontSize = CompanionType.detail, color = resolved)
    }
}

private val ProfileFormSaver = listSaver<ProfileForm, Any>(
    save = {
        listOf(
            it.name,
            it.title,
            it.description,
            it.notifications,
            it.crop.name,
            it.voice,
            it.speakReplies,
        )
    },
    restore = {
        ProfileForm(
            name = it[0] as String,
            title = it[1] as String,
            description = it[2] as String,
            notifications = it[3] as Boolean,
            crop = AvatarCrop.valueOf(it[4] as String),
            voice = it[5] as String,
            speakReplies = it[6] as Boolean,
        )
    },
)
