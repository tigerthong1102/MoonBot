package com.openmausbot.companion.ui

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource

data class ShareText(@StringRes val id: Int, val arguments: List<Any> = emptyList()) {
    @Composable
    fun localized(): String {
        if (arguments.isEmpty()) return stringResource(id)
        val values = arguments.map { if (it is String) "\u2068$it\u2069" else it }
        return stringResource(id, *values.toTypedArray())
    }
}
