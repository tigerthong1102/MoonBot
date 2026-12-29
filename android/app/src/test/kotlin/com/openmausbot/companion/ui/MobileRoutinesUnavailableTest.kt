package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.isOff
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.PhoneProvider
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MobileRoutinesUnavailableTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    @Config(qualifiers = "vi-w390dp-h844dp-mdpi")
    fun freshHomeOffersOneSecureKeyActionAndThePairingHint() {
        val chief = Bot("chief", "chief", "Ken", "CEO", "", false, "", false,
            ModelSelection("startupbot-text", "fixture"), 0.0, chiefOfStaff = true)
        val state = CompanionState(bots = listOf(chief))
        assertTrue(state.showFreshProviderChoices(null))
        assertTrue(!state.showFreshProviderChoices(PhoneModelSummary(PhoneProvider.OPENAI, "fixture")))
        assertTrue(!state.copy(bots = listOf(chief.copy(modelSelection = ModelSelection("openai-direct", "fixture"))))
            .showFreshProviderChoices(null))
        val selected = mutableListOf<PhoneProvider>()
        var background = 0
        var pairings = 0
        var keys = 0
        MockWebServer().use { server ->
            server.start()
            mount(server.port, "startupbot-mobile:fixture") {
                background = androidx.compose.material3.MaterialTheme.colorScheme.surface.toArgb()
                androidx.compose.material3.Surface {
                    HomeWelcome(chief, null, choices = {
                        ProviderChooser(connectComputer = { pairings++ }, direct = { selected += it }, enterKey = { keys++ })
                    }, onProvider = null, onSearch = {}, onOpen = {}, onOpenChat = {}, onSettings = {})
                }
            }
            compose.onNodeWithText("Gói thuê bao · Chỉ trên máy tính").assertDoesNotExist()
            for (label in listOf("ChatGPT", "Gemini", "Grok", "OpenAI", "Claude", "DeepSeek", "OpenRouter")) compose.onNodeWithText(label).assertDoesNotExist()
            val hint = "Kết nối AI để bắt đầu"
            val measured = mutableListOf<TextLayoutResult>()
            compose.onNodeWithText(hint, useUnmergedTree = true).assertIsDisplayed()
                .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(measured) }
            val layout = measured.single()
            assertTrue(!layout.hasVisualOverflow && layout.getLineEnd(layout.lineCount - 1, true) == hint.length)
            assertTrue(androidx.core.graphics.ColorUtils.calculateContrast(layout.layoutInput.style.color.toArgb(), background) >= 4.5)
            compose.onNodeWithText(compose.activity.getString(R.string.hub_home_slogan)).assertDoesNotExist()
            val key = compose.onNodeWithText("Khóa API").assertIsDisplayed()
            val bounds = key.getUnclippedBoundsInRoot()
            assertTrue(bounds.right - bounds.left >= 300.dp && bounds.bottom - bounds.top >= 48.dp)
            val pairing = compose.onNodeWithText(compose.activity.getString(R.string.provider_subscription_hint)).assertIsDisplayed()
            val sub = pairing.getUnclippedBoundsInRoot()
            assertTrue(sub.bottom - sub.top >= 48.dp)
            compose.onNodeWithText("Kết nối với máy tính").assertIsDisplayed().assertHasClickAction()
            compose.onNodeWithText("Kết nối AI").assertDoesNotExist()
            compose.onNodeWithText("Đang kết nối…").assertIsDisplayed()
            compose.onNodeWithText("Xem thêm").assertDoesNotExist()
            val hintBounds = compose.onNodeWithText(hint).getUnclippedBoundsInRoot()
            assertTrue(hintBounds.bottom <= bounds.top && bounds.bottom <= sub.top)
            compose.runOnIdle { compose.activity.renderFixture("fresh-home-vi") }
            key.performClick()
            assertEquals(1, keys)
            assertTrue(selected.isEmpty())
            pairing.performClick()
            assertEquals(1, pairings)
            assertTrue(selected.isEmpty())
            assertEquals(0, server.requestCount)
        }
    }

    @Test
    fun standaloneShowsAnExplanationWithoutMakingARequest() {
        assertStandalone(
            title = "Workspace routines need a connected workspace",
            host = "StartupBot Cloud",
        )
    }

    @Test
    @Config(qualifiers = "vi-w411dp-h891dp-mdpi")
    fun standaloneExplanationUsesVietnamese() {
        assertStandalone(
            title = "Cần kết nối với không gian làm việc để dùng các tác vụ định kỳ ở đó",
            host = "mà bạn có quyền truy cập",
        )
    }

    @Test
    @Config(qualifiers = "vi-w320dp-h600dp-mdpi")
    fun homeConnectAIIsOneTapAndSavedModelReopensWithoutDisplayingAKey() {
        val summary = androidx.compose.runtime.mutableStateOf<PhoneModelSummary?>(null)
        var opens = 0
        compose.setContent {
            CompanionTheme(darkTheme = false) { ConnectAIRow(saved = summary.value) { opens++ } }
        }
        val button = compose.onNodeWithText("Kết nối AI").assertIsDisplayed()
        val bounds = button.getUnclippedBoundsInRoot()
        assertTrue(bounds.right - bounds.left >= 300.dp)
        button.performClick()
        compose.runOnIdle { summary.value = PhoneModelSummary(PhoneProvider.OPENROUTER, "fixture/model") }
        compose.onNodeWithText("OpenRouter").assertIsDisplayed()
        compose.onNodeWithText("fixture/model").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(2, opens) }
    }

    @Test
    @Config(qualifiers = "vi-w390dp-h844dp-mdpi")
    fun secureKeyFirstNeverGuessesARouteAndKeepsAnAmbiguousKeyWhileChoosing() {
        val typed = mutableStateOf("")
        val provider = mutableStateOf<PhoneProvider?>(null)
        val data = compose.activity.assets.open("direct-models.json").bufferedReader().use { it.readText() }
        val catalog = kotlinx.serialization.json.Json.decodeFromString<Map<String,List<String>>>(data)
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                androidx.compose.foundation.layout.Column {
                    PhoneKeyEntry(typed.value, provider.value, automatic = true, replacing = false, enabled = true) { next, input ->
                        provider.value = next
                        typed.value = input
                    }
                    provider.value?.let { api ->
                        val models = catalog.getValue(api.catalog).filter(api::supportsChat)
                        PhoneModelMenu(models.first(), false, models, true) { _, _ -> error("Must only show the default") }
                    }
                }
            }
        }
        val input = compose.onNode(hasSetTextAction())
        assertTrue(input.fetchSemanticsNode().config.contains(androidx.compose.ui.semantics.SemanticsProperties.Password))
        compose.onNodeWithText("Nhà cung cấp").assertDoesNotExist()
        compose.onNodeWithText("api.openai.com", substring = true).assertDoesNotExist()
        input.performTextInput("sk-ant-test-fixture")
        compose.onNodeWithText("Claude · api.anthropic.com").assertIsDisplayed()
        compose.onNodeWithText("Mô hình · " + catalog.getValue("anthropic").first()).assertIsDisplayed()
        input.performTextReplacement("sk-ambiguous-fixture")
        compose.onNodeWithText("api.anthropic.com", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Mô hình · ", substring = true).assertDoesNotExist()
        compose.runOnIdle { assertEquals(null, provider.value) }
        compose.onNodeWithText("Nhà cung cấp").performClick()
        compose.onNodeWithText("DeepSeek").assertIsDisplayed().performClick()
        compose.onNodeWithText("Mô hình · " + catalog.getValue("deepseek").first()).assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(PhoneProvider.DEEPSEEK, provider.value)
            assertEquals("sk-ambiguous-fixture", typed.value)
        }
        input.performTextReplacement("sk-another-ambiguous-fixture")
        compose.runOnIdle { assertEquals(null, provider.value) }
        compose.onNodeWithText("Mô hình · ", substring = true).assertDoesNotExist()
        input.performTextReplacement("sk-or-fixture")
        compose.onNodeWithText("OpenRouter · openrouter.ai").assertIsDisplayed()
        input.performTextReplacement("opaque-fixture")
        compose.runOnIdle { assertEquals(null, provider.value) }
        compose.onNodeWithText("Nhà cung cấp").assertIsDisplayed()
        input.performTextReplacement("")
        compose.onNodeWithText("Nhà cung cấp").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "vi-w390dp-h844dp-mdpi")
    fun explicitProviderEntryClearsAnInferredRouteWhenTheKeyChanges() {
        val typed = mutableStateOf("")
        val provider = mutableStateOf<PhoneProvider?>(PhoneProvider.OPENAI)
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                androidx.compose.foundation.layout.Column {
                    PhoneKeyEntry(typed.value, provider.value, automatic = false, replacing = true, enabled = true) { next, input ->
                        provider.value = next
                        typed.value = input
                    }
                }
            }
        }
        compose.onNodeWithText("Nhà cung cấp · OpenAI").assertIsDisplayed()
        val input = compose.onNode(hasSetTextAction())
        input.performTextInput("sk-ant-fixture")
        compose.onNodeWithText("Nhà cung cấp · Claude").assertIsDisplayed()
        input.performTextReplacement("sk-unknown-fixture")
        compose.runOnIdle { assertEquals(null, provider.value) }
        compose.onNodeWithText("Nhà cung cấp").performClick()
        compose.onNodeWithText("DeepSeek").performClick()
        compose.runOnIdle { assertEquals("sk-unknown-fixture", typed.value) }
        input.performTextReplacement("another-opaque-fixture")
        compose.runOnIdle { assertEquals(null, provider.value) }
    }

    @Test
    @Config(qualifiers = "vi-w411dp-h891dp-mdpi")
    fun openRouterIsInTheCommonApiProviderPicker() {
        val selected = androidx.compose.runtime.mutableStateOf(PhoneProvider.OPENAI)
        val changes = mutableListOf<PhoneProvider>()
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                PhoneProviderMenu(selected.value, enabled = true) {
                    changes += it
                    selected.value = it
                }
            }
        }
        compose.onNodeWithText("Nhà cung cấp · OpenAI").performClick()
        compose.onNodeWithText("Claude").assertIsDisplayed()
        compose.onNodeWithText("Gemini").assertIsDisplayed()
        compose.onNodeWithText("OpenRouter").assertIsDisplayed().performClick()
        compose.onNodeWithText("Nhà cung cấp · OpenRouter").assertIsDisplayed().performClick()
        compose.onNodeWithText("✓ OpenRouter").assertIsDisplayed().performClick()
        assertEquals(listOf(PhoneProvider.OPENROUTER), changes)
        compose.onNodeWithText("Nhà cung cấp · OpenRouter").performClick()
        compose.onNodeWithText("Gemini").performClick()
        assertEquals(listOf(PhoneProvider.OPENROUTER, PhoneProvider.GEMINI), changes)
    }

    @Test
    @Config(qualifiers = "vi-w320dp-h600dp-mdpi")
    fun openRouterShowsItsBundledModelsAndAllowsManualModelSelection() {
        val data = compose.activity.assets.open("direct-models.json").bufferedReader().use { it.readText() }
        val catalog = kotlinx.serialization.json.Json.decodeFromString<Map<String, List<String>>>(data)
        val source = PhoneProvider.OPENROUTER
        val options = catalog.getValue(source.catalog).filter(source::supportsChat)
        val model = androidx.compose.runtime.mutableStateOf(options.first())
        val manual = androidx.compose.runtime.mutableStateOf(false)
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                PhoneModelMenu(model.value, manual.value, options, enabled = true) { next, isManual ->
                    model.value = next
                    manual.value = isManual
                }
            }
        }
        compose.onNodeWithText("Mô hình · ${options.first()}").assertIsDisplayed().performClick()
        compose.onNodeWithText(options[1]).assertIsDisplayed().performClick()
        compose.onNodeWithText("Mô hình · ${options[1]}").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("ID mô")
        compose.onNodeWithText("ID mô hình").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("fixture/model")
        compose.runOnIdle {
            assertTrue(manual.value)
            assertEquals("fixture/model", model.value)
        }
    }

    @Test
    @Config(qualifiers = "vi-w411dp-h891dp-mdpi")
    fun settingsShowsOneConnectAIEntryAndNoSeparateOpenRouterRow() {
        MockWebServer().use { server ->
            server.start()
            mount(server.port, "startupbot-mobile:fixture") { SettingsScreen(onBack = {}) }
            compose.onNodeWithText("TÀI KHOẢN").assertIsDisplayed()
            compose.onNodeWithText("Khóa API").assertDoesNotExist()
            compose.onNodeWithText("OpenRouter").assertDoesNotExist()
            compose.onNodeWithText("Kết nối máy tính").assertIsDisplayed()
            compose.onNodeWithText("Kết nối AI để bắt đầu").assertDoesNotExist()
            compose.runOnIdle { compose.activity.renderFixture("account-settings-vi") }
            compose.onNodeWithText("Kết nối AI").assertIsDisplayed().performClick()
            for (pill in listOf("OpenAI", "Claude", "DeepSeek", "ChatGPT", "Gemini", "Grok")) {
                compose.onNodeWithText(pill).assertIsDisplayed()
            }
            assertTrue(compose.onNodeWithText("OpenAI").getUnclippedBoundsInRoot().bottom <
                compose.onNodeWithText("ChatGPT").getUnclippedBoundsInRoot().top)
            compose.runOnIdle { compose.activity.renderFixture("account-connect-ai-vi") }
            compose.onNodeWithText("ChatGPT").performClick()
            compose.onNodeWithText("ChatGPT plan").assertIsDisplayed()
            compose.onNodeWithText("Chỉ trên máy tính").assertIsDisplayed()
            compose.onNodeWithText("Kết nối máy tính").assertIsDisplayed()
            compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
            compose.onNodeWithText("Xem thêm").assertIsDisplayed().performClick()
            compose.onNodeWithTag("api-openai").assertIsDisplayed()
            compose.onNode(hasSetTextAction()).performTextInput("openai")
            compose.onNode(hasText("Khóa API") and hasAnyAncestor(isDialog())).assertIsDisplayed()
            compose.onNodeWithTag("api-openai").assertIsDisplayed()
            compose.onNodeWithText("api.openai.com").assertIsDisplayed()
            compose.onNode(hasSetTextAction()).performTextReplacement("openrouter")
            compose.onNodeWithTag("api-openrouter").assertIsDisplayed()
            compose.onNodeWithTag("computer-openrouter").assertDoesNotExist()
            compose.onNodeWithText("openrouter.ai").assertIsDisplayed()
            compose.onNode(hasSetTextAction()).performTextReplacement("SuperGrok")
            compose.onNodeWithTag("computer-grok").assertIsDisplayed().performClick()
            compose.onNodeWithText("Chỉ trên máy tính").assertIsDisplayed()
            compose.onNode(hasText("Khóa API") and hasAnyAncestor(isDialog())).assertDoesNotExist()
            assertEquals(0, server.requestCount)
        }
    }

    @Test
    @Config(qualifiers = "vi-w390dp-h844dp-mdpi")
    fun signedOutShortcutsOnlyOpenTheNamedLocalKeysAndDirectoryKeepsComputerChoices() {
        val picked = mutableListOf<PhoneProvider>()
        var computers = 0
        compose.setContent {
            CompositionLocalProvider(LocalPhoneSetup provides { picked += it }) {
                CompanionTheme(darkTheme = false) {
                    ProviderChoices(connect = { computers++ }, signIn = { error("Unexpected account sign-in") })
                }
            }
        }
        val heading = compose.onNodeWithText("API").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertEquals(195f, ((heading.left + heading.right) / 2).value, 1f)
        for (name in listOf("ChatGPT", "SuperGrok")) compose.onNodeWithText(name).assertDoesNotExist()
        val apis = listOf(PhoneProvider.OPENAI, PhoneProvider.CLAUDE, PhoneProvider.GEMINI,
            PhoneProvider.OPENROUTER, PhoneProvider.GROK, PhoneProvider.DEEPSEEK)
        for (api in apis) {
            val icon = compose.onNodeWithTag("provider-vector-" + api.title, useUnmergedTree = true)
                .assertIsDisplayed().getUnclippedBoundsInRoot()
            val name = compose.onNodeWithText(api.title, useUnmergedTree = true).getUnclippedBoundsInRoot()
            assertEquals(14.dp, icon.right - icon.left)
            assertTrue(icon.right < name.left && icon.bottom > name.top && icon.top < name.bottom)
        }
        for (name in listOf("Mistral", "Qwen", "Kimi")) compose.onNodeWithText(name).assertDoesNotExist()
        val tiles = apis.map { compose.onNodeWithText(it.title).assertIsDisplayed().getUnclippedBoundsInRoot() }
        for (row in tiles.chunked(3)) {
            assertTrue(row.all { it.top == row.first().top && it.bottom - it.top == 48.dp })
            assertTrue(row.zipWithNext().all { (a, b) -> a.right <= b.left })
        }
        assertTrue(tiles.chunked(3).zipWithNext().all { (a, b) -> a.first().bottom <= b.first().top })
        val more = compose.onNodeWithText("Xem thêm").getUnclippedBoundsInRoot()
        val hint = compose.onNodeWithText(compose.activity.getString(R.string.provider_subscription_hint))
            .assertIsDisplayed().getUnclippedBoundsInRoot()
        val connect = compose.onNodeWithText(compose.activity.getString(R.string.ui_onboardingcopy_unpaired_home_connect))
            .getUnclippedBoundsInRoot()
        assertTrue(tiles.last().bottom <= more.top && more.bottom <= hint.top && hint.bottom <= connect.top)
        for (api in apis) compose.onNodeWithText(api.title).assertIsDisplayed().performClick()
        assertEquals(apis, picked)
        compose.onNodeWithText("Xem thêm").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("openrouter")
        compose.onNodeWithTag("computer-openrouter").assertDoesNotExist()
        compose.onNodeWithTag("api-openrouter").assertIsDisplayed().performClick()
        compose.onNode(hasText("Khóa API") and hasAnyAncestor(isDialog())).assertIsDisplayed()
        compose.onNode(hasText(compose.activity.getString(R.string.mobile_device_login)) and hasAnyAncestor(isDialog())).assertIsDisplayed()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
        compose.onNodeWithText("Xem thêm").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("chatgpt")
        compose.onNodeWithTag("computer-chatgpt").assertIsDisplayed().performClick()
        compose.onNodeWithText("Chỉ trên máy tính").assertIsDisplayed()
        assertEquals(0, computers)
        compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_onboardingcopy_unpaired_home_connect)).performClick()
        assertEquals(1, computers)
        assertEquals(apis, picked)
    }

    @Test
    fun homePairingRequiresCurrentFocusedAccountAndIdleDraft() {
        val focus = mutableStateOf(true)
        val window = object : WindowInfo { override val isWindowFocused get() = focus.value }
        val idle = mutableStateOf(true)
        val current = mutableStateOf(true)
        val staleEpoch = mutableStateOf(false)
        val staleAccount = mutableStateOf(false)
        lateinit var session: com.openmausbot.companion.core.Session
        MockWebServer().use { server ->
            server.start()
            mount(server.port, "startupbot-mobile:fixture") {
                session = LocalCompanion.current.session
                val account = session.connection.collectAsState().value
                val epoch = session.clientEpoch.collectAsState().value
                if (account != null) CompositionLocalProvider(LocalWindowInfo provides window) {
                    val owner = HomeOwner(if (staleAccount.value) "another" else account.id,
                        if (staleEpoch.value) epoch + 1 else epoch, "chief", "thread", null)
                    val desktop = HomeDesktopAction(null, LocalWindowInfo.current.isWindowFocused, false) {
                        error("Explicit pairing must not open a saved computer")
                    }
                    androidx.compose.foundation.layout.Column {
                        HomeProviderChoices(owner, desktop, { current.value }, { idle.value }) { error("Unexpected key") }
                    }
                }
            }
            compose.onNodeWithText("See more").assertDoesNotExist()
            val confirm = compose.onNodeWithText(compose.activity.getString(R.string.ui_onboardingcopy_unpaired_home_connect))
            for ((guard, blocked) in listOf(focus to false, idle to false, current to false, staleEpoch to true, staleAccount to true)) {
                compose.runOnIdle { guard.value = blocked }
                confirm.assertIsDisplayed().assertIsNotEnabled()
                compose.runOnIdle { guard.value = !blocked }
            }
            assertTrue(!session.pairingRequested.value)
            confirm.performClick()
            compose.waitForIdle()
            assertTrue(session.pairingRequested.value)
            assertEquals("routine-fixture", session.connection.value?.id)
            assertEquals(0, server.requestCount)
        }
    }

    @Test
    fun linkedComputerIsOneExplicitTapWithoutAskingTheUserToPairAgain() {
        var visits = 0
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                androidx.compose.foundation.layout.Column {
                    ProviderChooser(connectComputer = { error("Unexpected pairing") }, direct = { error("Unexpected key setup") },
                        enterKey = { error("No API setup") }, desktop = HomeDesktopAction("Studio", true, false) { visits++ })
                }
            }
        }
        compose.onNodeWithText(compose.activity.getString(R.string.provider_subscription_hint)).assertDoesNotExist()
        compose.onNodeWithText("ChatGPT").assertDoesNotExist()
        assertEquals(0, visits)
        compose.onNodeWithText(compose.activity.getString(R.string.ui_computer) + " · Studio").assertIsDisplayed().performClick()
        assertEquals(1, visits)
    }

    @Test
    fun eachApiProviderOpensOnlyItsOwnSetup() {
        val bundled = compose.activity.assets.open("mobile-ai-providers.json").bufferedReader().use { it.readText() }
        val directory = kotlinx.serialization.json.Json.decodeFromString<AiDirectory>(bundled)
        assertEquals(35, directory.providers.map { it.id }.distinct().size)
        assertEquals(listOf("ChatGPT", "Claude", "Gemini", "OpenRouter", "Grok", "DeepSeek"), directory.featured.map { it.name })
        assertEquals(listOf("OpenAI", "Claude", "Gemini", "OpenRouter", "Grok", "DeepSeek"),
            directory.featuredApis().map { it.title })
        assertEquals(null, directory.providers.single { it.id == "chatgpt" }.api)
        assertEquals(PhoneProvider.OPENAI, directory.providers.single { it.id == "openai" }.api)
        assertEquals(directory.providers, directory.matchingComputers("", directAvailable = false))
        assertEquals(PhoneProvider.entries, directory.matchingApis(""))
        assertEquals(listOf(PhoneProvider.OPENROUTER), directory.matchingApis("OpenRouter"))
        assertTrue(directory.matchingComputers("OpenRouter", true).isEmpty())
        for (entry in directory.providers) {
            assertEquals(entry.access == "subscription" || entry.api == null,
                entry in directory.matchingComputers(entry.id, directAvailable = true))
            entry.api?.let { api ->
                for (alias in listOf(entry.name, entry.id, api.title)) {
                    assertEquals(1, directory.matchingApis(alias).count { it == api })
                }
            }
            entry.logo?.let { logo ->
                val mark = requireNotNull(providerMarkStyle(logo)).mark
                assertTrue(compose.activity.getDrawable(mark) != null)
            }
        }
        val selections = mutableListOf<PhoneProvider>()
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                androidx.compose.foundation.layout.Column {
                    ProviderChooser(connectComputer = { error("Unexpected pairing") }, direct = { selections += it })
                }
            }
        }
        compose.onNodeWithText("See more").performClick()
        compose.onNodeWithTag("api-openrouter").assertIsDisplayed().performClick()
        assertEquals(listOf(PhoneProvider.OPENROUTER), selections)
        compose.onNodeWithText("See more").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("Grok")
        val plan = compose.onNodeWithTag("computer-grok").assertIsDisplayed()
        val api = compose.onNodeWithTag("api-grok").assertIsDisplayed()
        assertTrue(api.getUnclippedBoundsInRoot().bottom < plan.getUnclippedBoundsInRoot().top)
        compose.onNode(hasSetTextAction()).performTextReplacement("xaiAPI")
        compose.onNodeWithTag("api-grok").assertIsDisplayed()
        compose.onNodeWithTag("computer-xaiApi").assertDoesNotExist()
        compose.onNode(hasSetTextAction()).performTextReplacement("Claude")
        compose.onNodeWithTag("api-anthropic").assertIsDisplayed()
        compose.onNodeWithTag("computer-claude").assertDoesNotExist()
        compose.onNodeWithTag("computer-claudeApi").assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
        for (api in PhoneProvider.entries) {
            compose.onNodeWithText("See more").performClick()
            compose.onNode(hasSetTextAction()).performTextInput(api.host)
            compose.onNodeWithTag("api-" + api.catalog).assertIsDisplayed().performClick()
        }
        assertEquals(listOf(PhoneProvider.OPENROUTER) + PhoneProvider.entries, selections)
    }

    @Test
    fun standaloneSettingsKeepsRoutineEntryWithoutInlineInstructions() {
        MockWebServer().use { server ->
            server.start()
            var opened = 0
            mount(server.port, "startupbot-mobile:fixture") {
                SettingsScreen(onBack = {}, onOpenRoutines = { opened++ }, onOpenConnectedApps = {}, onOpenVoice = {})
            }
            compose.onNodeWithText(compose.activity.getString(R.string.ui_threads_routines)).performScrollTo().performClick()
            compose.runOnIdle { assertEquals(1, opened) }
            compose.onNodeWithText(compose.activity.getString(R.string.mobile_routines_background_limits)).assertDoesNotExist()
            compose.onNodeWithText(compose.activity.getString(R.string.mobile_routines_notifications_unavailable)).assertDoesNotExist()
            listOf(R.string.ai_twin_title, R.string.ui_connected_apps, R.string.ui_voice).forEach {
                compose.onNodeWithText(compose.activity.getString(it)).assertDoesNotExist()
            }
            assertEquals(0, server.requestCount)
        }
    }

    @Test
    fun standaloneHistoryIsLastUsesStandardSettingsStyleAndCancelNeverErases() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("""{"environmentId":"startupbot-mobile:fixture","label":"Fixture"}"""))
            server.enqueue(MockResponse().setBody("""{"account":"owner","historyGeneration":3}"""))
            server.start()
            mount(server.port, "startupbot-mobile:fixture") { SettingsScreen(onBack = {}) }
            val previous = compose.activity.getString(R.string.startupbot_privacy_delete)
            val erase = compose.activity.getString(R.string.mobile_erase_history)
            val entry = compose.onNodeWithText(erase).performScrollTo().assertIsDisplayed()
            assertTrue(compose.onNodeWithText(previous).getUnclippedBoundsInRoot().bottom < entry.getUnclippedBoundsInRoot().top)
            fun style(label: String): androidx.compose.ui.text.TextStyle {
                val layout = mutableListOf<TextLayoutResult>()
                compose.onNodeWithText(label, useUnmergedTree = true)
                    .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
                return layout.single().layoutInput.style
            }
            assertEquals(style(previous), style(erase))
            assertEquals(0, server.requestCount)
            entry.performClick()
            val confirmation = compose.activity.getString(R.string.mobile_erase_history_confirm)
            compose.waitUntil(5_000) { compose.onAllNodesWithText(confirmation).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
            compose.onNodeWithText(confirmation).assertDoesNotExist()
            assertEquals(2, server.requestCount)
            assertEquals("GET", server.takeRequest().method)
            val snapshot = server.takeRequest()
            assertEquals("GET", snapshot.method)
            assertEquals("/api/mobile-history", snapshot.path)
        }
    }

    @Test
    fun pairedSettingsNeverOffersAccountHistoryErasure() {
        MockWebServer().use { server ->
            server.start()
            mount(server.port, null) { SettingsScreen(onBack = {}) }
            compose.onNodeWithText(compose.activity.getString(R.string.mobile_erase_history)).assertDoesNotExist()
            compose.onNodeWithText(compose.activity.getString(R.string.phone_connect_ai)).assertIsDisplayed().performClick()
            compose.onNodeWithText("See more").performClick()
            compose.onNode(hasSetTextAction()).performTextInput("grok")
            compose.onNodeWithTag("api-grok").assertDoesNotExist()
            compose.onNodeWithTag("computer-grok").assertIsDisplayed().performClick()
            compose.onNodeWithText(compose.activity.getString(R.string.ui_settingspolicy_not_here)).assertIsDisplayed()
            assertEquals(0, server.requestCount)
        }
    }

    @Test
    fun onlyOpeningPrivacyLoadsDraftPromptsAndChangesRequireAUserAction() {
        MockWebServer().use { server ->
            fun preference(enabled: Boolean) = MockResponse().setHeader("Content-Type", "application/json")
                .setBody("""{"account":"owner","historyGeneration":3,"draftPrompts":$enabled}""")
            val identity = "/.well-known/openmausbot/environment"
            fun environment() = MockResponse().setHeader("Content-Type", "application/json")
                .setBody("""{"environmentId":"startupbot-mobile:fixture","label":"Fixture"}""")
            server.enqueue(environment())
            server.enqueue(preference(true))
            server.enqueue(environment())
            server.enqueue(preference(false))
            server.start()
            mount(server.port, "startupbot-mobile:fixture") { SettingsScreen(onBack = {}) }
            val label = compose.activity.getString(R.string.mobile_allow_drafts)
            compose.onNodeWithText(label).assertDoesNotExist()
            assertEquals(0, server.requestCount)
            compose.onNodeWithText(compose.activity.getString(R.string.startupbot_privacy_title))
                .performScrollTo().performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().size == 1 }
            assertEquals(2, server.requestCount)
            assertEquals(identity, server.takeRequest().path)
            val load = server.takeRequest()
            assertEquals("GET", load.method)
            assertEquals("/api/mobile-history", load.path)
            val sharing = compose.onNodeWithText(compose.activity.getString(R.string.startupbot_sharing))
            sharing.assertIsOff().performScrollTo().performClick()
            sharing.assertIsOn().performClick()
            sharing.assertIsOff()
            assertEquals(2, server.requestCount)
            compose.onNodeWithText(label).assertIsOn().performScrollTo().performClick()
            compose.waitUntil(5_000) {
                compose.onAllNodes(hasText(label) and isOff()).fetchSemanticsNodes().size == 1
            }
            assertEquals(4, server.requestCount)
            assertEquals(identity, server.takeRequest().path)
            val edit = server.takeRequest()
            assertEquals("POST", edit.method)
            assertEquals("/api/mobile-history/draft-prompts", edit.path)
            assertEquals(false, org.json.JSONObject(edit.body.readUtf8()).getBoolean("draftPrompts"))
        }
    }

    @Test
    fun desktopStillLoadsRoutinesAndShowsCreate() {
        assertHost(environmentId = null)
    }

    @Test
    fun cloudStillLoadsRoutinesAndShowsCreate() {
        assertHost(environmentId = "workspace-cloud:fixture")
    }

    private fun assertStandalone(title: String, host: String) {
        MockWebServer().use { server ->
            server.start()
            mount(server.port, "startupbot-mobile:fixture")
            compose.onNodeWithText(title).assertIsDisplayed()
            compose.onNodeWithText(host, substring = true).assertIsDisplayed()
            compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_new_routine)).assertDoesNotExist()
            assertEquals(0, server.requestCount)
        }
    }

    private fun assertHost(environmentId: String?) {
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = MockResponse()
                    .setHeader("Content-Type", "application/json")
                    .setBody(if (request.path == "/api/routines") {
                        """{"routines":[],"runs":[]}"""
                    } else {
                        """{"environmentId":"$environmentId","label":"Fixture"}"""
                    })
            }
            server.start()
            mount(server.port, environmentId)
            compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_new_routine)).assertIsDisplayed()
            compose.waitUntil(5_000) {
                compose.waitForIdle()
                server.requestCount >= if (environmentId == null) 1 else 2
            }
            compose.onNodeWithText("Workspace routines need a connected workspace").assertDoesNotExist()
        }
    }

    private fun mount(
        port: Int,
        environmentId: String?,
        content: @Composable () -> Unit = { TasksRoutinesScreen(onBack = {}, onOpenChat = {}) },
    ) {
        val scene = WiringScene(
            connection = Connection(
                id = "routine-fixture", name = "Fixture", host = "127.0.0.1", port = port,
                serverEnvironmentId = environmentId,
            ),
        )
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { content() }
            }
        }
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            scene.session.connection.value != null
        }
    }
}
