// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.LinkInteractionListener
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.core.Markdown
import com.openmausbot.companion.core.MarkdownBlock

@Composable
fun MarkdownText(
    source: String,
    modifier: Modifier = Modifier,
    caret: Boolean = false,
    preserveLineBreaks: Boolean = false,
    openLink: ((String) -> Unit)? = null,
) {
    val blocks = Markdown.blocks(source, preserveLineBreaks)
    CompositionLocalProvider(LocalLinkOpener provides openLink) {
        Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(CompanionSpacing.row)) {
            blocks.forEachIndexed { index, block ->
                MarkdownBlockView(block, tail = caret && index == blocks.lastIndex)
            }
        }
    }
}

private val LocalLinkOpener = compositionLocalOf<((String) -> Unit)?> { null }

@Composable
private fun MarkdownBlockView(block: MarkdownBlock, tail: Boolean) {
    val muted = secondaryTint
    when (block) {
        is MarkdownBlock.Paragraph ->
            Text(inline(block.text, tail, muted), fontSize = CompanionType.content)

        is MarkdownBlock.Heading ->
            Text(
                text = inline(block.text, tail, muted),
                fontSize = when {
                    block.level <= 1 -> CompanionType.documentTitle
                    block.level == 2 -> CompanionType.title
                    else -> CompanionType.content
                },
                lineHeight = if (block.level <= 1) 26.sp else 24.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(top = 2.dp),
            )

        is MarkdownBlock.Bullet -> MarkerRow("•", block.indent, block.text, tail, muted)

        is MarkdownBlock.Ordered -> MarkerRow("${block.number}.", block.indent, block.text, tail, muted)

        is MarkdownBlock.Quote ->
            Row(
                modifier = Modifier.height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    Modifier
                        .width(3.dp)
                        .fillMaxHeight()
                        .background(muted.copy(alpha = 0.4f), RoundedCornerShape(1.5.dp)),
                )
                Text(inline(block.text, tail, muted), fontSize = CompanionType.content, color = muted)
            }

        is MarkdownBlock.Code ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(muted.copy(alpha = 0.14f), RoundedCornerShape(10.dp))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                block.language?.takeIf { it.isNotEmpty() }?.let {
                    Text(
                        text = it,
                        fontSize = CompanionType.detail,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.Medium,
                        color = muted,
                    )
                }
                // Horizontal scroll rather than wrapping: wrapped code is harder
                // to read than code you have to push sideways, and indentation is
                // most of what a snippet is saying.
                // Selection is the caller's to grant: a settled bubble wraps this
                // whole block in a SelectionContainer, and the live one must not.
                Text(
                    text = buildAnnotatedString {
                        append(block.text)
                        appendCaret(tail, muted)
                    },
                    fontSize = CompanionType.detail,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                )
            }

        MarkdownBlock.Rule -> HorizontalDivider(Modifier.padding(vertical = 2.dp))
    }
}

@Composable
private fun MarkerRow(symbol: String, indent: Int, text: String, tail: Boolean, muted: Color) {
    Row(
        modifier = Modifier.padding(start = (indent * 14).dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = symbol,
            fontSize = CompanionType.content,
            color = muted,
            modifier = Modifier.widthIn(min = 16.dp),
        )
        Text(inline(text, tail, muted), fontSize = CompanionType.content)
    }
}

@Composable
private fun inline(text: String, tail: Boolean, muted: Color): AnnotatedString {
    val linkColor = MaterialTheme.colorScheme.primary
    val opener = LocalLinkOpener.current
    return buildAnnotatedString {
        for (span in InlineMarkdown.parse(text)) {
            val style = SpanStyle(
                fontWeight = if (InlineStyle.BOLD in span.styles) FontWeight.Bold else null,
                fontStyle = if (InlineStyle.ITALIC in span.styles) FontStyle.Italic else null,
                fontFamily = if (InlineStyle.CODE in span.styles) FontFamily.Monospace else null,
                textDecoration = if (InlineStyle.STRIKE in span.styles) TextDecoration.LineThrough else null,
            )
            val url = span.link?.takeIf { it.isNotBlank() }
            if (url == null) {
                withStyle(style) { append(span.text) }
            } else {
                withLink(
                    LinkAnnotation.Url(
                        url,
                        TextLinkStyles(
                            style = style.copy(
                                color = linkColor,
                                textDecoration = TextDecoration.Underline,
                            ),
                        ),
                        linkInteractionListener = opener?.let { open -> LinkInteractionListener { open(url) } },
                    ),
                ) { append(span.text) }
            }
        }
        appendCaret(tail, muted)
    }
}

private fun androidx.compose.ui.text.AnnotatedString.Builder.appendCaret(tail: Boolean, muted: Color) {
    if (!tail) return
    withStyle(SpanStyle(color = muted)) { append(" ▍") }
}
