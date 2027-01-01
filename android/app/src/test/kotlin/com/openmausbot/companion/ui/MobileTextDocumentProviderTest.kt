package com.openmausbot.companion.ui

import android.content.ContentProvider
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.core.app.ActivityOptionsCompat
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.StreamFrame
import com.openmausbot.companion.core.target
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import android.content.ContentValues
import android.content.pm.ProviderInfo
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowContentResolver

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MobileTextDocumentProviderTest {
    @get:Rule
    val temp = TemporaryFolder()
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun pairedHomeOffersMicAndAudioAsARemovableDraft() = withKenHome(mobile = false) { registry, draft, sharing ->
        compose.onNodeWithText("Choose file").assertIsEnabled().performClick()
        compose.runOnIdle {
            assertTrue("audio/mp4" in registry.mimeTypes)
            assertTrue("audio/*" !in registry.mimeTypes)
            val (_, uri) = provide("sample.m4a", "audio/mp4")
            assertTrue(registry.dispatchResult(registry.requestCode, listOf(uri)))
        }
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            draft.items.size == 1
        }
        compose.onNodeWithText("sample.m4a").assertIsDisplayed()
        compose.onNodeWithContentDescription("Send").assertDoesNotExist()
        compose.onNodeWithText("Allow and send").assertIsEnabled()
        compose.onNodeWithText("Not now").performClick()
        compose.runOnIdle {
            val pending = checkNotNull(sharing.choice.value)
            assertTrue(!pending.allowed)
            assertTrue(sharing.set(pending, true))
        }
        compose.onNodeWithContentDescription("Send").assertIsEnabled()
        compose.onNodeWithContentDescription("Remove sample.m4a").performClick()
        compose.runOnIdle { assertTrue(draft.items.isEmpty()) }
    }

    @Test
    fun standaloneHomeOffersMicAndLocalTextAndPdfWithoutRawUploads() = withKenHome(mobile = true) { registry, draft, _ ->
        compose.onNodeWithText("Photo Library").assertDoesNotExist()
        compose.onNodeWithText("Choose file").assertDoesNotExist()
        compose.onNodeWithText("Preview PDF").assertIsEnabled()
        compose.onNodeWithText("Import text").assertIsEnabled().performClick()
        compose.runOnIdle {
            assertEquals(MobileTextImport.mimeTypes.toSet(), registry.mimeTypes.toSet())
            assertTrue(registry.mimeTypes.none { it.startsWith("audio/") })
            assertTrue(draft.items.isEmpty())
        }
    }

    @Test
    fun homeToolsLinkToConnectWithoutSendingOrStartingAnImport() {
        var selected = HubTab.HOME
        withKenHome(mobile = true, select = { selected = it }) { registry, _, _ ->
            compose.onNodeWithText("Start dictation").assertIsEnabled()
            compose.onNodeWithText("Zalo").assertDoesNotExist()
            compose.onNodeWithText("Connect Apps").assertIsEnabled().performClick()
            compose.runOnIdle {
                assertEquals(HubTab.CONNECT, selected)
                assertEquals(-1, registry.requestCode)
            }
        }
    }

    private fun withKenHome(mobile: Boolean, select: (HubTab) -> Unit = {},
                            checkPicker: (PickerRegistry, ChatDraftHolder.Attachments, com.openmausbot.companion.core.MobileChatSharing) -> Unit) {
        val registry = PickerRegistry()
        val environmentId = if (mobile) "startupbot-mobile:fixture" else "paired-fixture"
        val sends = AtomicInteger()
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.method == "POST" && (request.path?.startsWith("/api/files") == true ||
                        request.path?.contains("/messages") == true)) sends.incrementAndGet()
                    return MockResponse().setHeader("Content-Type", "application/json").setBody(when {
                        request.path?.startsWith("/.well-known/") == true -> """{"environmentId":"$environmentId","label":"Fixture"}"""
                        request.path?.startsWith("/api/instances") == true -> """{"instances":[]}"""
                        else -> """{"messages":[],"hasMore":false}"""
                    })
                }
            }
            server.start()
            val fixture = bot(name = "Ken").copy(chiefOfStaff = true)
            val connection = Connection(
                id = "home-fixture", name = "Fixture", host = "127.0.0.1", port = server.port,
                serverEnvironmentId = environmentId,
            )
            val scene = WiringScene(connection = connection, fleet = Fleet(listOf(fixture), emptyList())) {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                    awaitCancellation()
                }
            }
            try {
                compose.runOnIdle { scene.session.connect() }
                compose.waitUntil(5_000) {
                    compose.waitForIdle()
                    scene.session.state.value.bot(fixture.id) != null
                }
                val state = scene.session.state.value
                val owner = checkNotNull(state.homeOwner(connection.id, scene.session.clientEpoch.value))
                val drafts = HomeDraftModel()
                val navigator = CompanionNavigator()
                compose.setContent {
                    CompositionLocalProvider(LocalCompanion provides scene.environment, LocalActivityResultRegistryOwner provides registry) {
                        CompanionTheme(darkTheme = false) {
                            MobileHub(navigator, HubTab.HOME, select, drafts, 1, owner, state, null) { true }
                        }
                    }
                }
                compose.onNodeWithText("Ask Ken").assertIsDisplayed()
                for (label in listOf("More", "Start dictation")) {
                    val target = compose.onNodeWithContentDescription(label).assertIsDisplayed().assertIsEnabled()
                    val bounds = target.getUnclippedBoundsInRoot()
                    assertTrue(bounds.right - bounds.left >= 48.dp && bounds.bottom - bounds.top >= 48.dp, "$label $bounds")
                }
                compose.onNodeWithContentDescription("More").performClick()
                checkPicker(registry, drafts.forOwner(1, owner, state.clearRevisions).attachments(fixture.threadId), scene.session.mobileSharing)
                compose.waitForIdle()
                assertEquals(0, sends.get())
            } finally {
                scene.session.disconnect()
            }
        }
    }

    @Test
    fun restoresPickerRequestAndDisablesMicUntilTheDocumentIsRead() {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val (_, uri) = provide("notes.txt", "text/plain") {
            entered.countDown()
            check(release.await(5, TimeUnit.SECONDS))
        }
        val registry = PickerRegistry()
        val restore = StateRestorationTester(compose)
        val environmentId = "startupbot-mobile:fixture"
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = MockResponse()
                    .setHeader("Content-Type", "application/json")
                    .setBody(when {
                        request.path?.startsWith("/.well-known/") == true -> """{"environmentId":"$environmentId","label":"Fixture"}"""
                        request.path?.startsWith("/api/instances") == true -> """{"instances":[]}"""
                        else -> """{"messages":[],"hasMore":false}"""
                    })
            }
            server.start()
            val fixture = bot()
            val scene = WiringScene(
                connection = Connection(
                    id = "mobile-fixture", name = "Fixture", host = "127.0.0.1", port = server.port,
                    serverEnvironmentId = environmentId,
                ),
                fleet = Fleet(listOf(fixture), emptyList()),
            ) {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                    awaitCancellation()
                }
            }
            try {
                restore.setContent {
                    CompositionLocalProvider(LocalCompanion provides scene.environment, LocalActivityResultRegistryOwner provides registry) {
                        CompanionTheme(darkTheme = false) {
                            ChatScreen(Destination.Chat(Chat.BotChat(fixture).target), {}, {}, {}, {})
                        }
                    }
                }
                compose.runOnIdle { scene.session.connect() }
                try {
                    compose.waitUntil(5_000) {
                        compose.waitForIdle()
                        scene.session.state.value.bot(fixture.id) != null
                    }
                } catch (error: Throwable) {
                    throw AssertionError(
                        "Fixture status ${scene.session.status.value}, restore ${scene.session.restoreState.value}," +
                            " connection ${scene.session.connection.value}, ${server.requestCount} requests",
                        error,
                    )
                }
                compose.onNodeWithContentDescription("More").performClick()
                compose.onNodeWithText("Import text").performClick()
                restore.emulateSavedInstanceStateRestore()
                compose.runOnIdle { assertTrue(registry.dispatchResult(registry.requestCode, uri)) }
                compose.waitUntil(5_000) { entered.count == 0L }
                compose.onNodeWithContentDescription("Start dictation").assertIsNotEnabled()
                restore.emulateSavedInstanceStateRestore()
                compose.waitForIdle()
                compose.onNodeWithContentDescription("Start dictation").assertIsNotEnabled()
                release.countDown()
                try {
                    compose.waitUntil(5_000) {
                        compose.waitForIdle()
                        scene.environment.chatDrafts.get(fixture.threadId)?.typedSnapshot == "Kế hoạch"
                    }
                } catch (error: Throwable) {
                    val model = androidx.lifecycle.ViewModelProvider(compose.activity)[MobileTextImportModel::class.java]
                    throw AssertionError("Import pending ${model.pending}, draft ${scene.environment.chatDrafts.get(fixture.threadId)}", error)
                }
                compose.onNodeWithText("Kế hoạch").assertIsEnabled()
                compose.onNodeWithContentDescription("Start dictation").assertIsEnabled()
            } finally {
                release.countDown()
                scene.session.disconnect()
            }
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun stalledProviderTimesOutAndItsLateResultIsIgnored() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        Dispatchers.setMain(dispatcher)
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val (_, uri) = provide("notes.txt", "text/plain") {
            entered.countDown()
            while (release.count > 0) {
                try { release.await() } catch (_: InterruptedException) { }
            }
        }
        val finished = CountDownLatch(1)
        val model = MobileTextImportModel(timeoutMillis = 1_000, workerFinished = { finished.countDown() })
        val originalLock = ChatDraftHolder.Attachments()
        try {
            model.start(listOf("mobile-fixture", "thread"), RuntimeEnvironment.getApplication().contentResolver, uri, originalLock)
            assertTrue(originalLock.preparing.value)
            runCurrent()
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            advanceTimeBy(1_001)
            runCurrent()
            assertTrue(model.pending?.result?.isFailure == true)
            val (_, otherUri) = provide("healthy.txt", "text/plain", authority = "fixture.mobile.text")
            val healthyDone = CountDownLatch(1)
            val healthy = MobileTextImportModel(timeoutMillis = 1_000, workerFinished = { healthyDone.countDown() })
            healthy.start(listOf("mobile-fixture", "other"), RuntimeEnvironment.getApplication().contentResolver, otherUri, ChatDraftHolder.Attachments())
            runCurrent()
            assertTrue(healthyDone.await(5, TimeUnit.SECONDS))
            runCurrent()
            assertEquals("Kế hoạch", healthy.pending?.result?.getOrNull())
            healthy.discard()
            release.countDown()
            assertTrue(finished.await(5, TimeUnit.SECONDS))
            runCurrent()
            assertTrue(model.pending?.result?.isFailure == true)
            model.discard()
            assertTrue(!originalLock.preparing.value)
        } finally {
            release.countDown()
            model.discard()
            Dispatchers.resetMain()
        }
    }

    @Test
    fun systemBackWhileThreadIsOpeningDiscardsThePendingImport() {
        val release = CountDownLatch(1)
        val (_, uri) = provide("notes.txt", "text/plain") { release.await(5, TimeUnit.SECONDS) }
        val scene = WiringScene()
        val model = androidx.lifecycle.ViewModelProvider(compose.activity)[MobileTextImportModel::class.java]
        val lock = ChatDraftHolder.Attachments()
        var left = false
        try {
            compose.setContent {
                CompositionLocalProvider(LocalCompanion provides scene.environment) {
                    CompanionTheme(darkTheme = false) {
                        ChatScreen(Destination.Thread("pending-thread"), {}, { left = true }, {}, {})
                    }
                }
            }
            compose.runOnIdle {
                model.start(listOf("connection", "pending-thread"), compose.activity.contentResolver, uri, lock)
                assertTrue(lock.preparing.value)
                compose.activity.onBackPressedDispatcher.onBackPressed()
            }
            compose.runOnIdle {
                assertTrue(left)
                assertEquals(null, model.pending)
                assertTrue(!lock.preparing.value)
            }
        } finally {
            release.countDown()
            model.discard()
        }
    }

    private class PickerRegistry : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry: ActivityResultRegistry get() = this
        var requestCode = -1
            private set
        var mimeTypes = emptyList<String>()
            private set

        override fun <I, O> onLaunch(
            requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?,
        ) {
            this.requestCode = requestCode
            mimeTypes = (input as? Array<*>)?.filterIsInstance<String>().orEmpty()
        }
    }

    @Test
    fun pairedPickerReadsOnlyExplicitMatchingAudioAndKeepsTheByteLimit() {
        val resolver = RuntimeEnvironment.getApplication().contentResolver
        val (source, uri) = provide("Ghi âm.M4A", "audio/mp4")
        val bytes = "Kế hoạch".toByteArray()
        val file = AttachmentImport.readDocument(resolver, uri, bytes.size)
        assertEquals("Ghi âm.M4A", file.name)
        assertEquals("audio/mp4", file.mime)
        assertTrue(bytes.contentEquals(file.data))
        assertEquals(listOf("r"), source.openModes)
        assertFailsWith<AttachmentImportException> { AttachmentImport.readDocument(resolver, uri, bytes.size - 1) }
        for ((name, mime) in listOf(
            "clip.mp3" to "audio/mp4", "clip.mp3" to "*/*", "clip.mp3" to "application/octet-stream",
            "clip.exe" to "audio/mpeg", "../clip.wav" to "audio/wav", "clip.webm" to "video/webm",
        )) {
            val (rejected, input) = provide(name, mime)
            assertFailsWith<AttachmentImportException> { AttachmentImport.readDocument(resolver, input, 1024) }
            assertTrue(rejected.openModes.isEmpty())
        }
        assertFailsWith<AttachmentImportException> {
            AttachmentImport.readDocument(resolver, Uri.parse("file:///clip.m4a"), 1024)
        }
    }

    @Test
    fun selectedContentUriIsOpenedReadOnly() {
        val (provider, uri) = provide("notes.md", "text/markdown")
        val resolver = RuntimeEnvironment.getApplication().contentResolver
        assertEquals("Kế hoạch", MobileTextImport.read(resolver, uri))
        assertEquals(listOf("r"), provider.openModes)
    }

    @Test
    fun rejectsUntrustedMimeAndFileUriBeforeOpeningContent() {
        val (provider, uri) = provide("notes.txt", "application/octet-stream")
        val resolver = RuntimeEnvironment.getApplication().contentResolver
        for (input in listOf(uri, Uri.parse("file:///notes.txt"))) {
            assertEquals(MobileTextImport.Problem.FORMAT, assertFailsWith<MobileTextImport.Rejected> {
                MobileTextImport.read(resolver, input)
            }.problem)
        }
        assertTrue(provider.openModes.isEmpty())
    }

    private fun provide(name: String, mime: String, authority: String = "fixture.mobile.text", beforeOpen: () -> Unit = {}): Pair<Document, Uri> {
        val file = temp.newFile().apply { writeText("Kế hoạch") }
        val provider = Document(file, name, mime, beforeOpen)
        val uri = Uri.parse("content://$authority/document/selected")
        provider.attachInfo(RuntimeEnvironment.getApplication(), ProviderInfo().apply {
            this.authority = uri.authority
            exported = true
        })
        ShadowContentResolver.registerProviderInternal(uri.authority, provider)
        return provider to uri
    }

    private class Document(
        private val file: File, private val name: String, private val mime: String, private val beforeOpen: () -> Unit,
    ) : ContentProvider() {
        val openModes = mutableListOf<String>()

        override fun onCreate() = true
        override fun getType(uri: Uri) = mime
        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
            openModes += mode
            beforeOpen()
            return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        }

        override fun query(
            uri: Uri, projection: Array<out String>?, selection: String?,
            selectionArgs: Array<out String>?, sortOrder: String?,
        ): Cursor = MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME)).apply { addRow(arrayOf(name)) }

        override fun insert(uri: Uri, values: ContentValues?): Uri? = error("Unexpected write")
        override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = error("Unexpected write")
        override fun update(
            uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?,
        ): Int = error("Unexpected write")
    }
}
