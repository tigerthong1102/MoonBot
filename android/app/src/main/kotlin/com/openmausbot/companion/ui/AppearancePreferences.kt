package com.openmausbot.companion.ui

import android.content.Context
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext

internal class AppearancePreferences(context: Context) {
    val home = HomePreferences(context)
    private val prefs = context.getSharedPreferences("appearance", Context.MODE_PRIVATE)
    var choice by mutableStateOf(AppearanceChoice.resolved(prefs.getString("choice", null)))
        private set

    fun select(value: AppearanceChoice) {
        if (choice == value) return
        choice = value
        prefs.edit().putString("choice", value.stored).apply()
    }
}

internal val LocalAppearance = staticCompositionLocalOf<AppearancePreferences?> { null }

@Composable
internal fun appearanceDarkTheme(): Boolean {
    val systemDark = isSystemInDarkTheme()
    return (LocalAppearance.current?.choice ?: AppearanceChoice.SYSTEM).dark(systemDark)
}

@Composable
internal fun AppearanceProvider(content: @Composable () -> Unit) {
    val context = LocalContext.current.applicationContext
    val prefs = remember(context) { AppearancePreferences(context) }
    androidx.compose.runtime.LaunchedEffect(prefs) { prefs.home.prepare() }
    CompositionLocalProvider(LocalAppearance provides prefs, content = content)
}
