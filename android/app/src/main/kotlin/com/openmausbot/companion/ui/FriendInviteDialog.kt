package com.openmausbot.companion.ui

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Share
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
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
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextDirection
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
    private val aliases = data.getJSONArray("aliases")
    operator fun get(key: String): String = data.getJSONObject("strings").getString(key)
    fun matches(code: String) = id == code || data.getString("tag").equals(code, true) ||
        (0 until aliases.length()).any { aliases.getString(it) == code }
    fun link(code: String?) = if (code != null && code.matches(Regex("[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24}")))
        "https://app.startupbot.ai/" + (if (code.length == 10) code else "invite/$code/en") else ""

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

internal fun Invitation.shareIntent(code: String) = Intent(Intent.ACTION_SEND).apply {
    type = "text/plain"
    putExtra(Intent.EXTRA_TEXT, link(code))
}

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
    var address by remember { mutableStateOf("") }
    var sender by remember(connectionId) { mutableStateOf<String?>(null) }
    var referral by remember(connectionId) { mutableStateOf<String?>(null) }
    var loading by remember(connectionId) { mutableStateOf(true) }
    var attempt by remember(connectionId) { mutableIntStateOf(0) }
    val failedLookup = connectionId != null && !loading && referral == null
    var busy by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf("") }
    val guard = remember(connectionId) { connectionId?.let { session.mobileDraftGuard(it) } }
    var publishedTitle by remember(connectionId, ui.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(connectionId, ui.id, attempt) {
        val profile = connectionId?.let { session.mobileAccountRequest(it) { client -> client.invitationProfile(ui.id) } }
        if (profile != null && Invitation.valid(profile.sender) && ui.link(profile.code).isNotEmpty()) {
            sender = profile.sender
            referral = profile.code
            publishedTitle = profile.title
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

    Dialog(
        onDismissRequest = { if (!busy) close() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        InvitationCard(
            rows, ui, letter, InviteContent(address, error, result, connectionId != null, referral, loading, busy, publishedTitle),
            onLetter = { letter = it },
            onAddress = { address = it; result = "" },
            onSubmit = ::submit, onRetry = { loading = true; attempt++ }, onClose = close,
        )
    }
}

internal data class InviteContent(
    val address: String, val error: String, val result: String, val signedIn: Boolean,
    val referral: String?, val loading: Boolean, val busy: Boolean,
    val title: String? = null,
)

@Composable
internal fun InvitationCard(
    rows: List<Invitation>, ui: Invitation, letter: Invitation, state: InviteContent,
    onLetter: (Invitation) -> Unit, onAddress: (String) -> Unit,
    onSubmit: () -> Unit, onRetry: () -> Unit, onClose: () -> Unit,
) {
    val accepted = state.result == "accepted"
    val compact = LocalConfiguration.current.screenHeightDp < 440
    val scale = LocalDensity.current.fontScale
    val colors = MaterialTheme.colorScheme
    BoxWithConstraints(Modifier.imePadding().padding(horizontal = 16.dp, vertical = 12.dp).widthIn(max = 484.dp).fillMaxWidth()) {
        val inset = if (maxWidth < 340.dp) 16.dp else 22.dp
        val hero = if (compact) 80.dp else if (maxWidth >= 440.dp) 128.dp else 110.dp
        val stacked = scale > 1.35f || (maxWidth < 350.dp && ui["send"].length > 7)
        Surface(shape = RoundedCornerShape(24.dp), color = colors.surface, modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                InviteBanner(rows, ui, letter, hero, state.signedIn && !accepted, state.busy, onLetter, onClose)
                Column(
                    Modifier.fillMaxWidth().padding(inset),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(18.dp),
                ) {
                    Text(state.title ?: ui["title"], style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                    when {
                        accepted -> {
                            Text(ui["accepted"].replace("{email}", "\u2066${state.address.trim().lowercase()}\u2069"), textAlign = TextAlign.Center)
                            InviteActionIcon(ui["done"], onClose) {
                                Icon(Icons.Filled.Check, contentDescription = null, modifier = Modifier.size(20.dp))
                            }
                        }
                        !state.signedIn -> Text(ui["signedOut"], textAlign = TextAlign.Center)
                        else -> {
                            InvitationEmail(ui, state, stacked, onAddress, onSubmit)
                            HorizontalDivider(color = colors.onSurface.copy(alpha = 0.14f))
                            when {
                                state.loading -> CircularProgressIndicator(Modifier.size(24.dp))
                                state.referral == null -> {
                                    Text(ui["lookupFailed"], textAlign = TextAlign.Center)
                                    TextButton(onClick = onRetry) { Text(LocalContext.current.getString(R.string.ui_retry)) }
                                }
                                else -> ShareInvitation(letter, ui, state.referral)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun inviteButtonColors() = ButtonDefaults.buttonColors(
    containerColor = MaterialTheme.colorScheme.onSurface, contentColor = MaterialTheme.colorScheme.surface,
    disabledContainerColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f),
    disabledContentColor = MaterialTheme.colorScheme.surface,
)

@Composable
private fun InviteBanner(
    rows: List<Invitation>, ui: Invitation, letter: Invitation, height: Dp, canSelect: Boolean,
    busy: Boolean, onLetter: (Invitation) -> Unit, onClose: () -> Unit,
) {
    var picking by remember { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    val dark = colors.surface.luminance() < 0.5f
    val gradient = if (dark) listOf(Color(0xFF243D66), Color(0xFF30304A))
        else listOf(Color(0xFF9EC7F2), Color(0xFFD6E6FA), Color(0xFFEBEBF5))
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val button = Modifier.size(40.dp).background(colors.surface.copy(alpha = 0.74f), CircleShape)
    Box(Modifier.fillMaxWidth().height(height).background(Brush.linearGradient(gradient)).padding(8.dp)) {
        Image(
            painterResource(R.drawable.startupbot_logo), contentDescription = null,
            modifier = Modifier.align(Alignment.Center).size(height * (0.618f / 0.81f)),
        )
        if (canSelect) {
            Box(Modifier.align(if (rtl) Alignment.TopEnd else Alignment.TopStart)) {
                IconButton(
                    onClick = { picking = true }, enabled = !busy,
                    modifier = Modifier.semantics { contentDescription = ui["language"] + ", " + letter.label },
                ) { Box(button, contentAlignment = Alignment.Center) { LanguageGlobe() } }
                DropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                    rows.forEach { row ->
                        val isCurrent = row.id == letter.id
                        DropdownMenuItem(
                            text = { Text(row.label) }, modifier = Modifier.semantics { selected = isCurrent },
                            trailingIcon = { if (isCurrent) Icon(Icons.Filled.Check, contentDescription = null) },
                            onClick = { onLetter(row); picking = false },
                        )
                    }
                }
            }
        }
        IconButton(
            onClick = onClose, enabled = !busy,
            modifier = Modifier.align(if (rtl) Alignment.TopStart else Alignment.TopEnd),
        ) {
            Box(button, contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.Close, contentDescription = ui["close"], modifier = Modifier.size(21.dp))
            }
        }
    }
}

@Composable
private fun InvitationEmail(
    ui: Invitation, state: InviteContent, stacked: Boolean, onAddress: (String) -> Unit, onSubmit: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val enabled = !state.loading && !state.busy && state.referral != null && state.error.isEmpty() &&
        state.result.isEmpty() && Invitation.valid(state.address.trim().lowercase())
    val field: @Composable (Modifier) -> Unit = { modifier ->
        CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
            OutlinedTextField(
                value = state.address, onValueChange = onAddress, readOnly = state.busy, singleLine = true,
                placeholder = { Text("alex@example.com", maxLines = 1) },
                shape = RoundedCornerShape(12.dp), isError = state.error.isNotEmpty(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = colors.surfaceContainer, unfocusedContainerColor = colors.surfaceContainer,
                    unfocusedBorderColor = colors.outline,
                ),
                modifier = modifier.semantics { contentDescription = ui["email"] },
            )
        }
    }
    val send: @Composable () -> Unit = {
        Button(onClick = onSubmit, enabled = enabled, colors = inviteButtonColors(),
            modifier = Modifier.heightIn(min = 48.dp), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp)) {
            if (state.busy) CircularProgressIndicator(Modifier.size(20.dp), color = LocalContentColor.current)
            else Text(ui["send"], textAlign = TextAlign.Center)
        }
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(ui["email"], style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
        if (stacked) {
            field(Modifier.fillMaxWidth())
            Box(Modifier.align(Alignment.CenterHorizontally)) { send() }
        } else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                field(Modifier.weight(1f))
                send()
            }
        }
        if (state.error.isNotEmpty()) Text(state.error, color = colors.error)
        else if (state.result.isNotEmpty()) Text(ui[state.result], color = colors.error)
    }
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
private fun ShareInvitation(letter: Invitation, ui: Invitation, code: String) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var feedback by remember(letter) { mutableStateOf("") }
    val link = letter.link(code)
    if (link.isEmpty()) return
    SelectionContainer {
        Text(
            buildAnnotatedString {
                append(link)
                val start = link.indexOf(code)
                addStyle(SpanStyle(fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface), start, start + code.length)
            },
            style = MaterialTheme.typography.bodySmall.copy(
                fontFamily = FontFamily.Monospace, textDirection = TextDirection.Ltr, letterSpacing = 0.sp,
            ),
            textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer, RoundedCornerShape(12.dp))
                .padding(horizontal = 8.dp, vertical = 14.dp),
        )
    }
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        InviteActionIcon(if (feedback == ui["copied"]) feedback else ui["copy"], onClick = {
            scope.launch {
                try {
                    clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(ui["copy"], link)))
                    feedback = ui["copied"]
                } catch (_: SecurityException) { feedback = ui["copyFailed"] }
            }
        }) {
            if (feedback == ui["copied"]) Icon(Icons.Filled.Check, null, Modifier.size(18.dp))
            else CopyLinkIcon()
        }
        FilledTonalIconButton(onClick = {
            val chooser = Intent.createChooser(letter.shareIntent(code), ui["share"])
            feedback = if (openInvitation(context, chooser)) "" else ui["shareFailed"]
        }, modifier = Modifier.size(48.dp), colors = IconButtonDefaults.filledTonalIconButtonColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainer,
            contentColor = MaterialTheme.colorScheme.onSurface,
        )) { Icon(Icons.Filled.Share, contentDescription = ui["share"], modifier = Modifier.size(20.dp)) }
    }
    if (feedback.isNotEmpty() && feedback != ui["copied"]) Text(feedback, style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun InviteActionIcon(label: String, onClick: () -> Unit, icon: @Composable () -> Unit) {
    FilledTonalIconButton(
        onClick = onClick,
        modifier = Modifier.size(48.dp).semantics { contentDescription = label },
        colors = IconButtonDefaults.filledTonalIconButtonColors(
            containerColor = MaterialTheme.colorScheme.onSurface, contentColor = MaterialTheme.colorScheme.surface,
        ),
        content = icon,
    )
}

@Composable
private fun CopyLinkIcon() {
    val color = LocalContentColor.current
    Canvas(Modifier.size(18.dp)) {
        val stroke = Stroke(1.6.dp.toPx())
        val radius = 4.dp.toPx()
        val diameter = Size(radius * 2, radius * 2)
        drawArc(color, 60f, 240f, false, Offset(1.dp.toPx(), center.y - radius), diameter, style = stroke)
        drawArc(color, 240f, 240f, false, Offset(size.width - stroke.width / 2 - diameter.width, center.y - radius), diameter, style = stroke)
        val edge = Offset(radius, 0f)
        drawLine(color, center - edge, center + edge, stroke.width)
    }
}
