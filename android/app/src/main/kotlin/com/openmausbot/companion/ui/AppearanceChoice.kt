package com.openmausbot.companion.ui

internal enum class AppearanceChoice(val stored: String) {
    SYSTEM("system"), LIGHT("light"), DARK("dark");

    fun dark(systemDark: Boolean): Boolean = when (this) {
        SYSTEM -> systemDark
        LIGHT -> false
        DARK -> true
    }

    companion object {
        fun resolved(raw: String?): AppearanceChoice = entries.firstOrNull { it.stored == raw } ?: SYSTEM
        fun inboxSkin(dark: Boolean): String = if (dark) "midnight" else "daylight"
    }
}
