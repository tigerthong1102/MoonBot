package com.openmausbot.companion.ui

import android.content.Context
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.core.app.LocaleManagerCompat
import com.openmausbot.companion.R
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal data class House(val region: String, val id: String, val name: String, val vector: JSONObject)

internal class HomeCatalog(source: String) {
    val regions: Map<String, List<House>>
    private val featured: JSONObject?
    fun orderedRegions(locale: Locale): List<Pair<String, String>> {
        val codes = featured?.optJSONArray(locale.language)
        val first = List(codes?.length() ?: 0) { codes?.optString(it).orEmpty() }
        return regions.keys.filter { it != "001" }.map {
            it to Locale.Builder().setRegion(it).build().getDisplayCountry(locale)
        }.sortedWith(compareBy({ first.indexOf(it.first).takeIf { i -> i >= 0 } ?: Int.MAX_VALUE }, { it.second }))
    }
    init {
        val root = JSONObject(source)
        require(root.getInt("version") == 2 && root.getInt("viewBox") == 32 && root.getString("defaultRegion") == "001")
        featured = root.optJSONObject("featuredByLanguage")
        val designs = root.getJSONArray("designs")
        val houses = List(designs.length()) {
            val design = designs.getJSONObject(it)
            val region = design.getString("region")
            House(region, region + ":" + design.getString("variant"), design.getString("name"), design)
        }
        regions = houses.groupBy { it.region }
        require(regions.size == 70 && regions["001"]?.size == 1 && houses.map { it.id }.toSet().size == 208)
        require(regions.all { (code, options) -> code == "001" || options.size == 3 })
    }

    fun select(region: String, style: String, seed: String): House {
        val choices = regions[region.uppercase(Locale.ROOT)] ?: regions.getValue("001")
        choices.firstOrNull { it.id == style }?.let { return it }
        val hash = (seed + ":" + choices.first().region).encodeToByteArray()
            .fold(14695981039346656037uL) { n, b -> (n xor b.toUByte().toULong()) * 1099511628211uL }
        return choices[(hash % choices.size.toULong()).toInt()]
    }
}

internal class HomePreferences(
    private val context: Context,
    private val readRegion: (Context) -> String = { LocaleManagerCompat.getSystemLocales(it)[0]?.country.orEmpty() },
) {
    companion object { const val NAME = "homeIcon" }

    private val prefs = context.getSharedPreferences(NAME, Context.MODE_PRIVATE)
    val seed = prefs.getString("seed", null) ?: UUID.randomUUID().toString().also {
        prefs.edit().putString("seed", it).apply()
    }
    var region by mutableStateOf(prefs.getString("region", "").orEmpty())
        private set
    var style by mutableStateOf(prefs.getString("style", "").orEmpty())
        private set
    var catalog by mutableStateOf<HomeCatalog?>(null)
        private set

    suspend fun prepare() {
        catalog = withContext(Dispatchers.IO) {
            context.assets.open("RegionalHomeCatalog.json").bufferedReader().use { HomeCatalog(it.readText()) }
        }
    }

    fun choose(code: String, variant: String = "") {
        region = code
        style = variant
        prefs.edit().putString("region", code).putString("style", variant).apply()
    }

    // Android app languages can omit the region or differ from the device region.
    @Composable fun deviceRegion(): String = remember(LocalConfiguration.current) { readRegion(context) }

    @Composable fun selected(): House? {
        val device = deviceRegion()
        val synced = LocalAccountIcons.current?.home
        val code = synced?.substringBefore(":") ?: region
        return catalog?.select(code.ifBlank { device }, synced ?: style, seed)
    }
}

private fun roundStroke(width: Float) = Stroke(width, cap = StrokeCap.Round, join = StrokeJoin.Round)

@Composable
internal fun HouseIcon(house: House) {
    val dark = appearanceDarkTheme()
    val (stroke, paths) = remember(house, dark) {
        val palette = house.vector.getJSONObject("colors").getJSONObject(if (dark) "dark" else "light")
        fun color(role: String) = Color(0xff000000.toInt() or palette.getString(role).toInt(16))
        val layers = house.vector.getJSONArray("paths")
        color("stroke") to List(layers.length()) {
            val layer = layers.getJSONObject(it)
            val role = layer.getString("role")
            val path = PathParser().parsePathString(layer.getString("path")).toPath()
            when (role) {
                "line" -> Triple(path, null, roundStroke(1.2f))
                "trim" -> Triple(path, color("wall"), roundStroke(1.3f))
                else -> Triple(path, color(role), roundStroke(1.65f))
            }
        }
    }
    Canvas(Modifier.size(28.dp)) {
        scale(size.minDimension / 32f, pivot = androidx.compose.ui.geometry.Offset.Zero) {
            paths.forEach { (path, fill, outline) ->
                if (fill != null) drawPath(path, fill)
                drawPath(path, stroke, style = outline)
            }
        }
    }
}

@Composable
internal fun ConnectMark() {
    val path = remember {
        PathParser().parsePathString("M 13 22 L 10 25 Q 6 29 3 25 Q 0 22 4 18 L 10 12 Q 14 8 18 12 M 19 10 L 22 7 Q 26 3 29 7 Q 32 10 28 14 L 22 20 Q 18 24 14 20 M 11 21 L 21 11").toPath()
    }
    val tint = LocalContentColor.current
    Canvas(Modifier.size(28.dp)) {
        scale(size.minDimension / 32f, pivot = androidx.compose.ui.geometry.Offset.Zero) {
            drawPath(path, tint, style = roundStroke(2.6f))
        }
    }
}

@Composable
private fun HouseOption(label: String, house: House, selected: Boolean, onClick: () -> Unit) {
    val enabled = LocalAccountIcons.current?.saving != true
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        HouseIcon(house)
        Text(label, Modifier.weight(1f))
        RadioButton(selected, onClick = null, enabled = enabled)
    }
}

@Composable
internal fun HomeIconSettings(prefs: HomePreferences) {
    val catalog = prefs.catalog ?: return
    val icons = LocalAccountIcons.current
    val region = icons?.home?.substringBefore(":") ?: prefs.region
    val style = icons?.home ?: prefs.style
    fun choose(code: String, variant: String = "") {
        if (icons == null) prefs.choose(code, variant)
        else icons.choose("home", when {
            variant.isNotEmpty() -> variant
            code.isEmpty() -> ""
            else -> catalog.select(code, "", prefs.seed).id
        })
    }
    val selected = prefs.selected() ?: return
    val locale = LocalConfiguration.current.locales[0]
    val description = if (selected.region == "001") {
        stringResource(R.string.hub_home_neutral)
    } else {
        val name = Locale.Builder().setRegion(selected.region).build().getDisplayCountry(locale)
        name + " · " + selected.name
    }
    var open by remember(icons) { mutableStateOf(false) }
    TextButton(enabled = icons == null || icons.snapshot != null, onClick = { open = true }, modifier = Modifier.semantics { stateDescription = description }) {
        HouseIcon(selected)
        Spacer(Modifier.width(8.dp))
        Text(stringResource(R.string.hub_home_icon))
    }
    if (!open) return
    val device = prefs.deviceRegion()
    val options = remember(catalog, locale) { catalog.orderedRegions(locale) }
    var query by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = { open = false },
        title = { Text(stringResource(R.string.hub_home_icon)) },
        confirmButton = { TextButton(onClick = { open = false }) { Text(stringResource(android.R.string.ok)) } },
        text = {
            LazyColumn(Modifier.selectableGroup()) {
                item {
                    if (icons == null) Text(stringResource(R.string.hub_home_local))
                    if (selected.region != "001") {
                        Text(stringResource(R.string.hub_home_style), style = MaterialTheme.typography.titleSmall)
                        val automatic = catalog.select(selected.region, "", prefs.seed)
                        val suggestsPreset = icons != null && region.isNotEmpty()
                        if (suggestsPreset) {
                            TextButton(onClick = { choose(region, automatic.id) }, enabled = icons?.saving != true) {
                                HouseIcon(automatic)
                                Spacer(Modifier.width(8.dp))
                                Text(stringResource(R.string.hub_home_auto_style) + " · " + automatic.name)
                            }
                        }
                        Column(Modifier.selectableGroup()) {
                            if (!suggestsPreset) {
                                HouseOption(stringResource(R.string.hub_home_auto_style),
                                    automatic, style != selected.id) { choose(region) }
                            }
                            catalog.regions.getValue(selected.region).forEach { house ->
                                HouseOption(house.name, house, (suggestsPreset && selected.id == house.id) || style == house.id) {
                                    choose(region, house.id)
                                }
                            }
                        }
                    }
                    OutlinedTextField(query, { query = it }, singleLine = true,
                        label = { Text(stringResource(R.string.hub_home_region)) })
                    HouseOption(stringResource(R.string.share_automatic), catalog.select(device, "", prefs.seed),
                        region.isEmpty()) { choose("") }
                    HouseOption(stringResource(R.string.hub_home_neutral), catalog.select("001", "", prefs.seed),
                        region == "001") { choose("001") }
                }
                items(options.filter { (code, name) ->
                    code.contains(query.trim(), true) || name.contains(query.trim(), true) ||
                        (code == "GB" && query.trim().equals("UK", true)) ||
                        catalog.regions.getValue(code).any { it.name.contains(query.trim(), true) }
                }, key = { it.first }) { (code, name) ->
                    HouseOption(name, if (code == selected.region) selected else catalog.select(code, "", prefs.seed), region == code) {
                        if (region != code) choose(code)
                        query = ""
                    }
                }
            }
        })
}
