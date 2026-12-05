package com.openmausbot.companion.ui

import android.app.Activity
import android.app.KeyguardManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.core.app.ActivityOptionsCompat
import androidx.lifecycle.Lifecycle
import com.openmausbot.companion.storage.PhoneTwinChat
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

    @Test fun requiresUnlockReviewsSourceAndRestoresDraftAfterRelocking() {
        val credential = Credentials()
        val file = File(compose.activity.noBackupFilesDir, "phone-twin-chat.sqlite")
        val question = "When do we meet?"
        val answer = "Thursday afternoon."
        val draft = "Still composing"
        val keyguard = compose.activity.getSystemService(KeyguardManager::class.java)
        shadowOf(keyguard).setIsDeviceSecure(true)
        shadowOf(keyguard).setIsKeyguardSecure(true)
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides credential) {
                CompanionTheme(darkTheme = false) { PhoneTwinChatScreen {} }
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
