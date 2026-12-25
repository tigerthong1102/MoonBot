package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Spacer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R

@Composable
internal fun SearchableModelPicker(
    choices: List<ModelChoice>,
    available: Set<String>,
    selected: String,
    enabled: Boolean,
    details: (String) -> ModelDisplayGuide? = { null },
    onSelect: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val label = stringResource(R.string.ui_model)
    OutlinedButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
        Text("$label · ${choices.firstOrNull { it.id == selected }?.label ?: selected}")
    }
    if (!open || !enabled) return
    var query by remember { mutableStateOf("") }
    val matches = ModelRules.filterModels(choices, query)
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text(label) },
        text = {
            Column {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text(stringResource(R.string.ui_search)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text("${matches.size} / ${choices.size}", style = MaterialTheme.typography.labelSmall)
                LazyColumn(Modifier.heightIn(max = 360.dp)) {
                    items(matches, key = { it.id }) { choice ->
                        val current = choice.id == selected
                        DropdownMenuItem(
                            modifier = Modifier.semantics { this.selected = current },
                            text = {
                                val guide=if(choice.id in available) details(choice.id) else null
                                Row(verticalAlignment=Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(choice.label)
                                        guide?.strength?.let { Text(it,style=MaterialTheme.typography.bodySmall) }
                                        if(choice.label!=choice.id) Text(choice.id,style=MaterialTheme.typography.bodySmall)
                                    }
                                    if(guide!=null) {
                                        Spacer(Modifier.width(8.dp))
                                        Column(Modifier.weight(0.85f),horizontalAlignment=Alignment.End) {
                                            for(line in guide.rates) Text(line,textAlign=TextAlign.End,
                                                style=MaterialTheme.typography.bodySmall.copy(fontFeatureSettings="tnum"))
                                        }
                                    }
                                    Box(Modifier.width(24.dp),contentAlignment=Alignment.CenterEnd) {
                                        if(current) Icon(Icons.Filled.Check,contentDescription=null,tint=MaterialTheme.colorScheme.primary)
                                    }
                                }
                            },
                            enabled = choice.id in available,
                            onClick = { open = false; onSelect(choice.id) },
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { open = false }) { Text(stringResource(R.string.ui_close)) }
        },
    )
}
