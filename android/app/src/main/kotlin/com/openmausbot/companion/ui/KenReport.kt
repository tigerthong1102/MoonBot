package com.openmausbot.companion.ui

import android.content.ClipData
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import java.util.Locale
import kotlinx.coroutines.launch

private val prefix = Regex("""^[^:：\n]{1,44}(?:[:：](?!/)| — )""")

private val heading = Regex("""^#{1,4} (?=\S)""")
private val listItem = Regex("""^(?:[-*•]|\d+[.)])\s""")
private val separator = Regex(""":?-{3,}:?""")

internal data class KenParagraph(val label: String = "", val body: String = "", val rows: List<List<String>> = emptyList())

private fun cells(line: String): List<String> {
    if ('|' !in line) return emptyList()
    val row = line.removePrefix("|").removeSuffix("|").split('|')
    if (row.size !in 2..12 || row.any { it.length > 96 }) return emptyList()
    return row.map { it.trim() }
}

internal fun kenParagraphs(source: String): List<KenParagraph> = buildList {
    fun paragraph(raw: String) {
        if (raw.isBlank()) return
        val bullet = raw.startsWith("- ") || raw.startsWith("* ") || raw.startsWith("• ")
        val mark = if (bullet) "• " else ""
        val text = if (bullet) raw.drop(2) else raw
        val end = if (text.startsWith("**")) text.indexOf("**", 2) else -1
        if (heading.containsMatchIn(text)) {
            add(KenParagraph(mark + heading.replaceFirst(text, "")))
        } else if (end > 2) {
            add(KenParagraph(mark + text.substring(2, end), text.substring(end + 2)))
        } else {
            val label = prefix.find(text)?.value?.takeIf { it.any(Char::isLetter) }.orEmpty()
            if (label.isEmpty()) add(KenParagraph(body = mark + text))
            else add(KenParagraph(mark + label, text.drop(label.length)))
        }
    }
    val lines = source.lines().map { it.trim() }
    var index = 0
    while (index < lines.size) {
        val line = lines[index++]
        val header = cells(line)
        if (header.isNotEmpty() && header.none { it.isEmpty() }) {
            val rows = mutableListOf(header)
            while (index + rows.size - 1 < lines.size && rows.size <= 60) {
                val row = cells(lines[index + rows.size - 1])
                if (row.size != header.size) break
                rows.add(row)
            }
            if (rows.size >= 3) {
                index += rows.size - 1
                if (rows[1].all { separator.matches(it) }) rows.removeAt(1)
                add(KenParagraph(rows = rows))
                continue
            }
        }
        if (listItem.containsMatchIn(line)) {
            paragraph(line)
            continue
        }
        val segment = StringBuilder()
        for (c in line) {
            if (segment.length >= 96 && segment.last() in ".?!。！？" && (c.isWhitespace() || segment.last() in "。！？")) {
                paragraph(segment.toString())
                segment.clear()
                if (c.isWhitespace()) continue
            }
            segment.append(c)
        }
        paragraph(segment.toString())
    }
}

@Composable
private fun KenTable(rows: List<List<String>>) {
    val colors = MaterialTheme.colorScheme
    val style = MaterialTheme.typography.bodyMedium
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val widths = remember(rows, style, measurer, density) {
        rows.first().indices.map { j ->
            val dataWidth = (1 until rows.size).maxOf { i ->
                val weight = if (j == 0) FontWeight.SemiBold else FontWeight.Normal
                measurer.measure(rows[i][j], style.copy(fontWeight = weight), softWrap = false).size.width
            }
            val heading = measurer.measure(rows[0][j], style.copy(fontWeight = FontWeight.SemiBold)).size.width
            with(density) { dataWidth.toDp() to heading.toDp() }
        }
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val compact = widths.fold(0.dp) { sum, (body, header) -> sum + maxOf(body, header) + 17.dp } > maxWidth
        val padding = if (compact) 5.dp else 8.dp
        Column(Modifier.horizontalScroll(rememberScrollState())) {
            for (i in rows.indices) {
                val shade = when {
                    i == 0 -> colors.primary.copy(alpha = 0.10f)
                    i % 2 == 0 -> colors.onSurface.copy(alpha = 0.06f)
                    else -> colors.surface
                }
                Row(Modifier.background(shade), verticalAlignment = Alignment.CenterVertically) {
                    for (j in rows[i].indices) {
                        val (body, header) = widths[j]
                        val cap = if (compact) 60.dp * density.fontScale else header
                        val width = maxOf(body, minOf(header, cap)) + padding * 2 + 1.dp
                        Text(rows[i][j], modifier = Modifier.width(width).padding(horizontal = padding, vertical = 8.dp),
                            fontWeight = if (i == 0 || j == 0) FontWeight.SemiBold else FontWeight.Normal,
                            softWrap = i == 0, style = style)
                    }
                }
            }
        }
    }
}

@Composable
internal fun KenReport(team: PlanTeamState, index: Int, role: String, locale: Locale) {
    val newest = index == team.replies.lastIndex
    var expanded by remember(team.task, index, newest) { mutableStateOf(newest) }
    val colors = MaterialTheme.colorScheme
    val color = if (newest) colors.primary else colors.onSurfaceVariant
    HorizontalDivider()
    Row(
        Modifier.fillMaxWidth().clickable { expanded = !expanded }.padding(vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        Text((index + 1).toString().padStart(2, '0'), color = color, style = MaterialTheme.typography.labelMedium,
            modifier = Modifier.background(color.copy(alpha = 0.1f), RoundedCornerShape(8.dp)).padding(8.dp))
        Column(Modifier.weight(1f)) {
            Text(team.departments.getOrNull(index) ?: role.uppercase(locale), fontWeight = FontWeight.Bold,
                style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
            if (team.adaptive) Text(team.usedModels[index], color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
        Text(if (expanded) "−" else "+", color = colors.primary, style = MaterialTheme.typography.titleLarge)
    }
    if (expanded) KenReading(team.replies[index].second)
}

@Composable
internal fun KenReading(text: String) {
    var copied by remember(text) { mutableStateOf(false) }
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            for ((label, body, rows) in remember(text) { kenParagraphs(text) }) {
                if (rows.isNotEmpty()) {
                    KenTable(rows)
                    continue
                }
                Text(buildAnnotatedString {
                    withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(label) }
                    append(body)
                }, style = MaterialTheme.typography.bodyLarge)
            }
        }
    }
    TextButton(onClick = {
        scope.launch {
            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Ken", text)))
            copied = true
        }
    }) { Text(stringResource(if (copied) R.string.ui_copied else R.string.ui_copy_all)) }
}
