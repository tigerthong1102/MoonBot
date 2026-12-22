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
