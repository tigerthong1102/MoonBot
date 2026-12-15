package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringArrayResource
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R

private const val customType = 1

internal class BusinessSelection {
    var choice by mutableIntStateOf(-1)
    var custom by mutableStateOf("")

    fun reset() {
        choice = -1
        custom = ""
    }

    @Composable
    fun withBrief(brief: String): String {
        if (choice < 0) return brief
        val label = if (choice == customType) custom.trim() else stringArrayResource(R.array.ken_business_choices)[choice]
        if (brief.isBlank() || label.isBlank() || label.length > 100 || label.any { it.isISOControl() || it == '\u2028' || it == '\u2029' }) return ""
        return stringResource(R.string.ken_business_title) + " · " + label + "\n" + brief
    }
}

@Composable
internal fun BusinessPicker(selection: BusinessSelection, enabled: Boolean) {
    var open by remember { mutableStateOf(false) }
    val labels = stringArrayResource(R.array.ken_business_choices)
    Box {
        TextButton(enabled = enabled, onClick = { open = true }) {
            Text(stringResource(R.string.ken_business_title) + " · " + (labels.getOrNull(selection.choice) ?: "—"))
        }
        DropdownMenu(expanded = open && enabled, onDismissRequest = { open = false }) {
            DropdownMenuItem(text = { Text("—") }, onClick = { selection.reset(); open = false })
            labels.forEachIndexed { index, name ->
                DropdownMenuItem(text = { Text(name) }, onClick = { selection.choice = index; open = false })
            }
        }
    }
    if (selection.choice == customType) {
        OutlinedTextField(
            value = selection.custom,
            onValueChange = { selection.custom = it },
            enabled = enabled,
            singleLine = true,
            label = { Text(stringResource(R.string.ken_business_custom)) },
            supportingText = { Text("${selection.custom.length}/100") },
            isError = selection.custom.length > 100,
        )
    }
}
