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
    @Test fun shareTargetsAndSmsOnlyReceivePublicCopy() {
        val rows = Invitation.load(RuntimeEnvironment.getApplication())
        assertEquals(69, rows.map { it.id }.toSet().size)
        for (row in rows) {
            assertTrue(row["lookupFailed"].isNotBlank())
            assertNotEquals(row["failed"], row["lookupFailed"])
            assertFalse(row.message.contains("@"))
            assertFalse(row.message.contains("{"))
            assertTrue(row.message.endsWith(row.download))
            val code = "1234567890abcdef01234567"
            assertEquals("https://app.startupbot.ai/invite/$code/" + row.id, row.link(code))
            assertEquals(row.download, row.link("$code?x"))
            assertEquals(row.message(code), row.smsIntent(code).getStringExtra("sms_body"))
            assertEquals(row.message(code), row.shareIntent(code = code).getStringExtra(Intent.EXTRA_TEXT))
            val sms = row.smsIntent()
            assertEquals(Intent.ACTION_SENDTO, sms.action)
            assertEquals("smsto", sms.data?.scheme)
            assertEquals(row.message, sms.getStringExtra("sms_body"))
            for (app in row.apps) {
                val send = row.shareIntent(app)
                assertEquals(Intent.ACTION_SEND, send.action)
                assertEquals(row.message, send.getStringExtra(Intent.EXTRA_TEXT))
                assertEquals(invitationPackages.getValue(app), send.`package`)
            }
        }
        val vi = Invitation.resolve(rows, "vi-VN")
        assertEquals("Ngôn ngữ của người nhận", vi["language"])
        assertEquals("Recipient’s language", Invitation.resolve(rows, "en")["language"])
        assertEquals("Zalo", vi.apps.first())
        assertEquals("com.zing.zalo", vi.shareIntent("Zalo").`package`)
        assertEquals("Bạn {sender} mời bạn tham gia StartupBot", vi["subject"])
        assertTrue(Invitation.resolve(rows, "ps").rtl)
        assertTrue(Invitation.valid("friend+1@example.test"))
        assertFalse(Invitation.valid("a@example.test,b@example.test"))
    }
}
