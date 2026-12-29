package com.openmausbot.companion.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.util.AtomicFile
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.exifinterface.media.ExifInterface
import com.openmausbot.companion.R
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val colors = mapOf(
    "blue" to (Color(0xff479ee8) to R.string.reading_blue),
    "green" to (Color(0xff47b58a) to R.string.reading_green),
    "purple" to (Color(0xff996bd9) to R.string.reading_purple),
    "pink" to (Color(0xffed869e) to R.string.reading_pink),
)
private val sizes = listOf("system", "large", "xl", "xxl")
private val widths = listOf("standard", "wide", "full")
private fun photo(context: Context) = File(context.noBackupFilesDir, "chat-paper.jpg")

internal class ReadingPreferences(context: Context) {
    private val prefs = context.getSharedPreferences("reading", Context.MODE_PRIVATE)
    var size by mutableStateOf(prefs.getInt("size", 0).coerceIn(0, sizes.lastIndex))
        private set
    var width by mutableStateOf(prefs.getInt("width", 0).coerceIn(0, widths.lastIndex))
        private set
    var paper by mutableStateOf(prefs.getString("paper", "").orEmpty())
        private set
    var revision by mutableStateOf(0)
        private set
    val factor get() = listOf(1f, 1.15f, 1.3f, 1.5f)[size]
    val maximum get() = listOf(840.dp, 1080.dp, Dp.Infinity)[width]
    val inset get() = listOf(16.dp, 10.dp, 6.dp)[width]

    fun save(size: Int = this.size, width: Int = this.width, paper: String = this.paper) {
        this.size = size
        this.width = width
        this.paper = paper
        prefs.edit().putInt("size", size).putInt("width", width).putString("paper", paper).apply()
        revision++
    }

    fun inbox(origin: Uri) = origin.buildUpon()
        .appendQueryParameter("readingSize", if (size == 0) "" else sizes[size])
        .appendQueryParameter("readingWidth", widths[width])
        .appendQueryParameter("readingPaper", if (paper.isEmpty()) "" else "on")
        .build()
}

internal val LocalReading = staticCompositionLocalOf<ReadingPreferences?> { null }

@Composable
internal fun ReadingProvider(content: @Composable () -> Unit) {
    val context = LocalContext.current.applicationContext
    val prefs = remember(context) { ReadingPreferences(context) }
    val system = LocalDensity.current
    val density = remember(system, prefs.factor) { Density(system.density, system.fontScale * prefs.factor) }
    CompositionLocalProvider(LocalReading provides prefs, LocalDensity provides density, content = content)
}

@Composable
internal fun ReadingPaper(alpha: Float) {
    val prefs = LocalReading.current ?: return
    val context = LocalContext.current
    val tint = colors[prefs.paper]?.first
    if (tint != null) {
        Box(Modifier.fillMaxSize().background(tint.copy(alpha = alpha)))
    } else if (prefs.paper == "photo") {
        val bitmap by produceState<Bitmap?>(null, prefs.revision) {
            value = withContext(Dispatchers.IO) { BitmapFactory.decodeFile(photo(context).path) }
        }
        bitmap?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop, alpha = alpha) }
    }
}

private const val maxWallpaperEdge = 1600

internal fun wallpaperSampleSize(width: Int, height: Int): Int {
    require(width > 0 && height > 0)
    val longest = maxOf(width, height)
    var sample = 1
    while (longest > maxWallpaperEdge.toLong() * sample) sample *= 2
    return sample
}

internal fun saveWallpaperPhoto(context: Context, uri: Uri) {
    val resolver = context.contentResolver
    val image = if (Build.VERSION.SDK_INT >= 28) {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val scale = minOf(1f, maxWallpaperEdge.toFloat() / maxOf(info.size.width, info.size.height))
            decoder.setTargetSize(maxOf(1, (info.size.width * scale).toInt()), maxOf(1, (info.size.height * scale).toInt()))
        }
    } else {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        options.inSampleSize = wallpaperSampleSize(options.outWidth, options.outHeight)
        options.inJustDecodeBounds = false
        val orientation = try {
            resolver.openInputStream(uri)?.use {
                ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
            }
        } catch (_: java.io.IOException) {
            null
        }
        val decoded = requireNotNull(resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) })
        orientLegacyBitmap(decoded, orientation ?: ExifInterface.ORIENTATION_NORMAL)
    }
    val file = AtomicFile(photo(context))
    val output = file.startWrite()
    try {
        check(image.compress(Bitmap.CompressFormat.JPEG, 85, output))
        file.finishWrite(output)
    } catch (error: Exception) {
        file.failWrite(output)
        throw error
    } finally {
        image.recycle()
    }
}

@Composable
private fun ReadingChoice(title: String, options: List<String>, value: Int, select: (Int) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        SettingsButton("$title · ${options[value]}") { expanded = true }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            options.forEachIndexed { index, name ->
                DropdownMenuItem(text = { Text(name) }, onClick = { expanded = false; select(index) })
            }
        }
    }
}

@Composable
internal fun ReadingSettings() {
    val prefs = LocalReading.current ?: return
    val context = LocalContext.current
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            saving = true
            failed = false
            try {
                withContext(Dispatchers.IO) { saveWallpaperPhoto(context, uri) }
                prefs.save(paper = "photo")
            } catch (_: java.io.IOException) {
                failed = true
            } catch (_: RuntimeException) {
                failed = true
            } finally { saving = false }
        }
    }
    LocalAppearance.current?.let { appearance ->
        ReadingChoice(stringResource(R.string.appearance_title), listOf(
            stringResource(R.string.appearance_system), stringResource(R.string.appearance_light),
            stringResource(R.string.appearance_dark)), appearance.choice.ordinal) {
            appearance.select(AppearanceChoice.entries[it])
        }
        HomeIconSettings(appearance.home)
        LocalAccountIcons.current?.let { AccountIconSettings(it) }
    }
    ReadingChoice(stringResource(R.string.reading_text), listOf(stringResource(R.string.reading_default),
        stringResource(R.string.reading_large), "XL", "XXL"), prefs.size) { prefs.save(size = it) }
    ReadingChoice(stringResource(R.string.reading_width), listOf(stringResource(R.string.reading_standard),
        stringResource(R.string.reading_wide), stringResource(R.string.reading_full)), prefs.width) { prefs.save(width = it) }
    Text(stringResource(R.string.reading_canvas))
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        colors.forEach { (key, entry) ->
            val label = stringResource(entry.second)
            val selected = key == prefs.paper
            Box(Modifier.size(48.dp).semantics { contentDescription = label }
                .selectable(selected, enabled = !saving, role = Role.RadioButton) {
                    photo(context).delete()
                    prefs.save(paper = key)
                    failed = false
                }.padding(7.dp).background(entry.first, CircleShape), contentAlignment = Alignment.Center) {
                if (selected) Box(Modifier.size(14.dp).background(Color.Black, CircleShape))
            }
        }
    }
    SettingsButton(stringResource(R.string.reading_photo), enabled = !saving) { picker.launch("image/*") }
    if (failed) Text(stringResource(R.string.reading_error), color = MaterialTheme.colorScheme.error)
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))) {
        Box(Modifier.matchParentSize()) { ReadingPaper(0.45f) }
        Text(stringResource(R.string.reading_preview), modifier = Modifier.padding(horizontal = prefs.inset, vertical = 16.dp)
            .padding(end = prefs.inset * 2).background(MaterialTheme.colorScheme.surface, RoundedCornerShape(14.dp)).padding(12.dp))
    }
    SettingsButton(stringResource(R.string.reading_reset), enabled = !saving && (prefs.size != 0 || prefs.width != 0 || prefs.paper.isNotEmpty())) {
        photo(context).delete()
        prefs.save(0, 0, "")
        failed = false
    }
}
