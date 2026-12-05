package com.openmausbot.companion.ui

import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.Os
import android.util.Xml
import androidx.annotation.RequiresApi
import org.xmlpull.v1.XmlPullParser
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.zip.ZipInputStream

internal object PhoneTwinDocument {
    const val maxFile = 4 * 1024 * 1024
    private const val maxText = 65536
    private const val word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

    fun read(bytes: ByteArray, extension: String): String {
        require(bytes.size <= maxFile)
        val text = when (extension) {
            "txt", "md", "markdown" -> decode(bytes)
            "docx" -> wordText(bytes)
            "pdf" -> {
                require(Build.VERSION.SDK_INT >= 35)
                pdfText(bytes)
            }
            else -> error("Unsupported document")
        }
        require(text.isNotBlank() && text.toByteArray().size <= maxText)
        return text
    }

    private fun decode(bytes: ByteArray) = Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()

    // Never unpack filenames or follow relationships. Count actual inflated bytes, including ignored entries.
    private fun wordText(bytes: ByteArray): String {
        val paths = mutableSetOf<String>()
        var total = 0
        var body: String? = null
        val buffer = ByteArray(8192)
        ZipInputStream(bytes.inputStream()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                val path = entry.name
                require(paths.add(path) && paths.size <= 256)
                val needed = path == "word/document.xml" || path.endsWith(".rels", true)
                val data = ByteArrayOutputStream()
                while (true) {
                    val count = zip.read(buffer)
                    if (count < 0) break
                    total += count
                    require(total <= 8 * 1024 * 1024)
                    if (needed) {
                        require(data.size() + count <= 1024 * 1024)
                        data.write(buffer, 0, count)
                    }
                }
                if (needed) {
                    val text = parseXml(decode(data.toByteArray()))
                    if (path == "word/document.xml") body = text
                }
            }
        }
        require("[Content_Types].xml" in paths)
        return requireNotNull(body)
    }

    private fun parseXml(xml: String): String {
        require(!xml.contains("<!DOCTYPE", true) && !xml.contains('\u0000'))
        val parser = Xml.newPullParser()
        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true)
        parser.setInput(xml.reader())
        val output = StringBuilder()
        var bodyDepth = 0
        var textDepth = 0
        while (parser.nextToken() != XmlPullParser.END_DOCUMENT) {
            require(parser.depth <= 64 && parser.eventType != XmlPullParser.DOCDECL)
            when (parser.eventType) {
                XmlPullParser.START_TAG -> {
                    require(!parser.getAttributeValue(null, "TargetMode").equals("External", true))
                    if (parser.namespace == word && parser.name == "body") bodyDepth = parser.depth
                    if (bodyDepth != 0 && parser.namespace == word) when (parser.name) {
                        "t" -> textDepth = parser.depth
                        "tab" -> output.append(' ')
                        "br", "cr" -> output.append('\n')
                    }
                }
                XmlPullParser.TEXT, XmlPullParser.CDSECT, XmlPullParser.ENTITY_REF ->
                    if (textDepth != 0) output.append(requireNotNull(parser.text))
                XmlPullParser.END_TAG -> {
                    if (parser.depth == textDepth) textDepth = 0
                    if (parser.depth == bodyDepth) bodyDepth = 0
                    if (bodyDepth != 0 && parser.namespace == word && parser.name == "p") output.append('\n')
                }
            }
            require(output.length <= maxText)
        }
        return output.toString().trimEnd()
    }

    @RequiresApi(35)
    private fun pdfText(bytes: ByteArray): String {
        // A seekable anonymous descriptor keeps rejected documents out of disk caches.
        val descriptor = Os.memfd_create("twin-document", 0)
        try {
            ParcelFileDescriptor.AutoCloseOutputStream(ParcelFileDescriptor.dup(descriptor)).use { it.write(bytes) }
            Os.lseek(descriptor, 0, android.system.OsConstants.SEEK_SET)
            ParcelFileDescriptor.dup(descriptor).use { input ->
                PdfRenderer(input).use { pdf ->
                    require(pdf.pageCount in 1..32)
                    val result = StringBuilder()
                    for (index in 0 until pdf.pageCount) {
                        pdf.openPage(index).use { page ->
                            val start = result.length
                            for (part in page.textContents) {
                                result.append(part.text).append('\n')
                                require(result.length <= maxText)
                            }
                            require(result.substring(start).isNotBlank())
                        }
                    }
                    return result.toString().trimEnd()
                }
            }
        } finally {
            Os.close(descriptor)
        }
    }
}
