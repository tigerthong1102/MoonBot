package com.openmausbot.companion.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import kotlinx.coroutines.delay
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R

@Composable
internal fun CompactGlyph(label: Int) {
    val description = stringResource(label)
    val drawable = when (label) {
        R.string.ui_copy_all, R.string.ui_copy -> R.drawable.ic_compact_copy
        R.string.ui_open -> R.drawable.ic_compact_open
        else -> null
    }
    if (drawable != null) {
        Icon(painterResource(drawable), contentDescription = description)
        return
    }
    val icon = when (label) {
        R.string.ui_done, R.string.ui_copied -> Icons.Filled.Check
        R.string.ui_close, R.string.ui_ken_status_close -> Icons.Filled.Close
        R.string.ui_edit -> Icons.Filled.Edit
        R.string.ui_settings -> Icons.Filled.Settings
        R.string.ui_share -> Icons.Filled.Share
        else -> Icons.Filled.Info
    }
    Icon(icon, contentDescription = description)
}

@Composable
internal fun CopyGlyph(copied: Boolean, label: Int, reset: () -> Unit) {
    LaunchedEffect(copied) {
        if (copied) {
            delay(1_200)
            reset()
        }
    }
    CompactGlyph(if (copied) R.string.ui_copied else label)
}
