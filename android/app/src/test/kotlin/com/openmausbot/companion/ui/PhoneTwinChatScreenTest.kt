package com.openmausbot.companion.ui

import android.app.KeyguardManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTextInput
import androidx.core.app.ActivityOptionsCompat
import androidx.lifecycle.Lifecycle
import com.openmausbot.companion.storage.PhoneTwinChat
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.PhoneTwinOwner
import com.openmausbot.companion.core.PhoneTwinScope
import java.io.File
import kotlin.test.assertFails
import com.openmausbot.companion.core.DeviceSource
import org.json.JSONObject
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.SQLiteMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w411dp-h891dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
class PhoneTwinChatScreenTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private class Credentials : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry get() = this
        var requestCode = -1
        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
            this.requestCode = requestCode
        }
    }

    @Test fun memoryKeepsTheCurrentListAndProtectsUnfinishedNotes() {
        val scope=PhoneTwinScope(owner('a'),1)
        val picker=MemoryPicker().apply { expanded=true }
        PhoneTwinChat(File(compose.activity.noBackupFilesDir,"memory-ui.sqlite")).use { store ->
            store.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","sample.md","document","Apricot"))
            compose.setContent {
                androidx.compose.foundation.layout.Column(Modifier.verticalScroll(rememberScrollState())) {
                    DeviceMemoryPanel(store,Triple(picker,{error("Unexpected picker")},{error("Unexpected export")}),
                        false,null,scope,0,{true},{})
                }
            }
            compose.onNodeWithText("✓ AI Twin").performClick()
            compose.onNodeWithText("sample.md",substring=true).assertExists()
            compose.onNodeWithText("Skill · SKILL.md").performClick().assertIsOn()
            compose.onNode(hasSetTextAction()).performTextInput("Private note")
            compose.onNodeWithText("Choose a document").assertIsNotEnabled()
            compose.onNodeWithText("Export").assertIsNotEnabled()
            compose.onNodeWithText("Cancel").performClick()
            compose.onNodeWithText("Choose a document").assertIsEnabled()
            compose.onNodeWithText("Export").assertIsEnabled()
        }
    }

    @Test fun memoryExportKeepsItsDestinationAndCanRetryWithoutTheRow() {
        val ctx = compose.activity
        val scope = PhoneTwinScope(owner('a'), 1)
        val output = File.createTempFile("memory-bundle", ".json", ctx.cacheDir)
        val uri = android.net.Uri.fromFile(output)
        val visible = androidx.compose.runtime.mutableStateOf(false)
        var allowed = false
        PhoneTwinChat(File(ctx.noBackupFilesDir, "export-ui.sqlite")).use { store ->
            store.memory.add("twin", DeviceSource("twin", "first.txt", "document", "First"))
            store.memory.add("twin", DeviceSource("twin", "second.txt", "document", "Second"))
            val items = store.memory.list("twin", 10)
            val picker = MemoryPicker().apply {
                expanded = true
                outgoing = items
                selected = uri
            }
            compose.setContent {
                DeviceMemoryExport(store, picker) { allowed }
                if (visible.value) {
                    androidx.compose.foundation.layout.Column(Modifier.verticalScroll(rememberScrollState())) {
                        DeviceMemoryPanel(store, Triple(picker, { error("Unexpected import") }, { error("Unexpected picker") }),
                            false, null, scope, 0, { true }, {})
                    }
                }
            }
            compose.waitUntil(5000) { picker.exportFailed }
            assertEquals(uri, picker.selected)
            assertEquals(items, picker.outgoing)
            assertEquals(0L, output.length())
            compose.runOnIdle { allowed = true; visible.value = true }
            compose.onNodeWithText("Retry").performScrollTo().assertIsEnabled().performClick()
            compose.runOnIdle { assertEquals(1, picker.exportAttempt) }
            compose.waitUntil(5000) { picker.selected == null }
            assertEquals(null, picker.outgoing)
            assertTrue(!picker.exportFailed)
            assertEquals(store.memory.exportBundle(items).decodeToString(), output.readText())
            val single = File.createTempFile("memory-item", ".json", ctx.cacheDir)
            compose.runOnIdle { visible.value = false }
            compose.runOnIdle {
                picker.outgoing = listOf(items.first())
                picker.selected = android.net.Uri.fromFile(single)
                androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            }
            compose.waitForIdle()
            compose.waitUntil(5000) { picker.selected == null }
            assertEquals(store.memory.export(items.first()).decodeToString(), single.readText())
        }
    }

    @Test fun exportRequiresApprovalAndDeleteRequiresConfirmation() {
        val ctx = compose.activity
        val file = File(ctx.noBackupFilesDir, "profile-ui.sqlite")
        val output = File(ctx.cacheDir, "approved-test-export.json")
        PhoneTwinChat(file).use { store ->
            val lesson = store.send("Q: When?\nA: Friday")
            store.approve(lesson, true)
            store.send("Q: Draft?\nA: Private")
            val pending = androidx.compose.runtime.mutableStateOf<android.net.Uri?>(android.net.Uri.fromFile(output))
            compose.setContent {
                androidx.compose.foundation.layout.Column {
                    PhoneTwinProfile(store, pending.value, {}, { pending.value = null }, {}, { true }, {})
                }
            }
            compose.waitUntil(5000) { output.length()>0 && pending.value==null }
            compose.onNodeWithText("Twin name").performTextInput("Local")
            compose.onNodeWithText("Create named Twin").performClick()
            compose.onNodeWithText("Save approved lessons to selected file").assertDoesNotExist()
            val result = org.json.JSONObject(output.readText())
            assertEquals("", result.getString("name"))
            assertEquals("Local",store.profile().name)
            assertEquals(1, result.getJSONArray("lessons").length())
            compose.onNodeWithText("Pause learning and recall").performClick()
            assertTrue(store.profile().paused)
            compose.onNodeWithText("Delete local Twin").performClick()
            compose.onNodeWithText("Cancel").performClick()
            assertTrue(store.profile().paused)
            output.delete()
        }
    }

    @Test fun pasteSelectApproveAndWithdrawImportedExcerpts() {
        val file = File(compose.activity.noBackupFilesDir, "excerpt-ui.sqlite")
        PhoneTwinChat(file).use { store ->
            val shown = androidx.compose.runtime.mutableStateOf(true)
            compose.setContent {
                if (shown.value) androidx.compose.foundation.layout.Column { PhoneTwinImport(store, null, {}, {}, {}, { true }) }
            }
            compose.onNodeWithText("Import excerpts").performClick()
            compose.onNode(hasSetTextAction()).performTextInput("token=synthetic")
            assertEquals("", store.importDraft().transcript)
            assertTrue(store.importedSources().isEmpty())
            compose.onNode(hasSetTextAction()).performTextReplacement("ordinary line\n".repeat(257))
            compose.onNodeWithText("Question line").assertDoesNotExist()
            assertEquals("", store.importDraft().transcript)
            compose.onNode(hasSetTextAction()).performTextClearance()
            compose.onNode(hasSetTextAction()).performTextInput("Q: When?\nA: Thursday")
            compose.onNodeWithText("Question line").performClick()
            compose.onNodeWithText("Q: When?").performClick()
            compose.onNodeWithText("Answer line").performClick()
            compose.onNodeWithText("A: Thursday").performClick()
            compose.onNodeWithText("Add excerpt").performClick()
            assertTrue(store.importedSources().isEmpty())
            compose.runOnIdle { shown.value = false }
            compose.waitForIdle()
            compose.runOnIdle { shown.value = true }
            compose.onNodeWithText("Approve selected excerpts").performClick()
            store.send("When?")
            assertEquals("Thursday", store.page().entries.last().recalled)
            compose.onNodeWithText("Withdraw imported source").assertDoesNotExist()
            compose.onNodeWithText("Pasted transcript").performClick()
            compose.onNodeWithText("When?\nThursday").assertExists()
            compose.onNodeWithText("Withdraw imported source").performClick()
            assertTrue(store.importedSources().isEmpty())
            assertEquals(null, store.page().entries.last().recalled)
        }
    }

    private fun owner(id: Char, issuer: String = "https://account.example.com"): PhoneTwinOwner =
        requireNotNull(PhoneTwinOwner.from(requireNotNull(Connection.parse(issuer)).copy(
            id = "mobile-" + id.toString().repeat(64), serverEnvironmentId = "startupbot-mobile:$issuer",
        )))

    @Test fun specificTermsOutrankGenericHitsAndUnaccentedNotesStillMatch() {
        PhoneTwinChat(File(compose.activity.noBackupFilesDir,"ranking.sqlite")).use { chat ->
            val source = DeviceSource("twin","Policy","document","Refund ETA is 14 days.")
            chat.memory.add("twin",source)
            repeat(5) { chat.memory.add("twin",source.copy(text="Available colors café $it")) }
            assertEquals(source,chat.memory.recall("twin","Available refund ETA?").first())
            val ascii = source.copy(text="Doi tra trong 7 ngay.")
            chat.memory.add("twin",ascii)
            assertEquals(ascii,chat.memory.recall("twin","đổi").first())
        }
    }

    @Test fun mergeBundleIsScopedAtomicAndRepeatable() {
        val folder = compose.activity.noBackupFilesDir
        PhoneTwinChat(File(folder, "bundle-from.sqlite")).use { original ->
            PhoneTwinChat(File(folder, "bundle-to.sqlite")).use { target ->
                val note = DeviceSource("twin","Lotus","text","Ngày mai")
                val skill = DeviceSource("twin","SKILL.md","skill","Xin chào")
                original.memory.add("twin",note)
                original.memory.add("twin",skill)
                original.memory.add("ken",note.copy(scope="ken"))
                val data = original.memory.exportBundle(original.memory.list("twin",129)).decodeToString()
                val invalid = JSONObject(data)
                invalid.getJSONArray("sources").getJSONObject(1).put("scope","ken")
                assertFails { target.memory.merge("twin",invalid) }
                assertFails { target.memory.merge("personal",JSONObject(data)) }
                assertEquals(0L,target.memory.usage())
                target.memory.add("twin",note)
                repeat(2) { target.memory.merge("twin",JSONObject(data)) }
                assertEquals(listOf(skill,note),target.memory.list("twin",129).map(target.memory::read))
            }
        }
    }

    @Test fun removingATwinDiscardsPendingFilesAndExportDestinations() {
        val picker = MemoryPicker().apply {
            awaiting = true
            exportFailed = true
            selected = android.net.Uri.parse("content://fixture/twin")
            outgoing = listOf(com.openmausbot.companion.storage.DeviceMemory.Item(1L, "twin", "Old note", "text", 5))
            draftState.value = "Old note"
            skill = true
            expanded = true
        }
        picker.clear()
        assertEquals(null, picker.selected)
        assertEquals(null, picker.outgoing)
        assertEquals("", picker.draftState.value)
        assertTrue(!picker.awaiting && !picker.skill && !picker.expanded && !picker.exportFailed)
    }

    private fun awaitOpenStore() {
        compose.waitForIdle()
        compose.waitUntil(5000) {
            compose.onAllNodes(hasText("Twin profile and permissions") or hasSetTextAction()).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test fun accountChangesSwitchStoresWithoutCredentialsAndKeepLegacyUnassigned() {
        val credential = Credentials()
        val root = compose.activity.noBackupFilesDir
        val legacy = File(root, "phone-twin-chat.sqlite")
        legacy.writeText("legacy sentinel")
        val accountA = owner('a')
        val accountB = owner('b')
        val active = androidx.compose.runtime.mutableStateOf<PhoneTwinScope?>(PhoneTwinScope(accountA, 1))
        PhoneTwinChat(accountA.database(root)).use { it.saveDraft("Private account A", null) }
        val keyguard = compose.activity.getSystemService(KeyguardManager::class.java)
        shadowOf(keyguard).setIsDeviceSecure(true)
        shadowOf(keyguard).setIsKeyguardSecure(true)
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides credential) {
                CompanionTheme(darkTheme = false) { PhoneTwinChatScreen(active.value, { active.value }) {} }
            }
        }
        val list = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollToIndex))
        fun expectAccountADraft() {
            awaitOpenStore()
            list.performScrollToNode(hasSetTextAction())
            compose.onNode(hasSetTextAction() and hasText("Private account A")).assertExists()
            compose.onNodeWithText("Unlock chat").assertDoesNotExist()
            assertEquals(-1, credential.requestCode)
        }
        expectAccountADraft()
        compose.runOnIdle { active.value = PhoneTwinScope(accountA, 2) }
        expectAccountADraft()
        compose.runOnIdle { active.value = PhoneTwinScope(accountB, 3) }
        awaitOpenStore()
        list.performScrollToNode(hasSetTextAction())
        compose.onNode(hasSetTextAction() and hasText("")).assertExists()
        compose.onNodeWithText("Private account A").assertDoesNotExist()
        assertEquals(-1, credential.requestCode)
        PhoneTwinChat(accountB.database(root)).use { assertEquals("", it.draft().body) }
        PhoneTwinChat(accountA.database(root)).use { assertEquals("Private account A", it.draft().body) }
        compose.runOnIdle { active.value = null }
        compose.onNodeWithText("Sign in to your StartupBot account to access AI Twin.").assertExists()
        compose.onNodeWithText("Unlock chat").assertDoesNotExist()
        assertEquals("legacy sentinel", legacy.readText())
    }

    @Test fun opensDirectlyReviewsSourceAndRestoresDraftOnResume() {
        val credential = Credentials()
        val scope = PhoneTwinScope(owner('a'), 1)
        val file = scope.owner.database(compose.activity.noBackupFilesDir)
        val question = "When do we meet?"
        val answer = "Thursday afternoon."
        val draft = "Still composing"
        val keyguard = compose.activity.getSystemService(KeyguardManager::class.java)
        shadowOf(keyguard).setIsDeviceSecure(true)
        shadowOf(keyguard).setIsKeyguardSecure(true)
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides credential) {
                CompanionTheme(darkTheme = false) { PhoneTwinChatScreen(scope, { scope }) {} }
            }
        }
        val list = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollToIndex))
        fun tap(text: String) {
            list.performScrollToNode(hasText(text))
            compose.onNodeWithText(text).performClick()
        }
        fun type(text: String) {
            list.performScrollToNode(hasSetTextAction())
            compose.onNode(hasSetTextAction()).performTextInput(text)
        }
        compose.onNodeWithText("Unlock chat").assertDoesNotExist()
        assertEquals(-1, credential.requestCode)
        awaitOpenStore()
        type(question)
        tap("Send")
        tap("Answer this question")
        type(answer)
        tap("Send")
        tap("Approve lesson")
        type(question)
        tap("Send")
        PhoneTwinChat(file).use { assertEquals(answer, it.page().entries.last().recalled) }
        tap("Withdraw lesson")
        PhoneTwinChat(file).use { assertEquals(null, it.page().entries.last().recalled) }
        type(draft)
        PhoneTwinChat(file).use { assertEquals(draft, it.draft().body) }
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        awaitOpenStore()
        compose.onNodeWithText("Unlock chat").assertDoesNotExist()
        assertEquals(-1, credential.requestCode)
        list.performScrollToNode(hasSetTextAction())
        compose.onNode(hasSetTextAction() and hasText(draft)).assertExists()
    }
}
