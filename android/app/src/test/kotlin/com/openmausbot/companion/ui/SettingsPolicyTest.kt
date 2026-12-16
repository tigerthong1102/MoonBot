// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.ExportedTranscript
import com.openmausbot.companion.core.Session
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

@org.junit.runner.RunWith(org.robolectric.RobolectricTestRunner::class)
@org.robolectric.annotation.Config(sdk = [34], qualifiers = "en")
class SettingsPolicyTest {
    private val resources get() = org.robolectric.RuntimeEnvironment.getApplication().resources


    @Test
    fun `every connection state has words for it`() {
        assertEquals("Connected", SettingsPolicy.statusText(resources, Session.Status.Live))
        assertEquals("Connecting…", SettingsPolicy.statusText(resources, Session.Status.Connecting))
        assertEquals("Not paired", SettingsPolicy.statusText(resources, Session.Status.Unpaired))
        assertEquals(
            "Unpaired on the computer",
            SettingsPolicy.statusText(resources, Session.Status.Unauthorized),
        )
        assertEquals(
            "You're offline.",
            SettingsPolicy.statusText(resources, Session.Status.Offline("You're offline.")),
        )
    }

    @Test
    fun `the address uses the route display authority and says so when there is none`() {
        assertEquals(
            "192.168.1.42",
            SettingsPolicy.addressText(Connection(name = "n", host = "192.168.1.42", port = 8810)),
        )
        assertEquals(
            "https://mac.example:9443",
            SettingsPolicy.addressText(requireNotNull(Connection.parse("https://mac.example:9443"))),
        )
        assertEquals("—", SettingsPolicy.addressText(null))
    }

    @Test
    fun `the footers name the desktop section that exists`() {
        assertEquals(
            "This removes the pairing from this phone only. To revoke access, open StartupBot " +
                "on your computer, go to Settings → Devices, and remove this phone.",
            SettingsPolicy.UNPAIR_FOOTER,
        )
        assertEquals(
            "On your computer, select “Connect your phone” in the account menu. If an address " +
                "appears next to the QR code, enter it here. Your devices stay paired.",
            SettingsPolicy.EDIT_ADDRESS_MESSAGE,
        )
    }

    @Test
    fun `an IPv6 address keeps its brackets`() {
        assertEquals(
            "[fe80::1%eth0]",
            SettingsPolicy.addressText(
                Connection(name = "n", host = "[fe80::1%eth0]", port = 8810),
            ),
        )
    }
}

class AddressEditTest {

    @Test
    fun `the form accepts what Connection parse accepts`() {
        assertTrue(AddressEdit.isValid("192.168.1.42:8810"))
        assertTrue(AddressEdit.isValid("macbook.tail1234.ts.net:8810"))
        assertTrue(AddressEdit.isValid("macbook.local"))
        assertTrue(AddressEdit.isValid("http://192.168.1.42:8810"))
        assertTrue(AddressEdit.isValid("[fe80::1]:8810"))
    }

    @Test
    fun `it refuses what would never dial`() {
        assertFalse(AddressEdit.isValid(""))
        assertFalse(AddressEdit.isValid("   "))
        assertFalse(AddressEdit.isValid("192.168.1.42:not-a-port"))
        assertFalse(AddressEdit.isValid("192.168.1.42:99999"))
        assertFalse(AddressEdit.isValid("has space:8810"))
    }
}

@org.junit.runner.RunWith(org.robolectric.RobolectricTestRunner::class)
@org.robolectric.annotation.Config(sdk = [34], qualifiers = "en")
class NotificationPermissionControllerTest {
    private val resources get() = org.robolectric.RuntimeEnvironment.getApplication().resources



    private class Phone(
        var enabled: Boolean = false,
        var canRequest: Boolean = true,
        var rationale: Boolean = false,
    ) {
        private val prefs = mutableMapOf<String, Boolean>()

        var prompts = 0
            private set
        var settingsOpens = 0
            private set

        lateinit var controller: NotificationPermissionController
            private set
        lateinit var requests: PermissionRequests
            private set

        init {
            recreate()
        }

        fun recreate() {
            requests = PermissionRequests(
                markAsked = { prefs[it] = true },
                launchMultiple = { prompts += 1 },
                launchSingle = { prompts += 1 },
                onNotificationResult = { granted -> controller.onResult(granted) },
            )
            controller = NotificationPermissionController(
                isGranted = { enabled },
                canRequest = { canRequest },
                shouldShowRationale = { rationale },
                hasAskedBefore = {
                    prefs[PermissionPreferences.POST_NOTIFICATIONS] == true
                },
                request = { requests.request(PermissionPreferences.POST_NOTIFICATIONS) },
                openSettings = { settingsOpens += 1 },
            )
        }

        fun freshInstall() = prefs.clear()

        fun rootRequestsMissingPermissions(vararg permissions: String) {
            requests.request(arrayOf(*permissions))
        }

        fun systemAnswers(vararg results: Pair<String, Boolean>) {
            requests.onResults(results.toMap())
        }

        fun asked(permission: String): Boolean = prefs[permission] == true
    }

    private val nearby = "android.permission.NEARBY_WIFI_DEVICES"
    private val notifications = PermissionPreferences.POST_NOTIFICATIONS

    @Test
    fun `notifications that are on need no button`() {
        val phone = Phone(enabled = true)
        assertEquals(NotificationAccess.GRANTED, phone.controller.access.value)
        assertFalse(NotificationPermissionController.buttonEnabled(NotificationAccess.GRANTED))
        assertEquals("Allowed", NotificationPermissionController.statusText(resources, NotificationAccess.GRANTED))
    }

    @Test
    fun `the first tap asks the system and records the asking`() {
        val phone = Phone()
        assertEquals(NotificationAccess.ASKABLE, phone.controller.access.value)
        phone.controller.act()
        assertEquals(1, phone.prompts)
        assertEquals(0, phone.settingsOpens)
        assertTrue(phone.asked(notifications), "launching a prompt must record it")
    }


    @Test
    fun `a permanent denial through the root's request survives recreation`() {
        val phone = Phone(rationale = false)
        phone.rootRequestsMissingPermissions(notifications, nearby)
        assertTrue(phone.asked(notifications), "the root's request must record the asking")
        phone.systemAnswers(notifications to false, nearby to true)
        assertEquals(NotificationAccess.BLOCKED, phone.controller.access.value)

        phone.recreate()
        assertEquals(
            NotificationAccess.BLOCKED,
            phone.controller.access.value,
            "a prompt spent through the root must not read as askable after recreation",
        )

        val before = phone.prompts
        phone.controller.act()
        assertEquals(before, phone.prompts, "recreation must not perform a dead request")
        assertEquals(1, phone.settingsOpens)
    }

    @Test
    fun `a request that does not include notifications records nothing`() {
        val phone = Phone()
        phone.rootRequestsMissingPermissions(nearby)
        assertFalse(phone.asked(notifications))
        phone.recreate()
        assertEquals(NotificationAccess.ASKABLE, phone.controller.access.value)
    }

    @Test
    fun `an empty request launches nothing`() {
        val phone = Phone()
        phone.rootRequestsMissingPermissions()
        assertEquals(0, phone.prompts)
    }

    @Test
    fun `a refusal the system will prompt again for stays askable`() {
        val phone = Phone(rationale = true)
        phone.controller.act()
        phone.systemAnswers(notifications to false)
        assertEquals(NotificationAccess.ASKABLE, phone.controller.access.value)
        phone.controller.act()
        assertEquals(2, phone.prompts)
        assertEquals(0, phone.settingsOpens)
    }

    @Test
    fun `a refusal the system will not prompt again for routes to settings`() {
        val phone = Phone(rationale = false)
        phone.controller.act()
        phone.systemAnswers(notifications to false)
        assertEquals(NotificationAccess.BLOCKED, phone.controller.access.value)

        phone.controller.act()
        assertEquals(1, phone.prompts, "a blocked permission must not re-request silently")
        assertEquals(1, phone.settingsOpens)
    }

    @Test
    fun `a permanent denial survives Activity and process recreation`() {
        val phone = Phone(rationale = false)
        phone.controller.act()
        phone.systemAnswers(notifications to false)
        assertEquals(NotificationAccess.BLOCKED, phone.controller.access.value)

        phone.recreate()
        assertEquals(NotificationAccess.BLOCKED, phone.controller.access.value)
    }

    @Test
    fun `a fresh install can ask again`() {
        val phone = Phone(rationale = false)
        phone.controller.act()
        phone.systemAnswers(notifications to false)
        assertEquals(NotificationAccess.BLOCKED, phone.controller.access.value)

        phone.freshInstall()
        phone.recreate()
        assertEquals(NotificationAccess.ASKABLE, phone.controller.access.value)
    }

    @Test
    fun `a phone that never asked still offers to ask after recreation`() {
        val phone = Phone()
        assertEquals(NotificationAccess.ASKABLE, phone.controller.access.value)
        phone.recreate()
        assertEquals(NotificationAccess.ASKABLE, phone.controller.access.value)
    }

    @Test
    fun `below API 33 blocked notifications route straight to settings`() {
        val phone = Phone(enabled = false, canRequest = false)
        assertEquals(NotificationAccess.BLOCKED, phone.controller.access.value)
        phone.controller.act()
        assertEquals(0, phone.prompts)
        assertEquals(1, phone.settingsOpens)
    }

    @Test
    fun `below API 33 notifications that are on read as allowed`() {
        assertEquals(
            NotificationAccess.GRANTED,
            Phone(enabled = true, canRequest = false).controller.access.value,
        )
    }

    @Test
    fun `notifications switched off in settings stop reading as allowed`() {


        val phone = Phone(enabled = true)
        assertEquals(NotificationAccess.GRANTED, phone.controller.access.value)
        phone.enabled = false
        phone.controller.refresh()
        assertNotEquals(NotificationAccess.GRANTED, phone.controller.access.value)
    }

    @Test
    fun `switching notifications off after the prompt was spent routes to settings`() {
        val phone = Phone(rationale = false)
        phone.controller.act()
        phone.enabled = true
        phone.systemAnswers(notifications to true)
        assertEquals(NotificationAccess.GRANTED, phone.controller.access.value)

        phone.enabled = false
        phone.controller.refresh()
        assertEquals(NotificationAccess.BLOCKED, phone.controller.access.value)
    }

    @Test
    fun `an install that never asked may still ask after notifications are off`() {
        val phone = Phone(enabled = true)
        phone.enabled = false
        phone.controller.refresh()
        assertEquals(NotificationAccess.ASKABLE, phone.controller.access.value)
    }

    @Test
    fun `granting through the dialog is remembered`() {
        val phone = Phone()
        phone.controller.act()
        phone.enabled = true
        phone.systemAnswers(notifications to true)
        assertEquals(NotificationAccess.GRANTED, phone.controller.access.value)
    }

    @Test
    fun `a grant made in system settings takes effect on return`() {
        val phone = Phone()
        phone.controller.act()
        phone.systemAnswers(notifications to false)
        assertEquals(NotificationAccess.BLOCKED, phone.controller.access.value)

        phone.enabled = true
        phone.controller.refresh()
        assertEquals(NotificationAccess.GRANTED, phone.controller.access.value)
    }

    @Test
    fun `acting while granted never asks for anything`() {
        val phone = Phone(enabled = true)
        phone.controller.act()
        assertEquals(0, phone.prompts)
        assertEquals(0, phone.settingsOpens)
    }

    @Test
    fun `a result that claims a grant the system denies is not believed`() {
        val phone = Phone(enabled = false, rationale = true)
        phone.systemAnswers(notifications to true)
        assertEquals(NotificationAccess.ASKABLE, phone.controller.access.value)
    }

    @Test
    fun `the blocked button names the settings page it opens`() {
        assertEquals(
            "Open notification settings",
            NotificationPermissionController.buttonText(resources, NotificationAccess.BLOCKED),
        )
        assertEquals(
            "Turned off in system settings",
            NotificationPermissionController.statusText(resources, NotificationAccess.BLOCKED),
        )
    }
}

class SharePayloadTest {

    private fun export(filename: String, contentType: String = "text/markdown") =
        ExportedTranscript(
            data = "# hello".toByteArray(),
            filename = filename,
            contentType = contentType,
        )

    @Test
    fun `the server's filename is used when it is safe`() {
        assertEquals(
            "scout-2026-08-19.md",
            SharePayload.fileName(export("scout-2026-08-19.md"), ShareFormat.MARKDOWN),
        )
    }

    @Test
    fun `a filename cannot escape the cache directory`() {


        for (hostile in listOf(
            "../../../../data/data/com.openmausbot.companion/databases/tokens.db",
            "/etc/passwd",
            "..\\..\\windows\\system32\\evil.md",
            "sub/dir/transcript.md",
        )) {
            val name = SharePayload.fileName(export(hostile), ShareFormat.MARKDOWN)
            assertFalse(name.contains('/'), hostile)
            assertFalse(name.contains('\\'), hostile)
            assertFalse(name.contains(".."), hostile)
        }
    }

    @Test
    fun `a hostile or empty filename falls back to the format's own`() {
        assertEquals("transcript.md", SharePayload.fileName(export(""), ShareFormat.MARKDOWN))
        assertEquals("transcript.md", SharePayload.fileName(export("   "), ShareFormat.MARKDOWN))
        assertEquals("transcript.json", SharePayload.fileName(export("/"), ShareFormat.JSON))
        assertEquals("transcript.md", SharePayload.fileName(export("..."), ShareFormat.MARKDOWN))
    }

    @Test
    fun `the extension matches the format that was asked for`() {
        assertEquals("notes.json", SharePayload.fileName(export("notes"), ShareFormat.JSON))
        assertEquals("notes.md", SharePayload.fileName(export("notes"), ShareFormat.MARKDOWN))
        assertEquals("notes.md", SharePayload.fileName(export("notes.md"), ShareFormat.MARKDOWN))
    }

    @Test
    fun `a very long filename is trimmed`() {
        val name = SharePayload.fileName(export("a".repeat(500)), ShareFormat.MARKDOWN)
        assertTrue(name.length <= 100, name.length.toString())
        assertTrue(name.endsWith(".md"))
    }

    @Test
    fun `the wire's content type is used when it is one`() {
        assertEquals(
            "application/json",
            SharePayload.mimeType(export("t.json", "application/json"), ShareFormat.JSON),
        )
        assertEquals(
            "text/markdown",
            SharePayload.mimeType(export("t.md", "text/markdown; charset=utf-8"), ShareFormat.MARKDOWN),
        )
    }

    @Test
    fun `a nonsense content type falls back to the format's own`() {
        for (hostile in listOf("", "   ", "not a mime", "text/", "/json", "text/plain\nX: y")) {
            assertEquals(
                ShareFormat.JSON.mime,
                SharePayload.mimeType(export("t.json", hostile), ShareFormat.JSON),
                hostile,
            )
        }
    }

    @Test
    fun `the two formats carry the wire names the harness expects`() {
        assertEquals("markdown", ShareFormat.MARKDOWN.wire)
        assertEquals("json", ShareFormat.JSON.wire)
        assertEquals(2, ShareFormat.entries.size)
    }
}
