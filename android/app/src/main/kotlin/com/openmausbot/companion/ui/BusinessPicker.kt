package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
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
    var area by mutableStateOf("")
    val validArea: Boolean
        get() = area.isNotBlank() && area.trim().length <= 90 &&
            area.none { it.isISOControl() || it.category == CharCategory.FORMAT || it in "|｜◇\u2028\u2029" }
    var competitors by mutableStateOf("")
    var suggest by mutableStateOf(false)

    fun reset() {
        choice = -1
        area = ""
        competitors = ""
        suggest = false
        custom = ""
    }

    @Composable
    fun withBrief(brief: String): String {
        if (brief.isBlank()) return ""
        val parts = mutableListOf<String>()
        if (choice >= 0) {
            val label = if (choice == customType) custom.trim() else stringArrayResource(R.array.ken_business_choices)[choice]
            if (label.isBlank() || label.length > 100 || label.any { it.isISOControl() || it == '\u2028' || it == '\u2029' }) return ""
            parts.add(stringResource(R.string.ken_business_title) + " · " + label)
        }
        if (competitors.isNotEmpty()) {
            val names = competitors.trim()
            if (names.isBlank() || names.length > 180 || names.any { it.isISOControl() || it == '\u2028' || it == '\u2029' }) return ""
            parts.add(stringResource(R.string.ken_market_title) + " · " + names)
        }
        parts.add(brief)
        if (suggest || area.isNotEmpty()) {
            if (!validArea) return ""
            if (suggest) parts.add(stringResource(R.string.ken_market_prompt).replace("◇", area.trim()))
            else parts.add(stringResource(R.string.ken_market_area) + " · " + area.trim())
        }
        return parts.joinToString("\n")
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
    OutlinedTextField(
        value = selection.area,
        onValueChange = { selection.area = it },
        enabled = enabled,
        singleLine = true,
        label = { Text(stringResource(R.string.ken_market_area)) },
        supportingText = { Text("${selection.area.length}/90") },
        isError = (selection.suggest || selection.area.isNotEmpty()) && !selection.validArea,
    )
    OutlinedTextField(
        value = selection.competitors,
        onValueChange = { selection.competitors = it },
        enabled = enabled,
        singleLine = true,
        label = { Text(stringResource(R.string.ken_market_title)) },
        supportingText = { Text("${selection.competitors.length}/180") },
        isError = selection.competitors.length > 180,
    )
    FilterChip(
        selected = selection.suggest, enabled = enabled, onClick = { selection.suggest = !selection.suggest },
        label = { Text(stringResource(R.string.ken_market_ask)) },
    )
    if (selection.suggest) Text(stringResource(R.string.ken_market_prompt).replace("◇", selection.area.trim().ifEmpty { "…" }))
}
