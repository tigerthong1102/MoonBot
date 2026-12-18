package com.openmausbot.companion.ui

import android.content.Context
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.ColorFilter
import kotlin.math.cos
import kotlin.math.sin

// CSS hue-rotate matrix for additional looks that share a single source illustration.
private fun hueFilter(degrees: Int): ColorFilter? {
    if (degrees == 0) return null
    val c = cos(Math.toRadians(degrees.toDouble())).toFloat()
    val s = sin(Math.toRadians(degrees.toDouble())).toFloat()
    return ColorFilter.colorMatrix(ColorMatrix(floatArrayOf(
        .213f + .787f*c - .213f*s, .715f - .715f*c - .715f*s, .072f - .072f*c + .928f*s, 0f, 0f,
        .213f - .213f*c + .143f*s, .715f + .285f*c + .140f*s, .072f - .072f*c - .283f*s, 0f, 0f,
        .213f - .213f*c - .787f*s, .715f - .715f*c + .715f*s, .072f + .928f*c + .072f*s, 0f, 0f,
        0f, 0f, 0f, 1f, 0f,
    )))
}

internal object AnimalCatalog {
    private var loaded: AnimalDictionary? = null
    private val images = LruCache<String, ImageBitmap>(24)

    @Synchronized
    fun dictionary(context: Context) = loaded ?: AnimalDictionary(context).also { loaded = it }

    fun contains(context: Context, id: String) = id in dictionary(context).icons

    fun decode(context: Context, id: String): ImageBitmap? {
        val file = dictionary(context).icons[id]?.file ?: return null
        return images.get(file) ?: context.assets.open("$file.png").use {
            BitmapFactory.decodeStream(it)?.asImageBitmap()?.also { bitmap -> images.put(file, bitmap) }
        }
    }
}

@Composable
internal fun AnimalArt(id: String, description: String?, modifier: Modifier) {
    val context = LocalContext.current
    key(id) {
        val bitmap by produceState<ImageBitmap?>(null, id) {
            value = withContext(Dispatchers.IO) { AnimalCatalog.decode(context, id) }
        }
        val image = bitmap
        if (image == null) androidx.compose.foundation.layout.Spacer(modifier)
        else Image(image, description, modifier, colorFilter = remember(id) {
            hueFilter(AnimalCatalog.dictionary(context).icons[id]?.hue ?: 0)
        })
    }
}

@Composable
internal fun AnimalSelector(selected: String?, enabled: Boolean, onSelect: (String) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    val config = LocalConfiguration.current
    val context = LocalContext.current
    val dictionary = remember(context) { AnimalCatalog.dictionary(context) }
    val language = dictionary.language(config.locales[0])
    fun label(key: String) = dictionary.text(language, key)
    val title = label("title")
    val current = selected?.let { dictionary.icons[it] }
    if (current != null) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally)) {
            dictionary.icons.values.filter { it.key == current.key }.forEach { item ->
                val active = current.id == item.id
                AnimalArt(item.id, dictionary.label(item, language), Modifier
                    .background(if (active) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant,
                        MaterialTheme.shapes.medium)
                    .selectable(active, enabled = enabled) { onSelect(item.id) }.padding(6.dp).size(52.dp))
            }
        }
    }
    TextButton(onClick = { open = true }, enabled = enabled) { Text(title) }
    if (!open) return
    var search by rememberSaveable { mutableStateOf("") }
    val visible = remember(dictionary, search, language) { dictionary.matches(search, language) }
    fun choose(item: AnimalIcon) {
        open = false
        onSelect(item.id)
    }
    Dialog(onDismissRequest = { open = false }) {
        Surface(shape = MaterialTheme.shapes.extraLarge) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(title, style = MaterialTheme.typography.titleLarge)
                OutlinedTextField(value = search, onValueChange = { search = it }, singleLine = true,
                    modifier = Modifier.fillMaxWidth(), label = { Text(label("search")) })
                if (visible.isEmpty()) Text(label("empty"))
                key(search) {
                    LazyVerticalGrid(
                        columns = GridCells.Adaptive(64.dp),
                        modifier = Modifier.weight(1f, fill = false).heightIn(max = (config.screenHeightDp * 0.55f).dp),
                    ) {
                        items(visible, key = { it.id }) { item ->
                            val active = selected == item.id
                            Column(
                                modifier = Modifier
                                    .background(if (active) MaterialTheme.colorScheme.primaryContainer else Color.Transparent,
                                        MaterialTheme.shapes.medium)
                                    .selectable(active, enabled = enabled) { choose(item) }.padding(6.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                AnimalArt(item.id, dictionary.label(item, language), Modifier.size(52.dp))
                            }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton(onClick = { open = false }) { Text(label("close")) }
                    TextButton(enabled = enabled && visible.isNotEmpty(), onClick = {
                        choose(visible.filter { it.id != selected }.ifEmpty { visible }.random())
                    }) { Text(label("random")) }
                }
            }
        }
    }
}
