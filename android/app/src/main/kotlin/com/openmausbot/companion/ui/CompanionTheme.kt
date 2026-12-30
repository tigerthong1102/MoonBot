// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextDirection

private val LightColors = lightColorScheme(
    primary = Color(0xFF007A45),
    onPrimary = Color.White,
    secondary = Color(0xFF007A45),
    onSecondary = Color.White,
)

private val DarkColors = darkColorScheme(
    primary = Color(0xFF80DEA8),
    onPrimary = Color.Black,
    secondary = Color(0xFF80DEA8),
    onSecondary = Color.Black,
)

private fun TextStyle.readingFromContent(): TextStyle =
    copy(textDirection = TextDirection.ContentOrLtr)

private val ContentDirectedTypography: Typography = Typography().run {
    copy(
        displayLarge = displayLarge.readingFromContent(),
        displayMedium = displayMedium.readingFromContent(),
        displaySmall = displaySmall.readingFromContent(),
        headlineLarge = headlineLarge.readingFromContent(),
        headlineMedium = headlineMedium.readingFromContent().copy(fontSize = CompanionType.title, lineHeight = 24.sp),
        headlineSmall = headlineSmall.readingFromContent().copy(fontSize = CompanionType.title, lineHeight = 24.sp),
        titleLarge = titleLarge.readingFromContent().copy(fontSize = CompanionType.title, lineHeight = 24.sp),
        titleMedium = titleMedium.readingFromContent().copy(fontSize = CompanionType.title, lineHeight = 24.sp),
        titleSmall = titleSmall.readingFromContent().copy(fontSize = CompanionType.content, lineHeight = 22.sp),
        bodyLarge = bodyLarge.readingFromContent().copy(fontSize = CompanionType.content, lineHeight = 22.sp),
        bodyMedium = bodyMedium.readingFromContent().copy(fontSize = CompanionType.content, lineHeight = 22.sp),
        bodySmall = bodySmall.readingFromContent().copy(fontSize = CompanionType.detail, lineHeight = 20.sp),
        labelLarge = labelLarge.readingFromContent().copy(fontSize = CompanionType.content, lineHeight = 22.sp),
        labelMedium = labelMedium.readingFromContent().copy(fontSize = CompanionType.detail, lineHeight = 20.sp),
        labelSmall = labelSmall.readingFromContent(),
    )
}

@Composable
fun CompanionTheme(
    darkTheme: Boolean = appearanceDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        typography = ContentDirectedTypography,
        content = content,
    )
}

val secondaryTint: Color
    @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant

// Keep in step with iOS CompanionSpacing. System font scaling and minimum
// touch targets remain independent of these Fibonacci spacing increments.
internal object CompanionSpacing {
    val tight = 5.dp
    val small = 8.dp
    val row = 13.dp
    val section = 21.dp
    val compactControl = 34.dp
    val primaryControl = 55.dp
}

// Three rounded type steps per golden ratio interval. Android scales sp.
internal object CompanionType {
    val detail = 13.sp
    val content = 15.sp
    val title = 17.sp
    val documentTitle = 20.sp
}
