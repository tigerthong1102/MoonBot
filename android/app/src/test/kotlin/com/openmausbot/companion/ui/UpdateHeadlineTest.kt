package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.test.assertEquals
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
class UpdateHeadlineTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun alignedHeadlinesHaveIndependentTargetsAndExpandAtLargeType() {
        val pinned = "Lên lịch cho nhóm AI để mỗi sáng bạn nhận báo cáo ngay khi mở máy"
        val other = "AI News"
        val scale = mutableStateOf(1f)
        val direction = mutableStateOf(LayoutDirection.Ltr)
        val taps = mutableListOf<String>()
        compose.setContent {
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, scale.value),
                LocalLayoutDirection provides direction.value,
            ) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
                    UpdateHeadline(pinned, "Pinned", Modifier.fillMaxWidth()) { taps.add(pinned) }
                    UpdateHeadline(other, null, Modifier.fillMaxWidth()) { taps.add(other) }
                }
            }
        }
        for (dir in LayoutDirection.entries) for (size in listOf(1f, 1.6f)) {
            compose.runOnIdle { scale.value = size; direction.value = dir; taps.clear() }
            val first = compose.onNodeWithText(pinned).assertIsDisplayed()
            val second = compose.onNodeWithText(other).assertIsDisplayed()
            val a = first.getUnclippedBoundsInRoot()
            val b = second.getUnclippedBoundsInRoot()
            assertTrue(a.bottom - a.top >= 48.dp && b.bottom - b.top >= 48.dp && a.bottom <= b.top)
            val text = compose.onNodeWithText(pinned, useUnmergedTree = true)
            val t1 = text.getUnclippedBoundsInRoot()
            val t2 = compose.onNodeWithText(other, useUnmergedTree = true).getUnclippedBoundsInRoot()
            if (dir == LayoutDirection.Ltr) assertEquals(t2.left, t1.left) else assertEquals(t2.right, t1.right)
            val layout = mutableListOf<TextLayoutResult>()
            text.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
            if (size > 1f) assertTrue(!layout.single().hasVisualOverflow) else assertTrue(layout.single().lineCount <= 3)
            first.performClick()
            second.performClick()
            compose.runOnIdle { assertEquals(listOf(pinned, other), taps) }
        }
    }
}
