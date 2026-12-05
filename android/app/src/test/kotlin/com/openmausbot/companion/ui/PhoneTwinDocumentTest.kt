package com.openmausbot.companion.ui

import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.test.assertEquals
import kotlin.test.assertFails
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PhoneTwinDocumentTest {
    private val body = """
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:r><w:t>Hỏi: </w:t><w:t>A &amp; B?</w:t></w:r></w:p>
        <w:p><w:r><w:t>Đáp: Thứ hai</w:t></w:r></w:p></w:body></w:document>
    """.trimIndent()

    private fun docx(xml: String, relationships: String = "<Relationships/>"): ByteArray {
        val output = ByteArrayOutputStream()
        ZipOutputStream(output).use { zip ->
            for ((name, value) in mapOf("[Content_Types].xml" to "<Types/>", "word/document.xml" to xml, "_rels/.rels" to relationships)) {
                zip.putNextEntry(ZipEntry(name))
                zip.write(value.toByteArray())
                zip.closeEntry()
            }
        }
        return output.toByteArray()
    }

    @Test fun importsParagraphsAndRejectsExternalReferencesAndExpansion() {
        assertEquals("Hỏi: A & B?\nĐáp: Thứ hai", PhoneTwinDocument.read(docx(body), "docx"))
        val external = """<Relationships><Relationship TargetMode="External" Target="https://example.invalid"/></Relationships>"""
        assertFails { PhoneTwinDocument.read(docx(body, external), "docx") }
        assertFails { PhoneTwinDocument.read(docx("<!DOCTYPE document>" + body), "docx") }
        assertFails { PhoneTwinDocument.read(docx(body + " ".repeat(1_048_576)), "docx") }
        assertFails { PhoneTwinDocument.read("%PDF-1.7".toByteArray(), "pdf") }
    }
}
