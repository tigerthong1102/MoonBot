package com.openmausbot.companion.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.BuildConfig
import com.openmausbot.companion.R
import com.openmausbot.companion.core.PlanModels

private val billingOrigin = Regex("""https://(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.startupbot\.ai""")

internal enum class AiAccountSection(val anchor: String) { Plans("plans"), Billing("billing"), Credits("credits") }

internal fun aiPlansIntent(
    buildType: String,
    origin: String,
    language: String,
    section: AiAccountSection = AiAccountSection.Plans,
): Intent? {
    if (buildType != "direct" || !billingOrigin.matches(origin)) return null
    val lang = if (language == "vi") "vi" else "en"
    val page = when (origin) {
        "https://billing.startupbot.ai", "https://app.startupbot.ai" -> "https://app.startupbot.ai/billing"
        else -> "$origin/"
    }
    return Intent(Intent.ACTION_VIEW, Uri.parse("$page?lang=$lang#${section.anchor}"))
        .addCategory(Intent.CATEGORY_BROWSABLE)
}

private const val PLAY_STORE = "com.android.vending"

private fun Context.permitsDirectPlans(): Boolean = try {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val source = packageManager.getInstallSourceInfo(packageName)
        source.installingPackageName != PLAY_STORE && source.initiatingPackageName != PLAY_STORE
    } else {
        packageManager.getInstallerPackageName(packageName) != PLAY_STORE
    }
} catch (_: PackageManager.NameNotFoundException) {
    false
} catch (_: SecurityException) {
    false
} catch (_: IllegalArgumentException) {
    false
}

@Composable
internal fun AiPlansButton(activePlan: @Composable () -> String? = { null }) {
    val language = LocalConfiguration.current.locales[0].language
    val intent = remember(language) {
        aiPlansIntent(BuildConfig.BUILD_TYPE, BuildConfig.AI_BILLING_ORIGIN, language)
    } ?: return
    val billing = remember(language) {
        aiPlansIntent(BuildConfig.BUILD_TYPE, BuildConfig.AI_BILLING_ORIGIN, language, AiAccountSection.Billing)
    } ?: return
    val credits = remember(language) {
        aiPlansIntent(BuildConfig.BUILD_TYPE, BuildConfig.AI_BILLING_ORIGIN, language, AiAccountSection.Credits)
    } ?: return
    val context = LocalContext.current
    if (!remember(context) { context.permitsDirectPlans() }) return
    val title = activePlan() ?: PlanModels.TOP
    var address by remember(intent) { mutableStateOf<String?>(null) }
    fun open(target: Intent) {
        if (!context.permitsDirectPlans()) return
        address = try {
            context.startActivity(target)
            null
        } catch (_: ActivityNotFoundException) {
            target.dataString
        } catch (_: SecurityException) {
            target.dataString
        }
    }
    val openPlans = { open(intent) }
    Column(Modifier.fillMaxWidth()) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            if (maxWidth < 300.dp || LocalDensity.current.fontScale > 1.2f) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    PlansContext(title)
                    PlansAction(openPlans)
                }
            } else {
                val actionWidth = maxWidth / 2
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    PlansContext(title, Modifier.weight(1f))
                    PlansAction(openPlans, Modifier.widthIn(max = actionWidth))
                }
            }
        }
        TextButton(
            onClick = { open(billing) },
            modifier = Modifier.heightIn(min = MIN_TOUCH_TARGET),
        ) {
            Text(stringResource(R.string.usage_billing))
        }
        TextButton(
            onClick = { open(credits) },
            modifier = Modifier.heightIn(min = MIN_TOUCH_TARGET),
        ) {
            Text(stringResource(R.string.usage_add_ai_credits))
        }
        address?.let { SelectionContainer { Text(it) } }
    }
}

@Composable
private fun PlansContext(title: String, modifier: Modifier = Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall)
        Text(stringResource(R.string.usage_plans_account), style = MaterialTheme.typography.bodySmall, color = secondaryTint)
    }
}

@Composable
private fun PlansAction(onClick: () -> Unit, modifier: Modifier = Modifier) {
    Button(
        onClick = onClick,
        modifier = modifier.heightIn(min = MIN_TOUCH_TARGET),
        colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.onSurface,
            contentColor = MaterialTheme.colorScheme.surface,
        ),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
    ) {
        Text(stringResource(R.string.usage_see_plans), textAlign = TextAlign.Center)
    }
}
