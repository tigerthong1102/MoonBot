package com.openmausbot.companion.ui

import android.content.Intent
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class FriendInvitationTest {
    @Test fun systemShareOnlyReceivesTheDisplayedPersonalLink() {
        val rows = Invitation.load(RuntimeEnvironment.getApplication())
        assertEquals(69, rows.map { it.id }.toSet().size)
        val code = "1234567890abcdef01234567"
        for (row in rows) {
            assertTrue(row["lookupFailed"].isNotBlank())
            assertNotEquals(row["failed"], row["lookupFailed"])
            assertFalse(row.link(code).contains("@"))
            assertFalse(row.link(code).contains("{"))
            assertTrue(row["dashboard"].isNotBlank())
            assertTrue(row.link(null).isEmpty())
            assertEquals("https://app.startupbot.ai/invite/$code/" + row.id, row.link(code))
            assertTrue(row.link("$code?x").isEmpty())
            val send = row.shareIntent(code)
            assertEquals(Intent.ACTION_SEND, send.action)
            assertEquals("text/plain", send.type)
            assertNull(send.`package`)
            assertEquals(row.link(code), send.getStringExtra(Intent.EXTRA_TEXT))
            assertTrue(row["copy"].isNotBlank())
        }
        val vi = Invitation.resolve(rows, "vi-VN")
        assertEquals("Ngôn ngữ của người nhận", vi["language"])
        assertEquals("Recipient’s language", Invitation.resolve(rows, "en")["language"])
        assertEquals("Copy link", Invitation.resolve(rows, "en")["copy"])
        assertEquals("Sao chép liên kết", vi["copy"])
        assertEquals("Bạn {sender} mời bạn tham gia StartupBot", vi["subject"])
        assertTrue(Invitation.resolve(rows, "ps").rtl)
        assertTrue(Invitation.valid("friend+1@example.test"))
        assertFalse(Invitation.valid("a@example.test,b@example.test"))
    }
}
