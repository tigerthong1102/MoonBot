package com.openmausbot.companion.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.openmausbot.companion.BuildConfig
import com.openmausbot.companion.R
import com.openmausbot.companion.core.AccountWorkspaceScope
import com.openmausbot.companion.core.BillingTarget
import com.openmausbot.companion.core.MobileBilling
import com.openmausbot.companion.core.PlanModels
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val billingOrigin = Regex("""https://(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.startupbot\.ai""")
private const val PLAY_STORE = "com.android.vending"

internal fun directBilling(buildType: String, origin: String) = buildType == "direct" && billingOrigin.matches(origin)

internal fun billingIntent(code: String): Intent? {
    if (!code.matches(Regex("[0-9a-f]{64}"))) return null
    return Intent(Intent.ACTION_VIEW, Uri.parse("https://app.startupbot.ai/billing/handoff#$code"))
        .addCategory(Intent.CATEGORY_BROWSABLE)
        .addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY)
}

private fun Context.permitsDirectPlans(): Boolean = try {
    if (!directBilling(BuildConfig.BUILD_TYPE, BuildConfig.AI_BILLING_ORIGIN)) false
    else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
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

internal fun renewalServiceIntent(language: String): Intent {
    val lang = if (language == "vi") "vi" else "en"
    return Intent(Intent.ACTION_VIEW, Uri.parse("https://app.startupbot.ai/billing?lang=$lang&view=invoices&entry=service"))
        .addCategory(Intent.CATEGORY_BROWSABLE)
        .addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY)
}

internal fun Context.openBilling(code: String) = billingIntent(code)?.let { openPlanIntent(it) } ?: false

private fun Context.openPlanIntent(intent: Intent): Boolean {
    if (!permitsDirectPlans()) return false
    return try {
        startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }
}

// Keep only the selected tier and its owner across a browser visit. Resume is a one-shot signal.
private class CheckoutRefresh {
    var inBrowser: Pair<AccountWorkspaceScope, BillingTarget>? = null
    private var returned: Pair<AccountWorkspaceScope, BillingTarget>? = null
    var revision by mutableIntStateOf(0)
        private set

    fun resume() {
        returned = inBrowser ?: return
        inBrowser = null
        revision++
    }

    fun take(scope: AccountWorkspaceScope): BillingTarget? {
        val (owner, tier) = returned ?: return null
        returned = null
        return tier.takeIf { owner.copy(liveEpoch = scope.liveEpoch) == scope }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AiPlansButton(
    session: Session, connectionId: String, origin: String? = mobileChatOrigin()?.toString()?.trimEnd('/'),
) {
    val context = LocalContext.current
    if (!remember(context) { context.permitsDirectPlans() }) return
    val epoch by session.clientEpoch.collectAsState()
    var open by remember(session, connectionId, epoch) { mutableStateOf(false) }
    val title = stringResource(R.string.billing_title)
    SettingsButton(title) { open = context.permitsDirectPlans() }
    if (!open) return
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val phase by lifecycle.currentStateAsState()
    val checkout = remember(session, connectionId, epoch, lifecycle) { CheckoutRefresh() }
    DisposableEffect(checkout) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) checkout.resume()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val live by session.workspaceLiveEpoch.collectAsState()
    val status by session.status.collectAsState()
    val language = LocalConfiguration.current.locales[0].language
    val scope = session.accountWorkspaceScope?.takeIf {
        it.connectionId == connectionId && it.clientEpoch == epoch && it.liveEpoch == live &&
            phase == Lifecycle.State.RESUMED && status == Session.Status.Live &&
            origin != null && session.connection.value?.serverEnvironmentId == "startupbot-mobile:$origin"
    }
    val close = { open = false }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            DismissibleSheetTitle(title, close)
            key(scope, language, lifecycle, checkout.revision) {
                var refresh by remember { mutableIntStateOf(0) }
                var billing by remember(refresh) { mutableStateOf<MobileBilling?>(null) }
                var loading by remember(refresh) { mutableStateOf(scope != null) }
                var busy by remember { mutableStateOf(false) }
                var failed by remember { mutableStateOf(false) }
                val jobs = rememberCoroutineScope()
                fun eligible() = open && scope != null && lifecycle.currentState == Lifecycle.State.RESUMED &&
                    session.accountWorkspaceScope == scope && context.permitsDirectPlans()
                LaunchedEffect(refresh) {
                    if (scope == null || !eligible()) return@LaunchedEffect
                    val expected = checkout.take(scope)
                    // Provider confirmation can lag the browser return. Never repeat a handoff.
                    for (wait in longArrayOf(0, 2_000, 5_000, 10_000)) {
                        delay(wait)
                        if (!eligible() || busy || failed) return@LaunchedEffect
                        val fresh = session.mobileBilling(scope)
                        if (!eligible() || busy || failed) return@LaunchedEffect
                        billing = fresh
                        loading = false
                        if (expected == null || fresh?.current == expected ||
                            (fresh?.resumePlan != null && fresh.resumePlan != expected)) break
                    }
                }
                LaunchedEffect(billing?.plan?.ends) {
                    billing?.plan?.let {
                        delay((it.ends - System.currentTimeMillis()).coerceAtLeast(1))
                        refresh++
                    }
                }
                PlanChoices(billing, loading, busy, failed, retry = {
                    failed = false
                    refresh++
                }) { target ->
                    val snapshot = billing ?: return@PlanChoices
                    val service = snapshot.permitsRenewalService(target)
                    if (busy || failed || !eligible() || (!service && !snapshot.permits(target))) return@PlanChoices
                    busy = true
                    jobs.launch {
                        val launched = if (service) {
                            session.openMobileRenewalService(snapshot, target) {
                                billing === snapshot && eligible() && context.openPlanIntent(renewalServiceIntent(language))
                            }
                        } else {
                            session.openMobileBilling(snapshot, target, language) { code ->
                                billing === snapshot && eligible() && context.openBilling(code)
                            }
                        }
                        if (launched && target.monthlyUsd != null && scope != null) checkout.inBrowser = scope to target
                        failed = !launched
                        busy = false
                    }
                }
            }
        }
    }
}

@Composable
private fun PlanChoices(
    billing: MobileBilling?, loading: Boolean, busy: Boolean, failed: Boolean,
    retry: () -> Unit, select: (BillingTarget) -> Unit,
) {
    val active = billing?.current
    val plan = billing?.plan
    val pending = billing?.resumePlan
    val pendingNotice = pending?.let { stringResource(R.string.ui_pending) + " · " + it.name }
    val notice = when {
        busy -> stringResource(R.string.billing_opening)
        failed -> stringResource(R.string.billing_failed)
        loading -> stringResource(R.string.billing_loading)
        billing == null || billing.statusUnavailable -> stringResource(R.string.billing_unavailable)
        plan != null -> stringResource(R.string.billing_current, plan.name)
        else -> pendingNotice ?: stringResource(R.string.billing_inactive)
    }
    val retryable = failed || (!loading && !busy && (billing == null || billing.statusUnavailable))
    val ready = !busy && !loading && !failed && billing != null
    val scroll = rememberScrollState()
    LaunchedEffect(failed) { if (failed) scroll.scrollTo(0) }
    Column(Modifier.fillMaxWidth().verticalScroll(scroll).padding(vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(PlanModels.TOP, style = MaterialTheme.typography.titleMedium)
        Text(notice, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            color = if (retryable) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
        if (plan != null && pendingNotice != null) Text(pendingNotice, color = secondaryTint)
        if (retryable) TextButton(onClick = retry) { Text(stringResource(R.string.ui_retry)) }
        else if (ready) TextButton(onClick = retry) { Text(stringResource(R.string.ui_refresh)) }
        Text(stringResource(R.string.billing_terms), style = MaterialTheme.typography.bodySmall, color = secondaryTint)
        for (tier in BillingTarget.plans) {
            val selected = active == tier
            val highlighted = selected || pending == tier
            val price = requireNotNull(tier.monthlyUsd)
            val allowed = billing != null && (billing.permits(tier) || billing.permitsRenewalService(tier))
            val action = when {
                selected && allowed -> stringResource(R.string.billing_manage_plan)
                selected -> stringResource(R.string.billing_active)
                !allowed -> null
                pending == tier -> stringResource(R.string.billing_resume)
                active == null -> stringResource(R.string.billing_choose, tier.name)
                price > requireNotNull(active.monthlyUsd) -> stringResource(R.string.billing_upgrade, tier.name)
                else -> stringResource(R.string.billing_downgrade, tier.name)
            }
            Surface(
                onClick = { select(tier) }, enabled = ready && allowed,
                modifier = Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET),
                shape = MaterialTheme.shapes.medium,
                color = if (highlighted) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
            ) {
                Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    val stacked = LocalDensity.current.fontScale > 1.2f
                    val monthly = stringResource(R.string.billing_monthly, price)
                    Column(Modifier.weight(1f)) {
                        Text(tier.name, style = MaterialTheme.typography.titleMedium)
                        if (stacked) Text(monthly, style = MaterialTheme.typography.bodyMedium)
                        if (action != null) Text(action, style = MaterialTheme.typography.labelLarge,
                            color = if (highlighted) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.primary)
                    }
                    if (!stacked) Text(monthly, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        for ((target, label) in listOf(BillingTarget.Billing to R.string.billing_manage, BillingTarget.Credits to R.string.usage_add_ai_credits)) {
            if (billing?.permits(target) != true) continue
            TextButton(onClick = { select(target) }, enabled = ready,
                modifier = Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET)) {
                Text(stringResource(label))
            }
        }
    }
}
