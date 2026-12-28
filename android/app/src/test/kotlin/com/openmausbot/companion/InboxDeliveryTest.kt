package com.openmausbot.companion

import android.content.Intent
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], manifest = Config.NONE)
class InboxDeliveryTest {
    private val origin = Uri.parse("https://inbox.example.test")
    private val id = "915c0993-3365-48a3-aed6-39b8dcb8ae70"

    @Test fun coldSoundRefreshKeepsOnlyTheLastSenderForTheConfiguredOrigin() {
        val app = org.robolectric.RuntimeEnvironment.getApplication()
        fun coldStart() = InboxPushSender(app, origin.toString())
        assertNull(coldStart().resolve())
        assertNull(coldStart().resolve("bad\nheader"))
        assertEquals("sender-1", coldStart().resolve("sender-1"))
        assertNull(InboxPushSender(app, "https://other.example.test").resolve())
        coldStart().received(503, "sender-1")
        assertEquals("sender-1", coldStart().resolve())
        assertEquals("0", InboxDelivery.soundHeader(app))
        assertEquals("sender-2", coldStart().resolve("sender-2"))
        coldStart().received(401, "sender-1")
        assertEquals("sender-2", coldStart().resolve())
        coldStart().received(403, "sender-2")
        assertNull(coldStart().resolve())
    }

    @Test fun acceptsOnlyScopedRoomLinksOrPush() {
        val push = Intent().putExtra("startupbotInboxRoom", id)
        for (intent in listOf(push, Intent(Intent.ACTION_VIEW, Uri.parse("$origin/conversation/$id?lang=en")),
                Intent(Intent.ACTION_VIEW, Uri.parse("startupbot://messages/$id")))) {
            assertEquals("$origin#room=$id", InboxDelivery.destination(intent, origin).toString())
        }
        for (bad in listOf("https://example.test/conversation/$id", "$origin/conversation/$id#join=bad",
            "$origin/conversation/not-a-uuid", "startupbot://messages/$id?accept=true")) {
            assertNull(InboxDelivery.destination(Intent(Intent.ACTION_VIEW, Uri.parse(bad)), origin))
        }
        assertNull(InboxDelivery.destination(Intent().putExtra("startupbotInboxRoom", "$id&join=bad"), origin))
    }
}
