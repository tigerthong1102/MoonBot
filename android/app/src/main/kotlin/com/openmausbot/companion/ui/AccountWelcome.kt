package com.openmausbot.companion.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.PhoneProvider
import java.util.UUID

@Composable
internal fun AccountWelcome(
    connection: Connection, onConnect: () -> Unit, onSkip: (() -> Unit)? = null,
    header: @Composable () -> Unit, footer: @Composable () -> Unit = {},
) {
    var source by remember { mutableStateOf<PhoneProvider?>(null) }
    val context = LocalContext.current.applicationContext
    val mode = remember(context) { context.getSharedPreferences("companion_home_mode", android.content.Context.MODE_PRIVATE) }
    var restore by remember { mutableStateOf(mode.getBoolean("local", false)) }
    if (source != null || restore) {
        PhoneProviderHome(source, null, onExit = {
            mode.edit().remove("local").apply()
            restore = false
            source = null
        }, onEntered = { mode.edit().putBoolean("local", true).apply() })
        return
    }
    val attempt = rememberSaveable { UUID.randomUUID().toString() }
    val requests: MobileCodeRequestModel = viewModel()
    MobileEmailLogin(connection, null, { CompanionClient(connection, null).startMobileDevice(it) },
        requests, attempt, { _, body, confirm, _ ->
            val colors = MaterialTheme.colorScheme
            val wash = Brush.verticalGradient(
                0f to colors.primary.copy(alpha = 0.075f), 0.5f to Color.Transparent,
            )
            LoginViewport(Modifier.fillMaxSize().background(colors.surface).background(wash), confirm = confirm) {
                Column(Modifier.fillMaxWidth().padding(horizontal = CompanionSpacing.small),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Column(Modifier.widthIn(max = 460.dp).fillMaxWidth()
                        .padding(vertical = CompanionSpacing.row),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(CompanionSpacing.small)) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = CompanionSpacing.small),
                            verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f)) { header() }
                            Image(painterResource(R.drawable.startupbot_logo), null, Modifier.size(44.dp))
                            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                                if (onSkip != null) {
                                    IconButton(onClick = onSkip) {
                                        Icon(Icons.Filled.Close, stringResource(R.string.ui_not_now))
                                    }
                                }
                            }
                        }
                        Column(Modifier.padding(horizontal = CompanionSpacing.section),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(CompanionSpacing.small)) {
                            Text(stringResource(R.string.ui_startupbot), fontSize = CompanionType.documentTitle,
                                fontWeight = FontWeight.SemiBold)
                            Text(stringResource(R.string.ui_onboardingcopy_welcome_subtitle),
                                textAlign = TextAlign.Center, fontSize = CompanionType.content,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(bottom = CompanionSpacing.small))
                            CompositionLocalProvider(LocalPhoneSetup provides { source = it }) { body() }
                        }
                    }
                }
            }
        }, onConnect = onConnect, welcomeFooter = footer) { requests.reset(attempt) }
}

private data class Provider(val name: String, val mark: Int? = null, val color: Color = Color.Unspecified)
private val providers = listOf(
    Provider("ChatGPT", R.drawable.provider_chatgpt),
    Provider("Claude", R.drawable.provider_claude, Color(0xFFDB704D)),
    Provider("Gemini", R.drawable.provider_gemini),
    Provider("OpenRouter", R.drawable.provider_openrouter),
    Provider("Grok", R.drawable.provider_grok),
    Provider("DeepSeek", R.drawable.provider_deepseek, Color(0xFF4376FF)),
)
private val catalog = listOf("OpenAI") + providers.map { it.name } + listOf(
    "MiniMax", "Mistral", "Qwen Code", "Kimi", "Groq",
    "Z.ai", "Qwen", "GitHub Copilot", "Antigravity", "Cerebras",
    "Cline", "Command Code", "Devin", "Droid", "Fireworks AI",
    "Greenference", "Grok Build", "Hermes Agent", "Kiro", "Meta",
    "Mistral Vibe", "ModelGo", "Muse Code", "OMP", "OpenCode Go",
    "OpenCode Zen", "Pi", "Qoder CLI", "Wallaby", "OpenAI-compatible",
)

@Composable
internal fun ProviderChoices(connect: () -> Unit, signIn: () -> Unit) {
    var more by rememberSaveable { mutableStateOf(false) }
    var selected by remember { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(stringResource(R.string.ui_login_connect_with), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = CompanionSpacing.tight))
        val label = MaterialTheme.typography.labelLarge.copy(fontSize = CompanionType.detail)
        val measure = androidx.compose.ui.text.rememberTextMeasurer()
        val density = androidx.compose.ui.platform.LocalDensity.current
        val widest = providers.maxOf { measure.measure(it.name, label, softWrap = false).size.width }
        val textWidth = with(density) { widest.toDp() }
        val gap = CompanionSpacing.small
        val pad = CompanionSpacing.tight
        val markSize = 14.dp
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            // All six buttons must use the same grid, even when only one label is wide.
            val cell = textWidth + markSize + pad * 3
            val columns = when {
                cell * 3 + gap * 2 <= maxWidth -> 3
                (textWidth + pad * 2) * 2 + gap <= maxWidth -> 2
                else -> 1
            }
            val showMarks = columns == 1 || cell * 2 + gap <= maxWidth
            Column {
                for (row in providers.chunked(columns)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                        for (provider in row) {
                            OutlinedButton(onClick = { selected = provider.name },
                                modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                                contentPadding = PaddingValues(horizontal = pad, vertical = pad)) {
                                val ink = MaterialTheme.colorScheme.onSurface
                                if (showMarks) provider.mark?.let {
                                    Icon(painterResource(it), null, Modifier.size(markSize),
                                        tint = if (provider.color == Color.Unspecified) ink else provider.color)
                                    Spacer(Modifier.width(pad))
                                }
                                Text(provider.name, color = ink, style = label, textAlign = TextAlign.Center)
                            }
                        }
                    }
                }
            }
        }
        TextButton(onClick = { more = true }) {
            Text(stringResource(R.string.ui_login_see_more), style = MaterialTheme.typography.bodySmall)
        }
        Button(onClick = connect, modifier = Modifier.fillMaxWidth().heightIn(min = CompanionSpacing.primaryControl),
            shape = RoundedCornerShape(CompanionSpacing.section),
            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0A5CC7), contentColor = Color.White)) {
            Icon(painterResource(R.drawable.account_laptop), null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.ui_onboardingcopy_unpaired_home_connect), fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center, fontSize = CompanionType.title)
        }
    }
    if (more) {
        var query by rememberSaveable { mutableStateOf("") }
        AlertDialog(onDismissRequest = { more = false },
            title = { Text(stringResource(R.string.ui_login_connect_with), fontSize = CompanionType.title) },
            text = {
                Column {
                    OutlinedTextField(query, { query = it }, label = { Text(stringResource(R.string.ui_search)) },
                        singleLine = true, modifier = Modifier.fillMaxWidth())
                    LazyColumn(Modifier.heightIn(max = 420.dp)) {
                        items(catalog.filter { it.contains(query.trim(), ignoreCase = true) }, key = { it }) { name ->
                            TextButton(onClick = { selected = name; more = false }, modifier = Modifier.fillMaxWidth()) {
                                Text(name, textAlign = TextAlign.Start, modifier = Modifier.fillMaxWidth())
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { more = false }) { Text(stringResource(android.R.string.cancel)) }
            })
    }
    selected?.let { provider ->
        val start = LocalPhoneSetup.current
        val direct = PhoneProvider.entries.firstOrNull { it.title == provider }
        if (direct != null && start != null && direct != PhoneProvider.OPENROUTER) {
            LaunchedEffect(direct) { selected = null; start(direct) }
            return@let
        }
        AlertDialog(onDismissRequest = { selected = null }, title = { Text(provider) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    if (provider == "OpenRouter") {
                        if (start != null) TextButton(onClick = { selected = null; start(PhoneProvider.OPENROUTER) }) {
                            Text(stringResource(R.string.phone_provider_key))
                        }
                        TextButton(onClick = { selected = null; signIn() }) { Text(stringResource(R.string.mobile_device_login)) }
                    }
                    ComputerHelp("onboarding")
                }
            },
            confirmButton = { TextButton(onClick = { selected = null; connect() }) {
                Text(stringResource(R.string.ui_onboardingcopy_unpaired_home_connect), fontWeight = FontWeight.Bold)
            } },
            dismissButton = { TextButton(onClick = { selected = null }) { Text(stringResource(android.R.string.cancel)) } })
    }
}
