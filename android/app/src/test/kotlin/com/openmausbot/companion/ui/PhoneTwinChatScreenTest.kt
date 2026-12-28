package com.openmausbot.companion.ui

import android.app.Activity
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
            compose.onNodeWithText("Twin name").performTextInput("Local")
            compose.onNodeWithText("Create named Twin").performClick()
            compose.onNodeWithText("Save approved lessons to selected file").performClick()
            val result = org.json.JSONObject(output.readText())
            assertEquals("Local", result.getString("name"))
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

    @Test fun accountChangesRejectLateUnlockAndKeepLegacyUnassigned() {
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
        compose.onNodeWithText("Unlock chat").performClick()
        val oldRequest = credential.requestCode
        compose.runOnIdle { active.value = PhoneTwinScope(accountA, 2) }
        compose.waitForIdle()
        compose.runOnIdle { credential.dispatchResult(oldRequest, Activity.RESULT_OK, null) }
        compose.onNodeWithText("Unlock chat").assertExists()
        compose.onNodeWithText("Private account A").assertDoesNotExist()
        compose.runOnIdle { active.value = PhoneTwinScope(accountB, 3) }
        compose.waitForIdle()
        compose.onNodeWithText("Unlock chat").performClick()
        compose.runOnIdle { assertTrue(credential.dispatchResult(credential.requestCode, Activity.RESULT_OK, null)) }
        compose.waitForIdle()
        compose.onNodeWithText("Private account A").assertDoesNotExist()
        PhoneTwinChat(accountB.database(root)).use { assertEquals("", it.draft().body) }
        PhoneTwinChat(accountA.database(root)).use { assertEquals("Private account A", it.draft().body) }
        compose.runOnIdle { active.value = null }
        compose.onNodeWithText("Sign in to your StartupBot account to access AI Twin.").assertExists()
        compose.onNodeWithText("Unlock chat").assertDoesNotExist()
        assertEquals("legacy sentinel", legacy.readText())
    }

    @Test fun requiresUnlockReviewsSourceAndRestoresDraftAfterRelocking() {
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
        fun unlock(result: Int) {
            compose.onNodeWithText("Unlock chat").performClick()
            compose.runOnIdle {
                assertTrue(credential.requestCode >= 0)
                assertTrue(credential.dispatchResult(credential.requestCode, result, null))
                credential.requestCode = -1
            }
            compose.waitForIdle()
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
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        unlock(Activity.RESULT_CANCELED)
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        unlock(Activity.RESULT_OK)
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
        compose.onNodeWithText("Unlock chat").assertExists()
        compose.onNodeWithText(draft).assertDoesNotExist()
        unlock(Activity.RESULT_OK)
        list.performScrollToNode(hasSetTextAction())
        compose.onNode(hasSetTextAction() and hasText(draft)).assertExists()
    }
}
