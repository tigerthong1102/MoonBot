package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.openmausbot.companion.R
import com.openmausbot.companion.core.PhoneProvider
import com.openmausbot.companion.core.Session
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Composable
internal fun ConnectAIRow(modifier: Modifier = Modifier, saved: PhoneModelSummary? = null, open: () -> Unit) {
    FilledTonalButton(onClick = open, modifier = modifier.fillMaxWidth().heightIn(min = 52.dp),
        shape = MaterialTheme.shapes.large, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
        Column(Modifier.weight(1f)) {
            Text(saved?.provider?.title ?: stringResource(R.string.phone_connect_ai),
                style = MaterialTheme.typography.titleMedium)
            if (saved != null) Text(saved.model, style = MaterialTheme.typography.bodySmall,
                maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.MiddleEllipsis)
        }
        for (logo in listOf(R.drawable.provider_chatgpt, R.drawable.provider_claude, R.drawable.provider_gemini)) {
            Spacer(Modifier.width(8.dp))
            Icon(painterResource(logo), null, Modifier.size(20.dp))
        }
    }
}

@Serializable
internal data class AiDirectory(val featured: List<Shortcut>, val providers: List<Entry>) {
    @Serializable
    data class Shortcut(val id: String, val name: String, val logo: String? = null)

    @Serializable
    data class Entry(val id: String, val name: String, val driverKind: String, val direct: String? = null,
                     val access: String? = null, val logo: String? = null) {
        val api: PhoneProvider? get() = PhoneProvider.entries.singleOrNull { it.title == direct }
        fun matches(search: String) = name.contains(search, true) || id.contains(search, true) ||
            direct?.contains(search, true) == true
    }

    fun matchingApis(search: String) = PhoneProvider.entries.filter { api ->
        api.title.contains(search, true) || api.host.contains(search, true) ||
            providers.any { it.api == api && it.matches(search) }
    }

    fun matchingComputers(search: String, directAvailable: Boolean) = providers.filter {
        (!directAvailable || it.access == "subscription" || it.api == null) && it.matches(search)
    }

    fun logoFor(api: PhoneProvider): String? = providers.firstOrNull { it.api == api && it.logo != null }?.logo
        ?: "GLM.png".takeIf { api == PhoneProvider.GLM }

    fun brandedShortcuts() = featured.map { choice ->
        choice.copy(logo = choice.logo ?: providers.singleOrNull { it.id == choice.id }?.logo)
    }

    fun featuredApis(): List<PhoneProvider> = featured.mapNotNull { shortcut ->
        if (shortcut.id == "chatgpt") PhoneProvider.OPENAI
        else providers.singleOrNull { it.id == shortcut.id }?.api
    }.distinct()
}

@Composable
internal fun ConnectAI(account: String, epoch: Long, onExit: () -> Unit) {
    val session = LocalCompanion.current.session
    val connection by session.connection.collectAsState()
    val mobile = connection?.isMobileAccount == true
    fun current() = session.connection.value?.id == account && session.clientEpoch.value == epoch &&
        session.status.value != Session.Status.Unauthorized
    var selected by rememberSaveable(account, epoch) { mutableStateOf<PhoneProvider?>(null) }
    var diagnostics by remember(account, epoch) { mutableStateOf(false) }
    val source = selected
    if (mobile && source != null) {
        PhoneProviderHome(source, account, onExit = { selected = null })
        return
    }
    if (diagnostics && connection?.canReadProviderDiagnostics == true) {
        BackHandler { diagnostics = false }
        ProviderDiagnosticsScreen { diagnostics = false }
        return
    }
    BackHandler(onBack = onExit)
    Column(Modifier.fillMaxSize().padding(horizontal = CompanionSpacing.row)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            HeaderBackButton(onExit)
            Text(stringResource(R.string.phone_connect_ai), style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.semantics { heading() })
        }
        Column(Modifier.verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
            ProviderChooser(connectComputer = { if (current()) session.beginPairing() },
                direct = if (mobile) ({ provider -> if (current()) selected = provider }) else null,
                paired = !mobile,
                showDiagnostics = if (connection?.canReadProviderDiagnostics == true) ({
                    if (current()) diagnostics = true
                }) else null)
        }
    }
}

@Composable
internal fun LinkedComputerButton(desktop: HomeDesktopAction) {
    val name = desktop.name ?: return
    FilledTonalButton(onClick = desktop.open, enabled = desktop.enabled,
        modifier = Modifier.fillMaxWidth().padding(top = 10.dp).heightIn(min = MIN_TOUCH_TARGET)) {
        Icon(painterResource(R.drawable.account_laptop), null, Modifier.size(20.dp))
        Spacer(Modifier.width(8.dp))
        Text(stringResource(R.string.ui_computer) + " · " + name, Modifier.weight(1f))
        Text(stringResource(when {
            desktop.checking -> R.string.ui_connecting
            desktop.failed -> R.string.ui_retry
            else -> R.string.ui_open
        }))
    }
}

@Composable
internal fun ProviderChooser(
    connectComputer: () -> Unit,
    direct: ((PhoneProvider) -> Unit)?,
    paired: Boolean = false,
    enterKey: (() -> Unit)? = null,
    desktop: HomeDesktopAction? = null,
    canPair: Boolean = true,
    signIn: (() -> Unit)? = null,
    showDiagnostics: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val directory = remember(context) {
        val data = context.assets.open("mobile-ai-providers.json").bufferedReader().use { it.readText() }
        Json.decodeFromString<AiDirectory>(data)
    }
    var search by rememberSaveable { mutableStateOf<String?>(null) }
    var computer by remember { mutableStateOf<AiDirectory.Entry?>(null) }
    var routerLogin by remember { mutableStateOf(false) }

    fun openApi(source: PhoneProvider) {
        search = null
        if (signIn != null && source == PhoneProvider.OPENROUTER) {
            routerLogin = true
            computer = directory.providers.single { it.id == "openrouter" }
        } else direct?.invoke(source)
    }
    fun close() { computer = null; routerLogin = false }

    if (enterKey != null) {
        Text(stringResource(R.string.phone_home_hint), Modifier.fillMaxWidth().padding(bottom = 12.dp),
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.titleSmall)
        Button(onClick = enterKey, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
            Text(stringResource(R.string.phone_provider_key), style = MaterialTheme.typography.titleMedium)
        }
        Spacer(Modifier.height(8.dp))
    } else if (direct != null) {
        val apis = if (signIn != null) directory.featuredApis()
            else listOf(PhoneProvider.OPENAI, PhoneProvider.CLAUDE, PhoneProvider.DEEPSEEK)
        val welcome = signIn != null
        if (welcome) Text("API", modifier = Modifier.padding(bottom = CompanionSpacing.tight).semantics { heading() },
            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        else Text(stringResource(R.string.phone_provider_key),
            modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp).semantics { heading() },
            style = MaterialTheme.typography.titleSmall)
        ProviderPills(apis.map {
            AiDirectory.Shortcut(it.catalog, it.title, if (welcome) null else directory.logoFor(it))
        }, tiles = !welcome) { name ->
            direct(apis.single { it.title == name })
        }
    }
    if (enterKey != null) {
        if (desktop?.name != null) LinkedComputerButton(desktop)
        else TextButton(onClick = connectComputer, enabled = canPair && desktop?.enabled != false,
            modifier = Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET)) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(stringResource(if (desktop?.checking == true) R.string.ui_connecting else R.string.provider_subscription_hint),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (desktop?.checking != true) Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.AutoMirrored.Filled.ArrowForward, null, Modifier.size(17.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.ui_onboardingcopy_unpaired_home_connect))
                }
            }
        }
    } else if (signIn == null && direct != null) {
        val subscriptions = directory.brandedShortcuts().filter { it.id in setOf("chatgpt", "antigravity", "grok") }
        Text(stringResource(R.string.phone_subscriptions) + " · " + stringResource(R.string.mobile_connect_computer_only),
            modifier = Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 6.dp).semantics { heading() },
            style = MaterialTheme.typography.titleSmall)
        ProviderPills(subscriptions, tiles = true) { name ->
            val id = subscriptions.single { it.name == name }.id
            computer = directory.providers.single { it.id == id }
        }
    } else if (signIn == null) ProviderPills(directory.brandedShortcuts()) { name ->
        val shortcut = directory.featured.single { it.name == name }
        computer = directory.providers.single { it.id == shortcut.id }
    }
    if (enterKey == null) TextButton(onClick = { search = "" }, modifier = Modifier.heightIn(min = MIN_TOUCH_TARGET)) {
        Text(stringResource(R.string.ui_login_see_more), color = MaterialTheme.colorScheme.onSurface,
            style = if (signIn != null) MaterialTheme.typography.bodySmall else MaterialTheme.typography.labelLarge)
    }
    search?.let { filter ->
        ProviderSearch(directory, filter, if (direct == null) null else ::openApi,
            onComputer = { search = null; computer = it }, dismiss = { search = null })
    }
    computer?.let { target ->
        AlertDialog(onDismissRequest = ::close, title = { Text(target.name) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    if (routerLogin && direct != null && signIn != null) {
                        TextButton(onClick = { close(); direct(PhoneProvider.OPENROUTER) }) {
                            Text(stringResource(R.string.phone_provider_key))
                        }
                        TextButton(onClick = { close(); signIn() }) { Text(stringResource(R.string.mobile_device_login)) }
                    } else Text(stringResource(if (paired) R.string.ui_settingspolicy_not_here else R.string.mobile_connect_computer_only))
                    if (showDiagnostics != null) TextButton(onClick = { close(); showDiagnostics() }) {
                        Text(stringResource(R.string.provider_diagnostics_title))
                    }
                    if (signIn != null) ComputerHelp("onboarding")
                }
            },
            confirmButton = {
                TextButton(enabled = canPair, onClick = { close(); connectComputer() }) {
                    Text(stringResource(if (paired) R.string.ui_connect_another_computer else R.string.ui_connect_a_computer))
                }
            }, dismissButton = {
                TextButton(onClick = ::close) { Text(stringResource(R.string.ui_cancel)) }
            })
    }
}

@Composable
internal fun ProviderMark(name: String, logo: String?, modifier: Modifier = Modifier.size(26.dp),
                          fallback: (@Composable () -> Unit)? = null) {
    val assets = LocalContext.current.assets
    val image = remember(logo, assets) {
        logo?.takeIf { it.matches(Regex("[a-zA-Z0-9_\\-]+\\.png")) }?.let {
            runCatching { assets.open("mobile-provider-logos/$it").use { file ->
                BitmapFactory.decodeStream(file)?.asImageBitmap()
            } }.getOrNull()
        }
    }
    Box(modifier, contentAlignment = Alignment.Center) {
        if (image != null) Image(image, contentDescription = null, modifier = Modifier.fillMaxSize()
            .background(Color.White, CircleShape).padding(2.dp).testTag("provider-logo-$logo"))
        else if (fallback != null) fallback()
        else Text(name.take(1), style = MaterialTheme.typography.titleMedium)
    }
}

@Composable
private fun ProviderSearch(
    directory: AiDirectory,
    initialQuery: String,
    direct: ((PhoneProvider) -> Unit)?,
    onComputer: (AiDirectory.Entry) -> Unit,
    dismiss: () -> Unit,
) {
    SearchChoices(stringResource(R.string.phone_connect_ai), dismiss, initialQuery) { search ->
        val apis = if (direct == null) emptyList() else directory.matchingApis(search)
        val computers = directory.matchingComputers(search, directAvailable = direct != null)
        val (subscriptions, other) = computers.partition { it.access == "subscription" }
        fun section(title: Int) = item {
            Text(stringResource(title), Modifier.padding(vertical = 6.dp).semantics { heading() },
                style = MaterialTheme.typography.titleSmall)
        }
        fun desktops(entries: List<AiDirectory.Entry>) {
            items(entries, key = { it.id }) { entry ->
                TextButton(onClick = { onComputer(entry) }, Modifier.fillMaxWidth().testTag("computer-" + entry.id)) {
                    ProviderMark(entry.name, entry.logo)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(entry.name)
                        Text(stringResource(R.string.mobile_connect_computer_only), style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        if (direct != null && apis.isNotEmpty()) {
            section(R.string.phone_provider_key)
            items(apis, key = { "api-" + it.catalog }) { api ->
                TextButton(onClick = { direct(api) }, Modifier.fillMaxWidth().testTag("api-" + api.catalog)) {
                    ProviderMark(api.title, directory.logoFor(api))
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(api.title)
                        Text(api.host, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        if (subscriptions.isNotEmpty()) {
            section(R.string.phone_subscriptions)
            desktops(subscriptions)
        }
        if (other.isNotEmpty()) {
            section(R.string.ui_computer)
            desktops(other)
        }
        if (apis.isEmpty() && computers.isEmpty()) item { Text(stringResource(R.string.switch_no_match)) }
    }
}

@Composable
internal fun SearchChoices(label: String, dismiss: () -> Unit, initialQuery: String = "",
                           list: LazyListScope.(String) -> Unit) {
    var query by remember(initialQuery) { mutableStateOf(initialQuery) }
    Dialog(onDismissRequest = dismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().padding(horizontal = 16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(label, style = MaterialTheme.typography.titleLarge,
                        modifier = Modifier.weight(1f).semantics { heading() })
                    TextButton(onClick = dismiss) { Text(stringResource(R.string.ui_cancel)) }
                }
                OutlinedTextField(query, { query = it }, label = { Text(stringResource(R.string.ui_search)) },
                    singleLine = true, modifier = Modifier.fillMaxWidth())
                key(query.trim()) {
                    LazyColumn(Modifier.fillMaxWidth().weight(1f)) {
                        list(query.trim())
                    }
                }
            }
        }
    }
}
