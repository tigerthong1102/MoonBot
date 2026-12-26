// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotProject
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.ModelSelection
import kotlin.test.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NativeThreadFolderMoveMenuTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val task = BotTask("t1", "Fixture report", 1.0)
    private fun bot(task: BotTask) = Bot("b1", "main", "Fixture", "", "", true, "blue", false,
        ModelSelection("fixture", "fixture"), 1.0, tasks = listOf(task),
        projects = listOf(BotProject("reports", "Reports")), mainThreadId = "main")

    @Test
    fun choosesAnExistingFolderAndUnfileIsDisabledWhenAlreadyUnfiled() {
        val selections = mutableListOf<String?>()
        compose.setContent { MaterialTheme { NativeThreadFolderMoveMenu(bot(task), task, true) { selections.add(it) } } }
        compose.onNodeWithText("Move to folder").performClick()
        compose.onNodeWithText("No folder").assertIsNotEnabled()
        compose.onNodeWithText("Reports").performClick()
        compose.runOnIdle { assertEquals(listOf<String?>("reports"), selections) }
    }

    @Test
    fun selectsNullForUnfileAndDisablesCurrentFolder() {
        val filed = task.copy(projectId = "reports")
        val selections = mutableListOf<String?>()
        compose.setContent { MaterialTheme { NativeThreadFolderMoveMenu(bot(filed), filed, true) { selections.add(it) } } }
        compose.onNodeWithText("Move to folder").performClick()
        compose.onNodeWithText("Reports").assertIsNotEnabled()
        compose.onNodeWithText("No folder").performClick()
        compose.runOnIdle { assertEquals(listOf<String?>(null), selections) }
    }

    @Test
    fun hidesMoveForUnsupportedOrUnknownMainScope() {
        compose.setContent {
            MaterialTheme {
                NativeThreadFolderMoveMenu(bot(task), task, true, null)
                NativeThreadFolderMoveMenu(bot(task).copy(mainThreadId = null), task, true) { error("unexpected move") }
            }
        }
        compose.onNodeWithText("Move to folder").assertDoesNotExist()
    }
}
