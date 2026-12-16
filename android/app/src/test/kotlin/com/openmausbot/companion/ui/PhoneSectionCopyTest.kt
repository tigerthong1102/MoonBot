// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PhoneSectionCopyTest {

    private val retiredSectionNames = listOf(
        "Settings → Companion",
        "Settings → Phone",
        "Companion panel",
        "shown by Companion",
        "companion settings",
        "Companion settings",
    )

    @Test
    fun `pairing names the current account action and accepted addresses`() {
        val screen = sourceFile("ui/PairingScreen.kt").readText()
        val resources = mapOf(
            "ui_1_open_startupbot_settings_phone" to ("account menu" to "menu tài khoản"),
            "ui_2_choose_set_up_a_phone" to ("Connect your phone" to "Kết nối điện thoại"),
            "pairing_no_address" to ("QR code" to "mã QR"),
            "pairing_tailscale_help" to (".ts.net" to ".ts.net"),
            "pairing_manual_help" to ("macbook.tail1234.ts.net:8810" to "macbook.tail1234.ts.net:8810"),
        )
        for ((id, expected) in resources) {
            assertTrue(screen.contains("R.string.$id"))
            assertTrue(message("values", id).contains(expected.first))
            assertTrue(message("values-vi", id).contains(expected.second))
        }
    }

    @Test
    fun `every discovery failure offers the QR address if available`() {
        val source = sourceFile("discovery/NsdDiscovery.kt").readText()
        val hints = mapOf("pairing_discovery_unavailable" to 3, "pairing_discovery_interrupted" to 1)
        for ((id, uses) in hints) {
            assertEquals(uses, countOf(source, "R.string.$id"))
            assertTrue(message("values", id).contains("If an address appears next to the QR code on your computer, enter it here."))
            assertTrue(message("values-vi", id).contains("mã QR"))
        }
    }

    @Test
    fun `a revoked phone is told which desktop section removed it`() {
        val id = "ui_it_was_removed_from_the_computer_s_phone_settings_or_the_pairing"
        assertTrue(sourceFile("ui/RootScreen.kt").readText().contains("R.string.$id"))
        assertTrue(message("values", id).contains("Settings → Devices"))
        assertTrue(message("values-vi", id).contains("Cài đặt → Thiết bị"))
    }

    @Test
    fun `no instruction still teaches the retired section name`() {
        for (name in listOf(
            "ui/PairingScreen.kt",
            "discovery/NsdDiscovery.kt",
            "ui/RootScreen.kt",
            "ui/SettingsPolicy.kt",
            "ui/SettingsScreen.kt",
            "ui/ComputerPolicy.kt",
        )) {
            val source = sourceFile(name).readText()
            for (retired in retiredSectionNames) {
                assertFalse(
                    source.contains(retired),
                    "$name still names \"$retired\" — use the account action or Devices",
                )
            }
        }
    }

    private fun message(folder: String, id: String): String {
        val document = javax.xml.parsers.DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(locate("src/main/res/$folder/interface.xml"))
        val nodes = document.getElementsByTagName("string")
        return (0 until nodes.length).map { nodes.item(it) as org.w3c.dom.Element }
            .single { it.getAttribute("name") == id }.textContent
    }

    private fun countOf(source: String, needle: String): Int =
        source.split(needle).size - 1

    private fun sourceFile(name: String): File =
        locate("src/main/kotlin/com/openmausbot/companion/$name")

    private fun locate(relative: String): File {
        var directory: File? = File(".").absoluteFile
        while (directory != null) {
            for (prefix in listOf("", "app/")) {
                val file = File(directory, prefix + relative)
                if (file.isFile) return file
            }
            directory = directory.parentFile
        }
        error("could not find $relative from ${File(".").absolutePath}")
    }
}
