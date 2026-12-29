// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.provider.Browser
import androidx.activity.ComponentActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.assertIsDisplayed
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.ConnectorCard
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.StreamFrame
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.assertEquals
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode


@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ConnectedAppsForegroundWiringTest {

    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private lateinit var server: MockWebServer
    private val hits = ConcurrentHashMap<String, AtomicInteger>()

    private val catalog = """{"configured":true,"cards":[{"slug":"gmail","label":"Gmail","blurb":"Mail"}]}"""
    private val emptyInventory = """{"configured":true,"credentialStore":"ok","inventoryComplete":true,"services":{}}"""
    @Volatile private var connected = emptyInventory
    @Volatile private var afterRemoval = """{"configured":true,"credentialStore":"ok","inventoryComplete":true,
        "accountDisconnectScope":"account-v1","services":{}}"""
    private val releaseRemoval = java.util.concurrent.CountDownLatch(1)
    @Volatile private var delayRemoval = false
    private val removeWork = "/api/connectors/gmail/accounts/ca_work"

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                hits.getOrPut(path) { AtomicInteger(0) }.incrementAndGet()
                val body = when (path) {
                    "/api/connectors/catalog" -> catalog
                    "/api/connectors/connected" -> connected
                    removeWork -> {
                        if (request.method != "DELETE") return MockResponse().setResponseCode(405)
                        if (delayRemoval) check(releaseRemoval.await(15, java.util.concurrent.TimeUnit.SECONDS))
                        connected = afterRemoval
                        """{"removed":1}"""
                    }
                    else -> return MockResponse().setResponseCode(404)
                }
                return MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "application/json")
                    .setBody(body)
            }
        }
        server.start()
    }

    @AfterTest
    fun tearDown() {
        releaseRemoval.countDown()
        server.shutdown()
    }

    @Test
    fun `a return to the foreground re-reads the inventory, and entering it does not read twice`() {
        val scene = WiringScene(connection = requireNotNull(Connection.parse(server.url("/").toString()))) {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            }
        }
        val owner = ResumableOwner()

        compose.setContent {
            CompositionLocalProvider(
                LocalCompanion provides scene.environment,
                LocalLifecycleOwner provides owner,
            ) {
                CompanionTheme(darkTheme = false) {
                    ConnectedAppsScreen(onBack = {})
                }
            }
        }

        compose.runOnIdle { scene.session.connect() }
        compose.waitUntil(5_000) { asked("/api/connectors/connected") == 1 }
        compose.waitForIdle()
        assertEquals(
            1,
            asked("/api/connectors/connected"),
            "the resume that comes with entering the screen asked a second time",
        )
        assertEquals(1, asked("/api/connectors/catalog"))
        compose.onNodeWithText(compose.activity.getString(R.string.usage_plans_account)).assertDoesNotExist()
        compose.onNodeWithText("Composio · app.startupbot.ai").assertDoesNotExist()

        owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE)
        owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_RESUME)

        compose.waitUntil(5_000) { asked("/api/connectors/connected") == 2 }
        assertEquals(
            1,
            asked("/api/connectors/catalog"),
            "the return re-reads accounts only; the catalog is not what changed",
        )
        compose.runOnIdle { scene.session.disconnect() }
    }

    @Test
    fun removalNeedsFreshConfirmationAfterPauseAndRefreshesTheInventoryOnce() = exerciseRemoval(false)

    @Test
    fun pauseAfterDispatchWaitsForTheHostAndNeverReplaysRemoval() = exerciseRemoval(true)

    private fun exerciseRemoval(pauseDuringDelete: Boolean) {
        delayRemoval = pauseDuringDelete
        connected = """{"configured":true,"credentialStore":"ok","inventoryComplete":true,
            "accountDisconnectScope":"account-v1","services":{"gmail":{"connected":true,
            "accounts":[{"id":"ca_work","alias":"Work","status":"ACTIVE"}]}}}"""
        val scene = WiringScene(connection = requireNotNull(Connection.parse(server.url("/").toString()))) {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            }
        }
        val owner = ResumableOwner()
        val activity = compose.activity
        val connection = activity.getString(R.string.ui_connection)
        val remove = activity.getString(R.string.ui_remove, connection)
        val question = activity.getString(R.string.ui_remove, "ca_work")
        fun awaitLabel(label: String) {
            compose.waitUntil(5_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
        }
        fun showConfirmation() {
            awaitLabel(activity.getString(R.string.ui_connected))
            compose.onNodeWithText("Gmail").performClick()
            compose.onNodeWithText(remove).performClick()
            compose.onNodeWithText(question).assertIsDisplayed()
        }
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment, LocalLifecycleOwner provides owner) {
                CompanionTheme(darkTheme = false) { ConnectedAppsScreen(onBack = {}) }
            }
        }
        compose.runOnIdle { scene.session.connect() }
        showConfirmation()
        compose.onNodeWithText(activity.getString(R.string.ui_cancel)).performClick()
        assertEquals(0, asked(removeWork))
        compose.onNodeWithText(remove).performClick()
        compose.runOnIdle { owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE) }
        compose.onNodeWithText(question).assertDoesNotExist()
        compose.runOnIdle { owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_RESUME) }
        showConfirmation()
        assertEquals(0, asked(removeWork))
        compose.onNodeWithText(activity.getString(R.string.ui_remove_165)).performClick()
        if (pauseDuringDelete) {
            try {
                compose.waitUntil(5_000) { asked(removeWork) == 1 }
                compose.runOnIdle { owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE) }
                compose.runOnIdle { owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_RESUME) }
                compose.waitForIdle()
                assertEquals(3, asked("/api/connectors/connected"))
                compose.onNodeWithText(remove).assertDoesNotExist()
            } finally {
                releaseRemoval.countDown()
            }
            awaitLabel(activity.getString(R.string.routine_receipt_uncertain))
            compose.onNodeWithText(activity.getString(R.string.ui_connected)).assertDoesNotExist()
        } else {
            awaitLabel(activity.getString(R.string.mobile_connect_not_connected))
        }
        if (!pauseDuringDelete) compose.onNodeWithText(activity.getString(R.string.routine_receipt_uncertain)).assertDoesNotExist()
        assertEquals(1, asked(removeWork))
        assertEquals(0, asked("/api/connectors/gmail"))
        assertEquals(4, asked("/api/connectors/connected"))
        compose.onNodeWithText(remove).assertDoesNotExist()
        compose.runOnIdle { scene.session.disconnect() }
    }

    @Test
    fun distinctRemovalLabelsAndUnconfirmedResultWhenAnIdMovesToAnotherService() {
        connected = """{"configured":true,"credentialStore":"ok","inventoryComplete":true,
            "accountDisconnectScope":"account-v1","services":{"gmail":{"connected":true,
            "accounts":[{"id":"ca_work","alias":"Work","status":"ACTIVE"},
                        {"id":"ca_other","alias":"Work","status":"ACTIVE"}]}}}"""
        afterRemoval = connected.replace("\"gmail\"", "\"other\"")
        val scene = WiringScene(connection = requireNotNull(Connection.parse(server.url("/").toString()))) {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            }
        }
        val activity = compose.activity
        val owner = ResumableOwner()
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment, LocalLifecycleOwner provides owner) {
                CompanionTheme(darkTheme = false) { ConnectedAppsScreen(onBack = {}) }
            }
        }
        fun awaitLabel(id: Int) {
            val label = activity.getString(id)
            compose.waitUntil(5_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
        }
        compose.runOnIdle { scene.session.connect() }
        awaitLabel(R.string.ui_connected)
        compose.onNodeWithText("Gmail").performClick()
        fun target(id: String) = compose.onNodeWithContentDescription(
            activity.getString(R.string.ui_remove, "Gmail · Work · $id"),
        )
        target("ca_other").assertExists()
        target("ca_work").performClick()
        compose.onNodeWithText(activity.getString(R.string.ui_remove, "ca_work")).assertIsDisplayed()
        compose.onNodeWithText(activity.getString(R.string.ui_remove_165)).performClick()
        awaitLabel(R.string.routine_receipt_uncertain)
        compose.onNodeWithText(activity.getString(R.string.mobile_connect_not_connected)).assertDoesNotExist()
        target("ca_work").assertDoesNotExist()
        assertEquals(1, asked(removeWork))
        assertEquals(0, asked("/api/connectors/gmail/accounts/ca_other"))
        assertEquals(0, asked("/api/connectors/gmail"))
        compose.runOnIdle { scene.session.disconnect() }
    }

    @Test
    @Config(sdk = [34], qualifiers = "en-w390dp-h844dp")
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun accountingIsOptionalAndClosingTheDialogDiscardsAllThreeFields() {
        val scene = WiringScene(connection = requireNotNull(Connection.parse(server.url("/").toString()))) {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            }
        }
        val owner = ResumableOwner()
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment, LocalLifecycleOwner provides owner) {
                CompanionTheme(darkTheme = false) { ConnectedAppsScreen(onBack = {}) }
            }
        }
        try {
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(5_000) {
                compose.waitForIdle()
                scene.session.hasActivePairedReadSession && asked("/api/connectors/connected") == 1
            }
            val test = compose.onNodeWithTag("misa-test")
            test.assertDoesNotExist()
            compose.onNodeWithTag("catalog-add").performClick()
            compose.onNode(hasSetTextAction()).performTextInput("MISA")
            val misa = compose.onNodeWithTag("catalog-misa-api")
            misa.assertIsDisplayed().performClick()
            val fields = compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Password))
            fields.assertCountEquals(3)
            listOf("sample", "demo", "synthetic").forEachIndexed { index, value ->
                test.assertIsNotEnabled()
                fields[index].performTextInput(value)
            }
            // Never submit the synthetic values to the provider.
            test.assertIsEnabled()
            val close = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close))
            close.performClick()
            test.assertDoesNotExist()
            misa.performClick()
            fields.assertCountEquals(3)
            test.assertIsNotEnabled()
            for (field in fields.fetchSemanticsNodes()) {
                assertEquals("", field.config[SemanticsProperties.EditableText].text)
            }
            val clipboard = requireNotNull(compose.activity.getSystemService(ClipboardManager::class.java))
            val paste = compose.onNodeWithTag("misa-paste")
            clipboard.setPrimaryClip(ClipData.newPlainText("fixture", "incomplete"))
            paste.performClick()
            test.assertIsNotEnabled()
            compose.onNodeWithText(compose.activity.getString(R.string.mobile_connect_paste_error)).assertExists()
            clipboard.setPrimaryClip(ClipData.newPlainText("fixture", "sample\ndemo\nsynthetic"))
            paste.performClick()
            test.assertIsEnabled()
            paste.assertIsNotEnabled()
            close.performClick()
            test.assertDoesNotExist()
        } finally {
            compose.runOnUiThread { scene.session.disconnect() }
        }
    }

    @Test
    fun unavailableZaloListDoesNotBlockEntryOrPromptToReload() {
        val scene = WiringScene(connection = requireNotNull(Connection.parse(server.url("/").toString())))
        compose.setContent { CompanionTheme(darkTheme = false) { ZaloSheet(scene.session, 1L, true) {} } }
        compose.waitForIdle()
        val field = compose.onNodeWithTag("zalo-token")
        val check = compose.onNodeWithTag("zalo-verify")
        compose.onNodeWithTag("zalo-method-0").assertExists()
        compose.onNodeWithTag("zalo-method-1").performClick()
        compose.onNodeWithTag("zalo-token").assertDoesNotExist()
        compose.onNodeWithTag("zalo-oa-token").assertExists()
        compose.onNodeWithTag("zalo-oa-connect").assertIsNotEnabled()
        compose.onNodeWithTag("zalo-method-0").performClick()
        compose.onNodeWithText("Hướng dẫn lấy mã Bot").assertExists()
        compose.onNodeWithText("Giữ kín mã, đừng chia sẻ với ai.").assertExists()
        field.assertIsEnabled()
        check.assertIsNotEnabled()
        compose.onNodeWithTag("zalo-error").assertDoesNotExist()
        compose.onNodeWithText("Tải lại").assertDoesNotExist()
        field.performTextInput("17:fixture")
        check.assertIsEnabled().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Không thể kết nối Zalo.", substring = true).assertExists()
        compose.onNodeWithText("Tải lại").assertDoesNotExist()
        check.assertIsNotEnabled()
        assertEquals(0, asked("/api/connections/zalo"))
    }

    @Test
    fun mobileDirectoryUsesBundledAppsWithoutAskingForDesktopCredentials() {
        val connection = requireNotNull(Connection.parse("https://account.example.invalid")).copy(
            id = "mobile-" + "a".repeat(64),
            serverEnvironmentId = "startupbot-mobile:https://account.example.invalid",
        )
        val scene = WiringScene(connection = connection, token = "sb_mobile_fixture")
        val entries = compose.activity.resources.openRawResource(R.raw.featured_apps).bufferedReader().use {
            MobileConnectorDirectory.bundled(it.readText())
        }
        assertEquals(23, entries.map { it.slug }.distinct().size)
        assertEquals(20, entries.count { MobileConnectorDirectory.mark(it.slug) != null })
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = true) {
                    MobileConnectScreen(rememberCompanionNavigator())
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithText("Connect AI").assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_connect_a_computer)).assertDoesNotExist()
        compose.onNodeWithText("OpenRouter").assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.mobile_connect_computer_only)).assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.usage_plans_account)).assertIsDisplayed()
        compose.onAllNodesWithText("Composio · app.startupbot.ai")[0].assertIsDisplayed()
        compose.onNodeWithText("Connect Zalo").assertIsDisplayed()
        compose.onNodeWithText("Manage messages, customers and orders.").assertDoesNotExist()
        compose.onNodeWithText("Google Calendar").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextInput("Zalo")
        compose.onNodeWithText(compose.activity.getString(R.string.usage_plans_account)).assertDoesNotExist()
        compose.onNodeWithText("Composio · app.startupbot.ai").assertDoesNotExist()
        compose.onNodeWithText("Connect AI").assertDoesNotExist()
        compose.onNodeWithTag("shop-open-zalo").assertIsDisplayed().performClick()
        val guide = compose.onNodeWithTag("zalo-token-guide")
        val firstStep = compose.onNodeWithText("Zalo Bot Manager", substring = true)
        firstStep.assertDoesNotExist()
        guide.assertIsDisplayed().performClick()
        firstStep.assertExists()
        compose.onNodeWithText("Bot Token", substring = true).assertExists()
        guide.performClick()
        firstStep.assertDoesNotExist()
        assertEquals(0, asked("/api/connections/zalo"))
        compose.onNodeWithTag("zalo-close").assertIsDisplayed().performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("POS")
        compose.onNodeWithTag("shop-open-pos").assertIsDisplayed()
        compose.onNodeWithText("Slack").assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.mobile_connect_computer_only)).assertDoesNotExist()
        assertEquals(0, asked("/api/connectors/catalog"))
        assertEquals(0, asked("/api/connectors/connected"))
        assertEquals(false, scene.session.pairingRequested.value)
    }

    @Test
    @Config(sdk = [34], qualifiers = "vi-w360dp-h800dp")
    fun mobileCatalogOpensEachWebSetupInACustomTabWithoutPairingOrForwardingCredentials() {
        val connection = requireNotNull(Connection.parse("https://account.example.invalid")).copy(
            id = "mobile-" + "a".repeat(64),
            serverEnvironmentId = "startupbot-mobile:https://account.example.invalid",
        )
        val scene = WiringScene(connection = connection, token = "sb_mobile_fixture")
        val activity = compose.activity
        val entries = activity.resources.openRawResource(R.raw.featured_apps).bufferedReader().use {
            MobileConnectorDirectory.bundled(it.readText())
        }
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { MobileConnectScreen(rememberCompanionNavigator()) }
            }
        }
        compose.onNodeWithText("Kết nối Zalo").assertIsDisplayed()
        compose.onNodeWithText("Nhận tin nhắn, quản lý khách và đơn hàng.").assertDoesNotExist()
        compose.onNodeWithTag("shop-open-zalo").assertIsDisplayed().performClick()
        compose.onNodeWithTag("zalo-token-guide").assertIsDisplayed()
        compose.onNodeWithTag("zalo-close").assertIsDisplayed().performClick()
        assertEquals(null, shadowOf(activity).nextStartedActivity)
        fun assertSetup(fragment: String) {
            val intent = requireNotNull(shadowOf(activity).nextStartedActivity)
            assertEquals(Intent.ACTION_VIEW, intent.action)
            assertEquals("https://app.startupbot.ai/#$fragment", intent.dataString)
            assertEquals(true, intent.hasExtra(CustomTabsIntent.EXTRA_SESSION))
            val headers = requireNotNull(intent.getBundleExtra(Browser.EXTRA_HEADERS))
            assertEquals(setOf("Accept-Language"), headers.keySet())
            assertEquals(android.os.LocaleList.getAdjustedDefault()[0]?.toLanguageTag(), headers.getString("Accept-Language"))
            assertEquals(false, intent.hasExtra(Intent.EXTRA_TEXT))
            assertEquals(null, intent.clipData)
            compose.onNodeWithText(activity.getString(R.string.ui_connected)).assertDoesNotExist()
            compose.onNodeWithText(activity.getString(R.string.ui_connect_a_computer)).assertDoesNotExist()
        }
        val search = compose.onNode(hasSetTextAction())
        for (id in listOf("printer", "pos", "kiotviet", "sapo")) {
            search.performTextReplacement(id)
            compose.onNodeWithText("Composio · app.startupbot.ai").assertDoesNotExist()
            compose.onNodeWithTag("shop-open-$id").assertIsDisplayed().performClick()
            assertSetup("counter-$id")
        }
        for (card in entries) {
            search.performTextReplacement(card.slug)
            compose.onNodeWithContentDescription(activity.getString(R.string.ui_connect, card.label))
                .assertIsDisplayed().performClick()
            assertSetup("connect-${card.slug}")
        }
        search.performTextReplacement("gmail")
        compose.onNodeWithText(activity.getString(R.string.usage_plans_account)).assertIsDisplayed()
        compose.onNodeWithText("Composio · app.startupbot.ai").assertIsDisplayed()
        compose.onNodeWithText(activity.getString(R.string.mobile_device_open)).assertIsDisplayed()
        compose.onNodeWithText("Gmail").assertIsDisplayed().performClick()
        compose.onNodeWithText(activity.getString(R.string.mobile_device_open)).assertIsDisplayed().performClick()
        assertSetup("connect-gmail")
        assertEquals(null, shadowOf(activity).nextStartedActivity)
        assertEquals(0, asked("/api/connectors/catalog"))
        assertEquals(0, asked("/api/connectors/connected"))
        assertEquals(false, scene.session.pairingRequested.value)
    }

    @Test
    fun browserSetupOnlyAllowsSupportedCountersAndUniqueBundledApps() {
        val gmail = ConnectorCard("gmail", "Gmail", "Mail")
        with(MobileConnectorDirectory) {
            assertEquals(null, featuredUrl(gmail, emptyList()))
            assertEquals(null, featuredUrl(gmail, listOf(gmail, gmail)))
            assertEquals(null, featuredUrl(gmail.copy(label = "Other"), listOf(gmail)))
            for (slug in listOf("Gmail", "gmail?account=a", "gmail/approve", "gmail#x", "a".repeat(86))) {
                val invalid = gmail.copy(slug = slug)
                assertEquals(null, featuredUrl(invalid, listOf(invalid)))
            }
            for (id in listOf("zalo", "print", "pos/transfer", "sapo&token=x", "printer?order=DH001")) {
                assertEquals(null, counterUrl(id))
            }
        }
    }

    @Test
    fun retailSearchSupportsVietnameseWithOrWithoutAccentsAndKeepsZaloFirst() {
        assertEquals(listOf("zalo", "printer", "pos", "kiotviet", "sapo"), shopShortcuts("", true).map { it.first })
        assertEquals("Máy in (Thử nghiệm)", shopShortcuts("may in", true).single().second)
        assertEquals("printer", shopShortcuts("MÁY IN", true).single().first)
        assertEquals("Printer (Beta)", shopShortcuts("printer", false).single().second)
        assertEquals("kiotviet", shopShortcuts("kiotviet retail", true).single().first)
        assertEquals("sapo", shopShortcuts("sapo web", false).single().first)
        assertEquals(true, shopShortcuts("Google Sheets", true).isEmpty())
    }

    @Test
    fun posKeepsNamedAndDescribedRegistersWithoutMatchingPost() {
        val cards = listOf(
            ConnectorCard("cashier", "Quầy A", "POS receipts"),
            ConnectorCard("square", "Square POS", "Receipts"),
            ConnectorCard("slack", "Slack", "Post updates"),
        )
        fun results(query: String, exactShop: Boolean) =
            MobileConnectorDirectory.grouped(cards, emptyList(), query, emptyMap(), exactShop)
                .values.flatten().map { it.slug }.toSet()
        assertEquals(setOf("cashier", "square"), results("PoS", true))
        assertEquals(setOf("slack"), results("Post", false))
    }

    @Test
    @Config(sdk = [34], qualifiers = "vi-w390dp-h844dp")
    fun printerSearchDoesNotHideAnUnavailableAccountStore() {
        connected = emptyInventory.replace("ok", "unavailable")
        val scene = WiringScene(connection = requireNotNull(Connection.parse(server.url("/").toString()))) {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            }
        }
        val owner = ResumableOwner()
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment, LocalLifecycleOwner provides owner) {
                CompanionTheme(darkTheme = false) { ConnectedAppsScreen(onBack = {}) }
            }
        }
        try {
            compose.runOnIdle { scene.session.connect() }
            val label = compose.activity.getString(R.string.ui_accounts_could_not_be_re_checked)
            compose.waitUntil(5_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
            compose.onNode(hasSetTextAction()).performTextInput("may in")
            compose.onNodeWithTag("shop-open-printer").assertIsDisplayed()
            compose.onNodeWithText(label).assertIsDisplayed()
        } finally {
            compose.runOnUiThread { scene.session.disconnect() }
        }
    }

    private fun asked(path: String): Int = hits[path]?.get() ?: 0

    private class ResumableOwner : LifecycleOwner {
        val registry = LifecycleRegistry(this).apply {
            currentState = Lifecycle.State.RESUMED
        }
        override val lifecycle: Lifecycle get() = registry
    }
}
