// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.onboarding

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import com.openmausbot.companion.ui.renderFixture
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.ui.MobileChatEntry
import com.openmausbot.companion.ui.ProviderConfirmationDetails
import com.openmausbot.companion.ui.SignInSecretField
import com.openmausbot.companion.ui.CameraAccess
import com.openmausbot.companion.ui.ScannerLayout
import com.openmausbot.companion.ui.BotPickerHeader
import com.openmausbot.companion.ui.LocalCompanion
import com.openmausbot.companion.ui.MobileFormDialog
import com.openmausbot.companion.ui.ShareAction
import com.openmausbot.companion.ui.ShareConsentPrompt
import com.openmausbot.companion.ui.RosterBar
import com.openmausbot.companion.ui.RosterBottomBar
import com.openmausbot.companion.ui.ShareText
import com.openmausbot.companion.ui.WelcomeScreen
import com.openmausbot.companion.ui.discoveryPermissionHint
import com.openmausbot.companion.ui.personalInboxOrigin
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w320dp-h540dp")
class LocalizationLayoutTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun providerConfirmationCanScrollPastTheCostToTheHistorySizeAtLargeType() {
        val details = "OpenRouter · example/long-model-name\n" +
            "Die Nachricht wird an den ausgewählten Anbieter weitergeleitet. Es können Kosten anfallen. ".repeat(3) +
            "\nNachrichten · 12 · 32 100 B\nNeuer Chat · 1 · 250 B"
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.8f)) {
                Box(Modifier.size(264.dp, 144.dp)) { ProviderConfirmationDetails(details) }
            }
        }
        val body = compose.onNode(androidx.compose.ui.test.SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange))
        val range = body.fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange]
        assertTrue(range.maxValue() > 0f)
        body.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, range.maxValue()) }
        compose.waitForIdle()
        assertEquals(range.maxValue(), range.value())
        checkText("de", details, scroll = false)
    }

    private fun checkText(language: String, text: String, scroll: Boolean = true) {
        val node = compose.onNodeWithText(text, useUnmergedTree = true)
        if (scroll) node.performScrollTo()
        node.assertIsDisplayed()
        val results = mutableListOf<TextLayoutResult>()
        node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(results) }
        val layout = results.single()
        assertFalse(layout.didOverflowHeight, "$language $text")
        assertEquals(text.length, layout.getLineEnd(layout.lineCount - 1), "$language $text")
        for (line in 0 until layout.lineCount) {
            assertFalse(layout.isLineEllipsized(line), "$language $text")
            val lineWidth = layout.getLineRight(line) - layout.getLineLeft(line)
            assertTrue(lineWidth <= layout.size.width + 1f, "$language $text $lineWidth vs ${layout.size.width}")
        }
    }

    @Test fun signInHugsShortCodeFormsEvenOnTallScreens() {
        compose.setContent {
            com.openmausbot.companion.ui.LoginViewport(
                Modifier.size(320.dp, 540.dp),
                confirm = { Text("Terms"); TextButton(onClick = {}) { Text("Sign in") } },
            ) { Text("Email code") }
        }
        val field = compose.onNodeWithText("Email code").getUnclippedBoundsInRoot()
        val terms = compose.onNodeWithText("Terms").getUnclippedBoundsInRoot()
        val submit = compose.onNodeWithText("Sign in").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(terms.top >= field.bottom && terms.top - field.bottom <= 13.dp)
        assertTrue(submit.top >= terms.bottom && submit.top - terms.bottom <= 13.dp)
    }

    @Test fun scannerActionsStayReachableAtLargeTypeAcrossLanguages() = scannerLayout(320, listOf(520, 280))

    @Test @Config(qualifiers = "w540dp-h320dp-land")
    fun scannerActionsInLandscape() = scannerLayout(540, listOf(320))

    private fun scannerLayout(width: Int, heights: List<Int>) {
        val activity = compose.activity
        val tag = mutableStateOf("en")
        val access = mutableStateOf(CameraAccess.UNKNOWN)
        val failed = mutableStateOf(false)
        val height = mutableStateOf(heights.first())
        var settings = 0
        var cancels = 0
        fun localized(language: String) = activity.createConfigurationContext(
            android.content.res.Configuration(activity.resources.configuration).apply {
                setLocale(java.util.Locale.forLanguageTag(language))
            },
        )
        compose.setContent {
            val context = localized(tag.value)
            val configuration = context.resources.configuration
            val rtl = configuration.layoutDirection == android.view.View.LAYOUT_DIRECTION_RTL
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, 1.5f),
                androidx.compose.ui.platform.LocalLayoutDirection provides
                    if (rtl) androidx.compose.ui.unit.LayoutDirection.Rtl else androidx.compose.ui.unit.LayoutDirection.Ltr,
                androidx.compose.ui.platform.LocalContext provides context,
                androidx.compose.ui.platform.LocalConfiguration provides configuration,
            ) {
                Box(Modifier.size(width.dp, height.value.dp)) {
                    ScannerLayout(
                        access.value, failed.value,
                        onCancel = { cancels++ },
                        openSettings = { settings++ },
                    ) { error("No camera expected") }
                }
            }
        }
        for (language in "en de es fr hi ja pt-BR zh zh-TW uk vi tr pl ru it ko id th fa".split(" ")) {
            val context = localized(language)
            fun item(id: Int) = compose.onNodeWithText(context.getString(id))
            fun visibleText(id: Int) = checkText(language, context.getString(id))
            for (h in heights) {
                compose.runOnIdle {
                    tag.value = language
                    height.value = h
                    access.value = CameraAccess.UNKNOWN
                    failed.value = false
                    cancels = 0
                    settings = 0
                }
                val cancel = item(R.string.ui_cancel).assertIsDisplayed().getUnclippedBoundsInRoot()
                val title = item(R.string.ui_scan_qr_code).assertIsDisplayed().getUnclippedBoundsInRoot()
                assertTrue(cancel.bottom - cancel.top >= 48.dp, "$language $cancel")
                assertTrue(maxOf(title.bottom, cancel.bottom) <= h.dp, "$language $title")
                if (language == "fa") assertTrue(title.right < cancel.left, "$language $title $cancel")
                else assertTrue(cancel.right < title.left, "$language $title $cancel")
                checkText(language, context.getString(R.string.ui_scan_qr_code), scroll = false)
                checkText(language, context.getString(R.string.ui_cancel), scroll = false)
                visibleText(R.string.ui_requesting_camera_access)
                visibleText(R.string.ui_allow_camera_access_to_scan_the_pairing_qr_code_shown_by_startup)
                compose.runOnIdle { access.value = CameraAccess.DENIED }
                visibleText(R.string.ui_camera_access_needed)
                visibleText(R.string.pairing_camera_denied)
                val button = item(R.string.ui_open_settings).performScrollTo().assertIsDisplayed().assertIsEnabled()
                val bounds = button.getUnclippedBoundsInRoot()
                assertTrue(bounds.bottom - bounds.top >= 48.dp, "$language $bounds")
                assertTrue(bounds.left >= 23.dp && bounds.right <= (width - 23).dp, "$language $bounds")
                button.performClick()
                compose.runOnIdle {
                    assertEquals(1, settings)
                    failed.value = true
                    access.value = CameraAccess.GRANTED
                }
                visibleText(R.string.ui_scanner_unavailable)
                visibleText(R.string.pairing_camera_failed)
                item(R.string.ui_open_settings).assertDoesNotExist()
                item(R.string.ui_cancel).assertIsDisplayed().performClick()
                compose.runOnIdle { assertEquals(1, cancels) }
            }
        }
    }

    @Test @Config(qualifiers = "ru-w320dp-h540dp")
    fun longAuthenticatorLabelDoesNotMoveSignInWhenTyping() {
        val value = mutableStateOf("")
        val label = compose.activity.getString(R.string.mobile_native_factor)
        val action = compose.activity.getString(R.string.mobile_sign_in)
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                Column(Modifier.width(272.dp)) {
                    SignInSecretField(value.value, { value.value = it }, label, true,
                        KeyboardOptions(keyboardType = KeyboardType.Password))
                    TextButton(onClick = {}) { Text(action) }
                }
            }
        }
        val field = compose.onNodeWithText(label)
        assertTrue(SemanticsProperties.Password in field.fetchSemanticsNode().config)
        val button = compose.onNodeWithText(action)
        val before = button.getUnclippedBoundsInRoot()
        field.performTextInput("123456")
        compose.waitForIdle()
        assertEquals("123456", value.value)
        assertEquals(before, button.getUnclippedBoundsInRoot())
    }

    @Test fun germanRosterSearchStaysNamedAndCancellableAtLargeType() {
        val context = compose.activity.createConfigurationContext(
            android.content.res.Configuration(compose.activity.resources.configuration).apply {
                setLocale(java.util.Locale.GERMAN)
            },
        )
        val bar = mutableStateOf(RosterBar(searchOpen = true))
        val hint = context.getString(R.string.ui_search_hint)
        compose.setContent {
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, 1.8f),
                androidx.compose.ui.platform.LocalContext provides context,
                androidx.compose.ui.platform.LocalConfiguration provides context.resources.configuration,
            ) {
                RosterBottomBar(emptyList(), bar.value, { bar.value = it }, {}, Modifier.width(320.dp))
            }
        }
        val field = compose.onNode(hasSetTextAction() and hasContentDescription(hint))
        field.assertIsDisplayed().performTextInput("Beispiel")
        field.assertIsDisplayed()
        val cancel = compose.onNodeWithContentDescription(context.getString(R.string.ui_cancel))
        val bounds = cancel.assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(bounds.right - bounds.left >= 48.dp && bounds.bottom - bounds.top >= 48.dp && bounds.right <= 320.dp)
        cancel.performClick()
        compose.runOnIdle { assertEquals(RosterBar(), bar.value) }
    }

    @Test fun shareConsentOffersAChoiceBeforeSelectingADestination() {
        val mobile = mutableStateOf(false)
        val actions = mutableListOf<String>()
        compose.setContent {
            Column {
                ShareConsentPrompt(mobile.value, onCancel = { actions.add("cancel") }) { actions.add("allow") }
            }
        }
        fun text(id: Int) = compose.onNodeWithText(compose.activity.getString(id))
        text(R.string.startupbot_paired_examples).assertIsDisplayed()
        text(R.string.ui_send).assertDoesNotExist()
        text(R.string.ui_not_now).performClick()
        compose.runOnIdle {
            assertEquals(listOf("cancel"), actions)
            mobile.value = true
        }
        text(R.string.startupbot_chat_disclosure).assertIsDisplayed()
        text(R.string.startupbot_sharing).performClick()
        compose.runOnIdle { assertEquals(listOf("cancel", "allow"), actions) }
    }

    @Test fun shareActionsAndFileLimitsRespectEachLocaleAtLargeType() {
        val activity = compose.activity
        val tag = mutableStateOf("en")
        val action = mutableStateOf(R.string.ui_send)
        val history = mutableListOf<String>()
        fun localized(language: String) = activity.createConfigurationContext(
            android.content.res.Configuration(activity.resources.configuration).apply {
                setLocale(java.util.Locale.forLanguageTag(language))
            },
        )
        compose.setContent {
            val context = localized(tag.value)
            val configuration = context.resources.configuration
            val rtl = configuration.layoutDirection == android.view.View.LAYOUT_DIRECTION_RTL
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, 1.5f),
                androidx.compose.ui.platform.LocalLayoutDirection provides
                    if (rtl) androidx.compose.ui.unit.LayoutDirection.Rtl else androidx.compose.ui.unit.LayoutDirection.Ltr,
                androidx.compose.ui.platform.LocalContext provides context,
                androidx.compose.ui.platform.LocalConfiguration provides configuration,
            ) {
                androidx.compose.foundation.layout.Column(Modifier.size(320.dp, 450.dp)) {
                    ShareAction(
                        failed = action.value != R.string.ui_send,
                        retryDelivery = action.value == R.string.ui_retry_send,
                        canSend = true,
                        onRetry = { history.add("retry") },
                        onSend = { history.add("send") },
                    )
                    Text(ShareText(R.string.share_file_limit, listOf("Budget.xlsx", 12)).localized())
                }
            }
        }
        for (language in "en de es fr hi ja pt-BR zh zh-TW uk vi tr pl ru it ko id th fa".split(" ")) {
            val context = localized(language)
            for (id in listOf(R.string.ui_send, R.string.ui_try_again, R.string.ui_retry_send)) {
                compose.runOnIdle {
                    tag.value = language
                    action.value = id
                    history.clear()
                }
                val button = compose.onNodeWithText(context.getString(id)).assertIsDisplayed().assertIsEnabled()
                val bounds = button.getUnclippedBoundsInRoot()
                assertEquals(20f, bounds.left.value, 1f, language)
                assertEquals(300f, bounds.right.value, 1f, language)
                assertTrue(bounds.bottom - bounds.top >= 48.dp, "$language $bounds")
                button.performClick()
                compose.runOnIdle {
                    assertEquals(listOf(if (id == R.string.ui_send) "send" else "retry"), history.toList(), language)
                }
            }
            val notice = context.getString(R.string.share_file_limit, "\u2068Budget.xlsx\u2069", 12)
            compose.onNodeWithText(notice).assertIsDisplayed()
        }
    }

    @Test fun pickerActionsDoNotCoverLongTitlesInEitherDirection() {
        val locale = mutableStateOf("en")
        val grouping = mutableStateOf(false)
        val activity = compose.activity
        fun context(tag: String) = activity.createConfigurationContext(
            android.content.res.Configuration(activity.resources.configuration).apply {
                setLocale(java.util.Locale.forLanguageTag(tag))
            },
        )
        val section = listOf(R.string.ui_organize_bots, R.string.ui_done, R.string.ui_save)
        val group = listOf(R.string.ui_new_group, R.string.ui_cancel, R.string.ui_create)
        compose.setContent {
            val tag = locale.value
            val direction = if (tag == "fa") androidx.compose.ui.unit.LayoutDirection.Rtl else androidx.compose.ui.unit.LayoutDirection.Ltr
            val (title, cancel, save) = (if (grouping.value) group else section).map { context(tag).getString(it) }
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, 1.5f),
                androidx.compose.ui.platform.LocalLayoutDirection provides direction,
            ) {
                Box(Modifier.size(320.dp, 240.dp)) {
                    BotPickerHeader(title, cancel, save, canDismiss = true, canSave = true, onDismiss = {}, onSave = {})
                }
            }
        }
        val tags = "en de es fr hi ja pt-BR zh zh-TW uk vi tr pl ru it ko id th fa".split(" ")
        for (tag in tags) for (items in listOf(section, group)) {
            compose.runOnIdle {
                locale.value = tag
                grouping.value = items === group
            }
            val (heading, cancel, save) = items.map { id ->
                val text = context(tag).getString(id)
                val node = compose.onNodeWithText(text, useUnmergedTree = true)
                node.assertIsDisplayed()
                val results = mutableListOf<TextLayoutResult>()
                node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(results) }
                val layout = results.single()
                assertFalse(layout.didOverflowHeight, "$tag $text")
                assertEquals(text.length, layout.getLineEnd(layout.lineCount - 1), "$tag $text")
                for (line in 0 until layout.lineCount) {
                    val width = layout.getLineRight(line) - layout.getLineLeft(line)
                    assertFalse(layout.isLineEllipsized(line), "$tag $text")
                    assertTrue(width <= layout.size.width + 1f, "$tag $text $width vs ${layout.size.width}")
                }
                node.getUnclippedBoundsInRoot()
            }
            assertTrue(heading.bottom <= minOf(cancel.top, save.top), tag)
            assertTrue(if (tag == "fa") save.right <= cancel.left else cancel.right <= save.left, tag)
            assertTrue(heading.left >= 12.dp && heading.right <= 308.dp, tag)
        }
    }

    @Test @Config(qualifiers = "fa-w320dp-h540dp")
    fun longConsentAndActionsScrollInRtl() {
        val context = compose.activity
        val consent = context.getString(R.string.ai_schedule_consent)
        val approve = context.getString(R.string.ai_schedule_enable)
        val cancel = context.getString(R.string.ui_cancel)
        val amount = context.getString(R.string.ai_schedule_total, "USD 0.012345")
        var approved = false
        var dismissed = false
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                MobileFormDialog(
                    title = context.getString(R.string.ai_schedule_review),
                    close = { dismissed = true },
                    body = {
                        Text(consent)
                        Text("example ".repeat(250))
                        Text(amount)
                    },
                    confirm = { TextButton({ approved = true }) { Text(approve) } },
                    dismiss = { TextButton({ dismissed = true }) { Text(cancel) } },
                )
            }
        }
        for (copy in listOf(consent, amount, approve)) {
            compose.onNodeWithText(copy).performScrollTo().assertIsDisplayed()
        }
        compose.onNodeWithText(cancel).performScrollTo().performClick()
        assertTrue(dismissed)
        assertFalse(approved)
    }

    @Test fun discoveryHintUsesReadablePermissionNames() {
        val context = compose.activity
        val unknown = discoveryPermissionHint(context, listOf("android.permission.MISSING_FOR_TEST"))
        assertEquals(context.getString(R.string.pairing_discovery_off), unknown)
        val known = discoveryPermissionHint(context, listOf(android.Manifest.permission.NEARBY_WIFI_DEVICES))
        assertTrue(known.isNotBlank())
        assertFalse(known.contains("android.permission."))
    }

    @Test @Config(qualifiers = "fr-w320dp-h540dp")
    fun discoveryHintUsesLocalizedListsOrTheFallbackForMissingLabels() {
        val context = compose.activity
        val manager = org.robolectric.Shadows.shadowOf(context.packageManager)
        fun provide(name: String, label: String) {
            manager.addPermissionInfo(android.content.pm.PermissionInfo().apply {
                this.name = name
                packageName = context.packageName
                nonLocalizedLabel = label
            })
        }
        provide("fixture.nearby", "A")
        provide("fixture.network", "B")
        val network = discoveryPermissionHint(context, listOf("fixture.network"))
        assertEquals(context.getString(R.string.pairing_discovery_permission, "B"), network)
        val mixed = discoveryPermissionHint(context, listOf("fixture.nearby", "fixture.network"))
        assertEquals(context.getString(R.string.pairing_discovery_permission, "A et B"), mixed)
        val partial = discoveryPermissionHint(context, listOf("fixture.network", "fixture.unavailable"))
        assertEquals(context.getString(R.string.pairing_discovery_off), partial)
    }

    private fun narrowScreen(tag: String) {
        val scene = OnboardingScene()
        val showCodeFixture = mutableStateOf(false)
        val connection = requireNotNull(Connection.parse("https://example.invalid"))
        var requests = 0
        compose.setContent {
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, 1.5f),
                LocalCompanion provides scene.environment,
            ) {
                Box(Modifier.size(320.dp, 520.dp)) {
                    if (showCodeFixture.value) {
                        MobileChatEntry(
                            connection,
                            requestCode = { requests++; true },
                            requestDevice = { error("This fixture only requests a local email code") },
                        )
                    } else {
                        com.openmausbot.companion.ui.CompanionTheme(darkTheme = false) { WelcomeScreen({}, {}) }
                    }
                }
            }
        }
        compose.waitForIdle()
        val localized = compose.activity
        val direction = if (tag == "fa") android.view.View.LAYOUT_DIRECTION_RTL else android.view.View.LAYOUT_DIRECTION_LTR
        assertEquals(direction, localized.resources.configuration.layoutDirection, tag)
        val slogan = localized.getString(R.string.ui_onboardingcopy_welcome_subtitle)
        if (tag != "en") assertNotEquals("Build Your AI Team", slogan, tag)
        val signIn = R.string.mobile_sign_in
        val terms = R.string.startupbot_account_terms
        fun assertCompleteText(id: Int) = checkText(tag, localized.getString(id), scroll = id != signIn && id != terms)
        val actions = mutableListOf(R.string.ui_onboardingcopy_unpaired_home_connect, R.string.ui_not_now)
        val mobile = localized.getString(R.string.startupbot_mobile_origin).isNotEmpty()
        fun checkLoginOrder(email: Int) {
            val fields = listOf(email, R.string.mobile_send_code, R.string.mobile_native_password, signIn)
                .map { compose.onNodeWithText(localized.getString(it)).getUnclippedBoundsInRoot() }
            assertTrue(fields.zipWithNext().all { (above, below) -> above.bottom <= below.top }, "$tag $fields")
            compose.onNodeWithText(localized.getString(R.string.mobile_native_factor)).assertDoesNotExist()
            compose.onNodeWithText(localized.getString(R.string.mobile_otp)).assertDoesNotExist()
        }
        if (mobile) {
            checkLoginOrder(R.string.ui_login_your_email)
            checkText(tag, localized.getString(signIn))
            listOf(R.string.ui_language, R.string.ui_onboardingcopy_welcome_subtitle, R.string.mobile_device_login,
                R.string.ui_login_your_email, R.string.mobile_send_code, R.string.mobile_native_password,
                R.string.ui_login_see_more, R.string.provider_subscription_hint,
                R.string.ui_onboardingcopy_unpaired_home_connect).forEach(::assertCompleteText)
            compose.onNodeWithText(localized.getString(R.string.mobile_send_code)).assertIsNotEnabled()
            checkText(tag, "API")
            listOf("ChatGPT", "SuperGrok").forEach { compose.onNodeWithText(it).assertDoesNotExist() }
            val tiles = listOf("OpenAI", "Claude", "Gemini", "OpenRouter", "Grok", "DeepSeek").map { name ->
                val button = compose.onNodeWithText(name)
                button.assertHasClickAction()
                val icon = compose.onNode(hasTestTag("provider-vector-$name"), useUnmergedTree = true)
                    .assertIsDisplayed().getUnclippedBoundsInRoot()
                assertEquals(14f, (icon.right - icon.left).value, 1f, "$tag $name")
                assertEquals(14f, (icon.bottom - icon.top).value, 1f, "$tag $name")
                val label = compose.onNodeWithText(name, useUnmergedTree = true).getUnclippedBoundsInRoot()
                assertTrue(icon.bottom > label.top && icon.top < label.bottom &&
                    (icon.right <= label.left || label.right <= icon.left), "$tag $name $icon $label")
                val lines = mutableListOf<TextLayoutResult>()
                compose.onNodeWithText(name, useUnmergedTree = true)
                    .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(lines) }
                val shaped = lines.single()
                // Compose may report the full button width as the paragraph width.
                // Check the actual glyphs and final character against the label bounds.
                assertEquals(1, shaped.lineCount, "$tag $name")
                assertEquals(name.length, shaped.getLineEnd(0, visibleEnd = true), "$tag $name")
                assertFalse(shaped.isLineEllipsized(0) || shaped.didOverflowHeight, "$tag $name")
                assertTrue(shaped.getLineRight(0) - shaped.getLineLeft(0) <= shaped.size.width + 1, "$tag $name")
                button.getUnclippedBoundsInRoot().also {
                    assertTrue(it.bottom - it.top >= 48.dp && it.right - it.left >= 48.dp, "$tag $name $it")
                }
            }
            val rows = tiles.groupBy { it.top }.values
            assertTrue(rows.size in setOf(2, 3, 6) && rows.map { it.size }.distinct().size == 1, "$tag unbalanced provider rows $rows")
            for (row in rows) {
                assertTrue(row.sortedBy { it.left }.zipWithNext().all { (a, b) -> a.right <= b.left }, "$tag $row")
            }
            if (tag == "vi") compose.runOnIdle { compose.activity.renderFixture("welcome-vi-narrow-large") }
            for (id in listOf(signIn, R.string.ui_onboardingcopy_unpaired_home_connect)) {
                val button = compose.onNodeWithText(localized.getString(id))
                button.performScrollTo().assertIsDisplayed()
                if (id == signIn) button.assertIsNotEnabled()
                val bounds = button.getUnclippedBoundsInRoot()
                assertEquals(29f, bounds.left.value, 1f, tag)
                assertEquals(291f, bounds.right.value, 1f, tag)
                val minimum = if (id == signIn) 55.dp else 56.dp
                assertTrue(bounds.bottom - bounds.top >= minimum, "$tag touch target $bounds")
                val labels = mutableListOf<TextLayoutResult>()
                compose.onNodeWithText(localized.getString(id), useUnmergedTree = true)
                    .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(labels) }
                val style = labels.single().layoutInput.style
                assertEquals(androidx.compose.ui.text.font.FontWeight.Bold, style.fontWeight)
                assertEquals(com.openmausbot.companion.ui.CompanionType.title, style.fontSize)
            }
            if (tag == "vi") compose.runOnIdle { compose.activity.renderFixture("welcome-vi-narrow-large-actions") }
            compose.onNodeWithText(localized.getString(R.string.ui_login_see_more)).performScrollTo().performClick()
            for ((tag, name) in listOf("api-openai" to "OpenAI", "api-minimax" to "MiniMax")) {
                compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasTestTag(tag))
                compose.onNode(hasTestTag(tag) and hasText(name)).performScrollTo().assertIsDisplayed().assertHasClickAction()
            }
        } else {
            if (personalInboxOrigin(localized.getString(R.string.startupbot_inbox_origin)) != null) {
                actions += R.string.ui_messages
            }
            val content = listOf(
                R.string.ui_language,
                R.string.ui_onboardingcopy_welcome_subtitle,
                R.string.ui_your_chats_in_your_pocket,
                R.string.ui_pick_up_the_same_conversations_from_your_computer,
                R.string.ui_respond_when_a_bot_needs_you,
                R.string.ui_review_approvals_without_going_back_to_your_desk,
                R.string.ui_private_by_design,
                R.string.ui_you_choose_which_trusted_computer_this_phone_connects_to,
            )
            (actions + content).forEach(::assertCompleteText)
            for (action in actions) {
                val button = compose.onNodeWithText(localized.getString(action))
                button.performScrollTo().assertIsDisplayed()
                val bounds = button.getUnclippedBoundsInRoot()
                assertEquals(24f, bounds.left.value, 1f, tag)
                assertEquals(296f, bounds.right.value, 1f, tag)
                assertTrue(bounds.bottom - bounds.top >= 48.dp, "$tag touch target $bounds")
            }
        }
        compose.runOnIdle { showCodeFixture.value = true }
        fun action(id: Int) = compose.onNodeWithText(localized.getString(id)).apply {
            if (id != signIn && id != terms) performScrollTo()
        }.assertIsDisplayed()
        compose.onNodeWithText(localized.getString(R.string.mobile_device_login)).assertIsDisplayed().performClick()
        checkLoginOrder(R.string.mobile_email)
        listOf(R.string.mobile_email, R.string.mobile_send_code, R.string.mobile_native_password, android.R.string.cancel)
            .forEach(::assertCompleteText)
        checkText(tag, localized.getString(signIn))
        compose.onNodeWithText(localized.getString(signIn)).assertIsNotEnabled()
        action(R.string.mobile_send_code).assertIsNotEnabled()
        action(R.string.mobile_email).performTextInput("layout@example.invalid")
        compose.onNodeWithText(localized.getString(signIn)).assertIsNotEnabled()
        action(R.string.mobile_native_password).performTextInput("fixture")
        compose.onNodeWithText(localized.getString(signIn)).assertIsEnabled()
        action(R.string.mobile_native_password).performTextClearance()
        for (id in listOf(R.string.mobile_send_code, R.string.mobile_native_password, signIn, android.R.string.cancel)) {
            checkText(tag, localized.getString(id))
            val bounds = compose.onNodeWithText(localized.getString(id)).performScrollTo().assertIsDisplayed().getUnclippedBoundsInRoot()
            assertEquals(24f, bounds.left.value, 1f, tag)
            assertEquals(296f, bounds.right.value, 1f, tag)
            assertTrue(bounds.bottom - bounds.top >= 48.dp, "$tag $bounds")
        }
        assertEquals(0, requests, tag)
        action(R.string.mobile_send_code).assertIsEnabled().performClick()
        compose.waitForIdle()
        assertEquals(1, requests, tag)
        compose.onNodeWithText(localized.getString(R.string.startupbot_sign_in_without_ai)).assertDoesNotExist()
        (listOf(
            R.string.mobile_otp,
            R.string.mobile_change_email,
            terms,
        ) + signIn).forEach(::assertCompleteText)
        action(terms).assertHasClickAction()
        compose.onNodeWithText(localized.getString(R.string.startupbot_sign_in_with_ai)).assertDoesNotExist()
        compose.onNodeWithText(localized.getString(R.string.startupbot_chat_disclosure)).assertDoesNotExist()
        for (id in listOf(R.string.mobile_save_history, R.string.mobile_allow_drafts)) {
            compose.onNodeWithText(localized.getString(id)).assertDoesNotExist()
        }
        action(signIn).assertHasClickAction().assertIsNotEnabled()
        val beforeInput = action(signIn).getUnclippedBoundsInRoot()
        assertEquals(24f, beforeInput.left.value, 1f, tag)
        assertEquals(296f, beforeInput.right.value, 1f, tag)
        action(R.string.mobile_otp).performTextInput("12345678")
        assertTrue(beforeInput.bottom - beforeInput.top >= 55.dp, tag)
        assertEquals(beforeInput, action(signIn).getUnclippedBoundsInRoot(), tag)
        action(signIn).assertIsEnabled()
        action(R.string.mobile_otp).performTextClearance()
        action(signIn).assertIsNotEnabled()
        action(android.R.string.cancel).performClick()
        assertEquals(1, requests, tag)
    }

    @Test @Config(qualifiers = "en-w320dp-h540dp")
    fun enWelcome() = narrowScreen("en")

    @Test @Config(qualifiers = "de-w320dp-h540dp")
    fun deWelcome() = narrowScreen("de")

    @Test @Config(qualifiers = "es-w320dp-h540dp")
    fun esWelcome() = narrowScreen("es")

    @Test @Config(qualifiers = "fr-w320dp-h540dp")
    fun frWelcome() = narrowScreen("fr")

    @Test @Config(qualifiers = "hi-w320dp-h540dp")
    fun hiWelcome() = narrowScreen("hi")

    @Test @Config(qualifiers = "ja-w320dp-h540dp")
    fun jaWelcome() = narrowScreen("ja")

    @Test @Config(qualifiers = "pt-rBR-w320dp-h540dp")
    fun pt_brWelcome() = narrowScreen("pt-br")

    @Test @Config(qualifiers = "zh-w320dp-h540dp")
    fun zhWelcome() = narrowScreen("zh")

    @Test @Config(qualifiers = "zh-rTW-w320dp-h540dp")
    fun zh_twWelcome() = narrowScreen("zh-tw")

    @Test @Config(qualifiers = "uk-w320dp-h540dp")
    fun ukWelcome() = narrowScreen("uk")

    @Test @Config(qualifiers = "vi-w320dp-h540dp")
    fun viWelcome() = narrowScreen("vi")

    @Test @Config(qualifiers = "tr-w320dp-h540dp")
    fun trWelcome() = narrowScreen("tr")

    @Test @Config(qualifiers = "pl-w320dp-h540dp")
    fun plWelcome() = narrowScreen("pl")

    @Test @Config(qualifiers = "ru-w320dp-h540dp")
    fun ruWelcome() = narrowScreen("ru")

    @Test @Config(qualifiers = "it-w320dp-h540dp")
    fun itWelcome() = narrowScreen("it")

    @Test @Config(qualifiers = "ko-w320dp-h540dp")
    fun koWelcome() = narrowScreen("ko")

    @Test @Config(qualifiers = "in-w320dp-h540dp")
    fun idWelcome() = narrowScreen("id")

    @Test @Config(qualifiers = "th-w320dp-h540dp")
    fun thWelcome() = narrowScreen("th")

    @Test @Config(qualifiers = "fa-w320dp-h540dp")
    fun faWelcome() = narrowScreen("fa")
}
