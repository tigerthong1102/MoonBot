package com.openmausbot.companion.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.ui.platform.testTag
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
            LoginViewport(Modifier.fillMaxSize().background(colors.surface).background(wash), confirm = confirm, welcome = true) {
                Column(Modifier.fillMaxWidth().padding(horizontal = CompanionSpacing.small),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Column(Modifier.widthIn(max = 460.dp).fillMaxWidth()
                        .padding(vertical = CompanionSpacing.small),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(CompanionSpacing.small)) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = CompanionSpacing.small),
                            verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f)) {
                                MaterialTheme(colorScheme = colors.copy(primary = colors.onSurface)) { header() }
                            }
                            Image(painterResource(R.drawable.startupbot_logo), null, Modifier.size(64.dp))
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
                            Text(stringResource(R.string.ui_startupbot), style = MaterialTheme.typography.headlineSmall,
                                fontWeight = FontWeight.SemiBold)
                            Text(stringResource(R.string.ui_onboardingcopy_welcome_subtitle),
                                textAlign = TextAlign.Center, fontSize = CompanionType.content,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(bottom = CompanionSpacing.row))
                            CompositionLocalProvider(LocalPhoneSetup provides { source = it }) { body() }
                        }
                    }
                }
            }
        }, onConnect = onConnect, welcomeFooter = footer) { requests.reset(attempt) }
}

internal data class ProviderMarkStyle(val name: String, val mark: Int, val color: Color = Color.Unspecified)
private val marks = listOf(
    ProviderMarkStyle("ChatGPT", R.drawable.provider_chatgpt),
    ProviderMarkStyle("OpenAI", R.drawable.provider_chatgpt),
    ProviderMarkStyle("Claude", R.drawable.provider_claude, Color(0xFFDB704D)),
    ProviderMarkStyle("Gemini", R.drawable.provider_gemini),
    ProviderMarkStyle("OpenRouter", R.drawable.provider_openrouter),
    ProviderMarkStyle("Grok", R.drawable.provider_grok),
    ProviderMarkStyle("DeepSeek", R.drawable.provider_deepseek, Color(0xFF4376FF)),
)

@Composable
internal fun ProviderChoices(connect: () -> Unit, signIn: () -> Unit) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        ProviderChooser(connectComputer = connect, direct = LocalPhoneSetup.current, signIn = signIn)
        Text(stringResource(R.string.provider_subscription_hint),
            modifier = Modifier.fillMaxWidth().padding(bottom = CompanionSpacing.small),
            textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Button(onClick = connect, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp)) {
            Icon(painterResource(R.drawable.account_laptop), null, Modifier.size(21.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.ui_onboardingcopy_unpaired_home_connect), fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center, fontSize = CompanionType.title)
        }
    }
}

internal fun providerMarkStyle(logo: String) = marks.firstOrNull { it.name.equals(logo, ignoreCase = true) }

@Composable
internal fun ProviderMark(name: String, logo: String?, modifier: Modifier = Modifier.size(26.dp)) {
    val style = providerMarkStyle(logo ?: name)
    Box(modifier, contentAlignment = Alignment.Center) {
        if (style == null) Text(name.take(1), style = MaterialTheme.typography.titleMedium)
        else Icon(painterResource(style.mark), null, Modifier.fillMaxSize().testTag("provider-vector-" + name),
            tint = style.color.takeUnless { it == Color.Unspecified } ?: MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
internal fun ProviderPills(featured: List<AiDirectory.Shortcut>, tiles: Boolean = false, onFeatured: (String) -> Unit) {
    val providers = featured
    val label = if (tiles) MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold)
        else MaterialTheme.typography.labelLarge.copy(fontSize = CompanionType.detail)
    val measure = androidx.compose.ui.text.rememberTextMeasurer()
    val density = androidx.compose.ui.platform.LocalDensity.current
    val widest = (if (tiles && providers.size == 3) marks.filterNot { it.name == "OpenRouter" }.map { it.name } else providers.map { it.name })
        .maxOf { measure.measure(it, label, softWrap = false).size.width }
    val textWidth = with(density) { widest.toDp() }
    val gap = CompanionSpacing.small
    val pad = CompanionSpacing.tight
    val markSize = 14.dp
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val cell = if (tiles) textWidth + pad * 2 else textWidth + markSize + pad * 3
        val columns = when {
            cell * 3 + gap * 2 <= maxWidth -> 3
            tiles -> 1
            cell * 2 + gap <= maxWidth -> 2
            else -> 1
        }
        Column(verticalArrangement = Arrangement.spacedBy(if (tiles) gap else pad)) {
            for (row in providers.chunked(columns)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                    for (provider in row) {
                        val ink = MaterialTheme.colorScheme.onSurface
                        if (tiles && columns == 3) {
                            FilledTonalButton(onClick = { onFeatured(provider.name) },
                                modifier = Modifier.weight(1f).heightIn(min = 76.dp),
                                colors = ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
                                shape = MaterialTheme.shapes.large,
                                contentPadding = PaddingValues(horizontal = pad, vertical = 10.dp)) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    ProviderMark(provider.name, provider.logo, Modifier.size(24.dp))
                                    Text(provider.name, color = ink, style = label, textAlign = TextAlign.Center)
                                }
                            }
                            continue
                        }
                        OutlinedButton(onClick = { onFeatured(provider.name) },
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                            contentPadding = PaddingValues(horizontal = pad, vertical = pad)) {
                            ProviderMark(provider.name, provider.logo, Modifier.size(markSize))
                            Spacer(Modifier.width(pad))
                            Text(provider.name, color = ink, style = label, textAlign = TextAlign.Center)
                        }
                    }
                }
            }
        }
    }
}
