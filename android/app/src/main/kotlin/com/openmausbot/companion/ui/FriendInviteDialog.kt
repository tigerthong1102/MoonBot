package com.openmausbot.companion.ui

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal class Invitation(private val data: JSONObject) {
    val id = data.getString("id")
    val label = data.getString("native")
    val rtl = data.getString("dir") == "rtl"
    val apps = data.getJSONArray("apps").let { list -> List(list.length()) { list.getString(it) } }
    private val aliases = data.getJSONArray("aliases")
    operator fun get(key: String): String = data.getJSONObject("strings").getString(key)
    fun matches(code: String) = id == code || data.getString("tag").equals(code, true) ||
        (0 until aliases.length()).any { aliases.getString(it) == code }
    fun link(code: String?) = if (code != null && code.matches(Regex("[a-f0-9]{24}")))
        "https://app.startupbot.ai/invite/$code/$id" else ""
    fun message(code: String?) = get("draftSubject") + "\n" + link(code)

    companion object {
        private val email = Regex("""(?=.{1,64}@)[a-z0-9_+'-]+(?:\.[a-z0-9_+'-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}""")
        fun valid(value: String) = value.length <= 254 && email.matches(value)
        fun load(context: Context): List<Invitation> {
            val rows = context.assets.open("invitations.json").bufferedReader().use { JSONArray(it.readText()) }
            return List(rows.length()) { Invitation(rows.getJSONObject(it)) }
        }

        fun resolve(rows: List<Invitation>, tag: String): Invitation {
            var code = tag.lowercase().replace('_', '-')
            while (code.isNotEmpty()) {
                rows.firstOrNull { it.matches(code) }?.let { return it }
                code = code.substringBeforeLast('-', "")
            }
            return rows.first()
        }
    }
}

internal val invitationPackages = mapOf(
    "Zalo" to "com.zing.zalo", "Messenger" to "com.facebook.orca", "WhatsApp" to "com.whatsapp",
    "LINE" to "jp.naver.line.android", "KakaoTalk" to "com.kakao.talk", "Weibo" to "com.sina.weibo",
    "WeChat" to "com.tencent.mm",
)

internal fun Invitation.shareIntent(app: String? = null, code: String) = Intent(Intent.ACTION_SEND).apply {
    type = "text/plain"
    putExtra(Intent.EXTRA_TEXT, message(code))
    if (app != null) setPackage(invitationPackages.getValue(app))
}

internal fun Invitation.smsIntent(code: String) = Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:")).putExtra("sms_body", message(code))

@Composable
internal fun InviteFriendsButton(session: Session, connectionId: String?) {
    val context = LocalContext.current
    val rows = remember { Invitation.load(context) }
    val ui = Invitation.resolve(rows, LocalResources.current.configuration.locales[0].toLanguageTag())
    var opened by remember(connectionId) { mutableStateOf(false) }
    SettingsButton(ui["menu"], icon = R.drawable.friend_spark) { opened = true }
    if (opened) InviteDialog(session, connectionId, rows, ui) { opened = false }
}

@Composable
private fun InviteDialog(session: Session, connectionId: String?, rows: List<Invitation>, ui: Invitation, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var letter by remember(ui) { mutableStateOf(ui) }
    var picking by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var sender by remember(connectionId) { mutableStateOf<String?>(null) }
    var referral by remember(connectionId) { mutableStateOf<String?>(null) }
    var loading by remember(connectionId) { mutableStateOf(true) }
    var attempt by remember(connectionId) { mutableIntStateOf(0) }
    val failedLookup = connectionId != null && !loading && referral == null
    var busy by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf("") }
    val guard = remember(connectionId) { connectionId?.let { session.mobileDraftGuard(it) } }
    LaunchedEffect(connectionId, attempt) {
        val profile = connectionId?.let { session.mobileAccountRequest(it) { client -> client.invitationProfile(ui.id) } }
        if (profile != null && Invitation.valid(profile.sender) && ui.link(profile.code).isNotEmpty()) {
            sender = profile.sender
            referral = profile.code
        }
        loading = false
    }
    val email = address.trim().lowercase()
    val canMail = Invitation.valid(email)
    val error = when {
        email == sender -> ui["self"]
        email.isNotEmpty() && !canMail -> ui["invalid"]
        else -> ""
    }
    fun identify(key: String, value: String) = ui[key].replace("{email}", "\u2066$value\u2069")
    fun submit() {
        if (loading || failedLookup || busy || result.isNotEmpty() || !Invitation.valid(email) || error.isNotEmpty()) return
        val from = sender
        if (from == null || connectionId == null || referral == null) return
        busy = true
        scope.launch {
            try {
                result = session.mobileAccountRequest(connectionId) { client ->
                    if (guard?.invoke() != true) return@mobileAccountRequest "signedOut"
                    try {
                        client.inviteFriend(from, email, letter.id)
                        "accepted"
                    } catch (error: APIError.Status) {
                        when (error.code) {
                            400 -> "invalid"
                            401, 403 -> "signedOut"
                            429 -> "limit"
                            else -> "failed"
                        }
                    }
                } ?: "failed"
            } finally { busy = false }
        }
    }

    AlertDialog(
        onDismissRequest = close,
        icon = {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                Image(painterResource(R.drawable.startupbot_logo), contentDescription = null, modifier = Modifier.size(52.dp))
                if (result != "accepted") {
                    val left = if (LocalLayoutDirection.current == LayoutDirection.Rtl) Alignment.TopEnd else Alignment.TopStart
                    Box(Modifier.align(left)) {
                        IconButton(
                            onClick = { picking = true }, enabled = !busy,
                            modifier = Modifier.semantics { contentDescription = ui["language"] + ", " + letter.label },
                        ) { LanguageGlobe() }
                        DropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                            rows.forEach { row ->
                                val isCurrent = row.id == letter.id
                                DropdownMenuItem(
                                    text = { Text(row.label) },
                                    modifier = Modifier.semantics { selected = isCurrent },
                                    trailingIcon = { if (isCurrent) Icon(Icons.Filled.Check, contentDescription = null) },
                                    onClick = {
                                        letter = row
                                        picking = false
                                        if (result == "finish") result = ""
                                    },
                                )
                            }
                        }
                    }
                }
            }
        },
        title = { Text(ui["title"]) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (result == "accepted") {
                    Text(identify("accepted", email))
                } else if (connectionId == null) {
                    Text(ui["signedOut"])
                    ReferralDashboard(ui)
                } else {
                    Row(
                        Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                            OutlinedTextField(
                                value = address, onValueChange = { address = it; result = "" }, readOnly = busy,
                                label = { Text(ui["email"]) }, singleLine = true, isError = error.isNotEmpty(),
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                                modifier = Modifier.weight(1f),
                            )
                        }
                        if (loading || busy) {
                            CircularProgressIndicator(Modifier.size(32.dp))
                        } else {
                            Button(
                                onClick = ::submit, enabled = !failedLookup && canMail && error.isEmpty() && result.isEmpty(),
                                modifier = Modifier.widthIn(max = 104.dp),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                            ) {
                                Text(ui["send"])
                            }
                        }
                    }
                    if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
                    else if (result.isNotEmpty()) Text(ui[result])
                    HorizontalDivider()
                    if (failedLookup) {
                        Text(ui["lookupFailed"])
                        TextButton(onClick = { loading = true; attempt++ }) { Text(context.getString(R.string.ui_retry)) }
                    } else if (!loading) {
                        referral?.let { ShareInvitation(letter, ui, it) }
                        ReferralDashboard(ui)
                    }
                }
            }
        },
        confirmButton = {
            if (result == "accepted") TextButton(onClick = close) { Text(ui["done"]) }
        },
        dismissButton = { if (result != "accepted") TextButton(onClick = close) { Text(ui["close"]) } },
    )
}

@Composable
private fun LanguageGlobe() {
    val color = LocalContentColor.current
    Canvas(Modifier.size(22.dp)) {
        val stroke = Stroke(1.6.dp.toPx())
        val radius = (size.minDimension - stroke.width) / 2
        drawCircle(color, radius, style = stroke)
        val oval = Size(radius, 2 * radius)
        drawOval(color, center - Offset(radius / 2, radius), oval, style = stroke)
        val edge = Offset(radius, 0f)
        drawLine(color, center - edge, center + edge, stroke.width)
    }
}

private fun openInvitation(context: Context, intent: Intent): Boolean = try {
    context.startActivity(intent)
    true
} catch (_: android.content.ActivityNotFoundException) {
    false
} catch (_: SecurityException) {
    false
}

@Composable
private fun ReferralDashboard(ui: Invitation) {
    val context = LocalContext.current
    val url = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account#referrals=" + ui.id
    var failed by remember { mutableStateOf(false) }
    TextButton(onClick = { failed = !openInvitation(context, Intent(Intent.ACTION_VIEW, Uri.parse(url))) }) {
        Text(ui["dashboard"])
    }
    if (failed) Text(ui["shareFailed"])
}

@Composable
private fun ShareInvitation(letter: Invitation, ui: Invitation, code: String) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var feedback by remember(letter) { mutableStateOf("") }
    val installed = remember(letter) {
        (letter.apps + invitationPackages.keys).distinct()
            .filter { letter.shareIntent(it, code).resolveActivity(context.packageManager) != null }
    }
    fun launch(intent: Intent) {
        feedback = if (openInvitation(context, intent)) "" else ui["shareFailed"]
    }
    FlowRow(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
        installed.forEach { app ->
            TextButton(onClick = { launch(letter.shareIntent(app, code)) }) { Text(app) }
        }
        if (letter.smsIntent(code).resolveActivity(context.packageManager) != null) {
            TextButton(onClick = { launch(letter.smsIntent(code)) }) { Text("SMS") }
        }
        TextButton(onClick = { launch(Intent.createChooser(letter.shareIntent(code = code), ui["share"])) }) { Text(ui["share"]) }
        TextButton(onClick = {
            scope.launch {
                try {
                    clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(ui["copy"], letter.link(code))))
                    feedback = ui["copied"]
                } catch (_: SecurityException) { feedback = ui["copyFailed"] }
            }
        }) { Text(ui["copy"]) }
    }
    if (feedback.isNotEmpty()) Text(feedback, style = MaterialTheme.typography.bodySmall)
}
