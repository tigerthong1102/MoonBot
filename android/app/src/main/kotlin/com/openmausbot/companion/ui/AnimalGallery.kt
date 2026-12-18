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
import org.json.JSONObject
import java.text.Normalizer

private val marks = Regex("\\p{M}+")
private fun clean(value: String) = Normalizer.normalize(value.lowercase().trim(), Normalizer.Form.NFD)
    .replace(marks, "").replace('đ', 'd')

internal data class AnimalIcon(val id: String, val vi: String, val en: String, val zh: String, val tw: String, val keywords: String) {
    fun label(language: String): String {
        val number = id.substringAfterLast('-').toIntOrNull()
        return (when (language) { "vi" -> vi; "tw" -> tw; "zh" -> zh; else -> en }) + (number?.let { " $it" } ?: "")
    }
}

internal object AnimalCatalog {
    private var loaded: Map<String, AnimalIcon>? = null
    private val images = LruCache<String, ImageBitmap>(24)

    @Synchronized
    fun entries(context: Context): Map<String, AnimalIcon> {
        loaded?.let { return it }
        val rows = context.assets.open("catalog.json").bufferedReader().use {
            JSONObject(it.readText()).getJSONArray("animals")
        }
        return List(rows.length()) { i ->
            val item = rows.getJSONObject(i)
            val keywords = listOf("vi", "en", "zh", "tw", "key", "aliases").joinToString(" ") { item.getString(it) }
            AnimalIcon(item.getString("id"), item.getString("vi"), item.getString("en"),
                item.getString("zh"), item.getString("tw"), clean(keywords))
        }.associateBy { it.id }.also { loaded = it }
    }

    fun contains(context: Context, id: String) = entries(context).containsKey(id)

    fun decode(context: Context, id: String): ImageBitmap? {
        if (!contains(context, id)) return null
        return images.get(id) ?: context.assets.open("$id.png").use {
            BitmapFactory.decodeStream(it)?.asImageBitmap()?.also { bitmap -> images.put(id, bitmap) }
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
        else Image(image, description, modifier)
    }
}

@Composable
internal fun AnimalSelector(selected: String?, enabled: Boolean, onSelect: (String) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    val config = LocalConfiguration.current
    val locale = config.locales[0]
    val language = if (locale.language == "zh" && (locale.script == "Hant" || locale.country in listOf("TW", "HK", "MO"))) "tw" else locale.language
    fun label(vi: String, en: String, zh: String, tw: String) = when (language) {
        "vi" -> vi
        "zh" -> zh
        "tw" -> tw
        else -> en
    }
    val title = label("Kho linh vật", "Animal gallery", "吉祥物", "吉祥物")
    TextButton(onClick = { open = true }, enabled = enabled) { Text(title) }
    if (!open) return
    var search by rememberSaveable { mutableStateOf("") }
    val context = LocalContext.current
    val visible = remember(context, search) {
        val all = AnimalCatalog.entries(context).values.toList()
        val term = clean(search)
        if (term.isEmpty()) all else all.filter { clean(it.vi) == term || clean(it.en) == term || it.zh == term || it.tw == term }
            .ifEmpty { all.filter { " $term " in " ${it.keywords} " } }
            .ifEmpty { all.filter { term in it.keywords } }
    }
    fun choose(item: AnimalIcon) {
        open = false
        onSelect(item.id)
    }
    Dialog(onDismissRequest = { open = false }) {
        Surface(shape = MaterialTheme.shapes.extraLarge) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(title, style = MaterialTheme.typography.titleLarge)
                OutlinedTextField(value = search, onValueChange = { search = it }, singleLine = true,
                    modifier = Modifier.fillMaxWidth(), label = { Text(label("Tìm con vật", "Find an animal", "搜索动物", "搜尋動物")) })
                if (visible.isEmpty()) Text(label("Không tìm thấy", "No matches", "未找到动物", "找不到動物"))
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
                                AnimalArt(item.id, item.label(language), Modifier.size(52.dp))
                            }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton(onClick = { open = false }) { Text(label("Đóng", "Close", "关闭", "關閉")) }
                    TextButton(enabled = enabled && visible.isNotEmpty(), onClick = {
                        choose(visible.filter { it.id != selected }.ifEmpty { visible }.random())
                    }) { Text(label("Chọn ngẫu nhiên", "Surprise me", "随机挑选", "隨機挑選")) }
                }
            }
        }
    }
}
